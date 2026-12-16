import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { type StageSnapshot } from "@task-copilot/stage-runtime";
import { AppleCalendarBridge, type AppleCalendarBridgeOptions } from "../src/apple-calendar.ts";
import { scanIcloudInbox, type VoiceFileCache } from "../src/icloud-inbox.ts";
import { StageHub, type StageHubOptions } from "../src/stage-hub.ts";
import { publishCatalog, StageCatalogReader } from "../src/work-catalog.ts";

const window = {
  startDate: "2026-12-14", endDate: "2026-12-25", dayKey: "2026-12-15",
  footprintCalendarName: "足迹", footprintCalendarEnabled: true,
};
const event = (title: string) => JSON.stringify([{
  id: "meeting", title, date: window.dayKey, startTime: "10:00", endTime: "11:00", durationMinutes: 60,
}]);
const darwin: AppleCalendarBridgeOptions = { platform: "darwin", disabled: false };
const timedOut = () => Object.assign(new Error("OSASCRIPT_TIMEOUT"), { code: "ETIMEDOUT" });

async function setup(t: TestContext, options: Partial<StageHubOptions> = {}) {
  const root = await mkdtemp(join(tmpdir(), "tc-perf-"));
  const inboxDirectory = join(root, "personal");
  const icloudInboxDirectory = join(root, "voices");
  await Promise.all([mkdir(inboxDirectory), mkdir(icloudInboxDirectory)]);
  const hub = new StageHub({
    stateDirectory: root, inboxDirectory, icloudInboxDirectory, watchIcloud: false,
    appleCalendar: { disabled: true }, ...options,
  });
  t.after(async () => {
    hub.dispose();
    await rm(root, { recursive: true, force: true });
  });
  return { root, hub, inboxDirectory, icloudInboxDirectory };
}

test("a 15 s JXA read has a hard deadline; a diagnostic cannot monopolize the stage queue", async t => {
  let calls = 0, aborted = 0;
  const { hub } = await setup(t, { appleCalendar: {
    ...darwin, coldBudgetMs: 0, readTimeoutMs: 1_200,
    runOsascript: (_script, _args, signal) => new Promise<string>(resolve => {
      calls++;
      const timer = setTimeout(resolve, 15_000, event("迟到的日历"));
      signal?.addEventListener("abort", () => {
        aborted++;
        clearTimeout(timer);
        resolve(event("取消后才到达的回复"));
      }, { once: true });
    }),
  } });
  const time = hub.getTimeHub();
  const first = time.calendarStatus();
  const second = time.calendarStatus();
  const current = await hub.snapshot();
  assert.equal(current.time?.calendarDiagnostics?.availability, "unconnected");
  assert.equal(current.time?.calendarDiagnostics?.throughDate, undefined);
  assert.equal(calls, 1);
  const changed = hub.waitForUpdate(current.version, undefined, 2_500);
  const [a, b] = await Promise.all([first, second]);
  assert.equal(aborted, 1);
  assert.deepEqual(a, b);
  assert.equal(a.errorCode, "ETIMEDOUT");
  assert.equal(a.availability, "error");
  const after = await changed;
  assert.ok(after.version > current.version, "background result wakes an existing long poll");
  assert.equal(after.time?.calendarDiagnostics?.eventCount, 0);
  assert.equal((await time.calendarStatus()).availability, "error");
  assert.equal(calls, 1, "forced diagnostics must also respect the circuit");
});

test("backoff doubles through repeated failures, then a real empty reply resets the circuit", async () => {
  let calls = 0;
  const bridge = new AppleCalendarBridge({ ...darwin, errorBackoffMs: 1_000, cacheTtlMs: 5,
    runOsascript: async () => {
      calls++;
      if (calls === 5) return "[]";
      throw timedOut();
    },
  });
  const starts: number[] = [];
  for (let second = 0; second <= 17; second++) {
    const before = calls;
    const { diagnostics } = await bridge.readHardEvents({ ...window, now: second * 1_000, forceRefresh: true });
    if (before !== calls) starts.push(second);
    assert.equal(diagnostics.throughDate, second === 15 ? window.endDate : undefined);
  }
  assert.deepEqual(starts, [0, 1, 3, 7, 15, 16, 17]);
});

test("stale coverage is withdrawn immediately; a denial also drops cached titles", async () => {
  let calls = 0;
  const bridge = new AppleCalendarBridge({ ...darwin, cacheTtlMs: 10, errorBackoffMs: 10,
    runOsascript: async () => {
      if (++calls === 1) return event("上次的会议");
      if (calls === 2) throw timedOut();
      throw new Error("Not authorized to send Apple events (-1743)");
    },
  });
  const first = await bridge.readHardEvents({ ...window, now: 0 });
  first.events[0]!.title = "客户端修改";
  const pending = await bridge.readHardEvents({ ...window, now: 11 });
  assert.equal(pending.events[0]?.title, "上次的会议");
  assert.equal(pending.diagnostics.availability, "unconnected");
  assert.equal(pending.diagnostics.throughDate, undefined);
  await tick();
  const failed = await bridge.readHardEvents({ ...window, now: 12 });
  assert.equal(failed.diagnostics.availability, "error");
  assert.equal(failed.diagnostics.throughDate, undefined);
  assert.match(failed.diagnostics.message!, /上次/);
  const denied = await bridge.readHardEvents({ ...window, now: 30, forceRefresh: true });
  assert.equal(denied.diagnostics.availability, "denied");
  assert.ok(denied.diagnostics.guidance);
  assert.deepEqual(denied.events, []);
});

test("same-week midnight, changed exclusions and explicit invalidation fence late reads even when the runner ignores abort", async () => {
  const pending: Array<(answer: string) => void> = [];
  const bridge = new AppleCalendarBridge({ ...darwin,
    runOsascript: () => new Promise(resolve => pending.push(resolve)),
  });
  const nextDay = { ...window, dayKey: "2026-12-16" };
  const changed = { ...nextDay, footprintCalendarName: "另一本足迹" };
  const old = bridge.readHardEvents({ ...window, forceRefresh: true });
  await tick();
  const today = bridge.readHardEvents({ ...nextDay, forceRefresh: true });
  await tick();
  const oldConfig = bridge.readHardEvents({ ...changed, forceRefresh: true });
  await tick();
  bridge.invalidateCache();
  const active = bridge.readHardEvents({ ...changed, forceRefresh: true });
  await tick();
  assert.equal(pending.length, 4);
  pending[3]!(event("新回复"));
  assert.equal((await active).events[0]?.title, "新回复");
  for (const reply of pending.slice(0, 3)) reply(event("过期回复"));
  for (const discarded of await Promise.all([old, today, oldConfig])) {
    assert.equal(discarded.diagnostics.throughDate, undefined);
    assert.deepEqual(discarded.events, []);
  }
  assert.equal((await bridge.readHardEvents(changed)).events[0]?.title, "新回复");
});

function catalog(title: string) {
  return {
    schemaVersion: 1, graphId: "test", graphName: "合成图谱", refreshedAt: 1,
    works: [{
      title, objectType: "Project", updatedAt: 1_700_000_000_000, location: "合成图谱",
      workRef: { kind: "logseq", graphId: "test", rootUuid: "abc-1", sourceKind: "page" },
    }],
  };
}

test("a checked catalog generation survives unchanged polls, never replacement, corruption or deletion", async t => {
  const { hub, root } = await setup(t);
  const reader = new StageCatalogReader(root);
  const path = join(root, "work-catalog.json");
  assert.equal(await publishCatalog(root, catalog("初稿")), true);
  assert.equal(await publishCatalog(root, catalog("初稿")), false);
  const [one, two] = await Promise.all([reader.read(), reader.read()]);
  assert.equal(one, two);
  const original = await hub.snapshot();
  original.unassignedWorks[0]!.title = "客户端改写";
  assert.equal((await hub.snapshot()).unassignedWorks[0]!.title, "初稿");
  const info = await stat(path);
  await writeFile(path + ".new", (await readFile(path, "utf8")).replace("初稿", "二稿"));
  await utimes(path + ".new", info.atime, info.mtime);
  await rename(path + ".new", path);
  assert.notEqual(one, await reader.read());
  assert.equal((await hub.snapshot()).unassignedWorks[0]!.title, "二稿");
  await writeFile(path, "{");
  await assert.rejects(hub.snapshot(), SyntaxError);
  await rm(path);
  assert.equal((await hub.snapshot()).catalogCount, 0);
  await publishCatalog(root, catalog("三稿"));
  assert.equal((await hub.snapshot()).unassignedWorks[0]!.title, "三稿");
});

test("unchanged journal heartbeats elide durable writes; rejection never becomes a successful cache hit", async t => {
  const { root, hub } = await setup(t);
  const path = join(root, "stage-journal-signals.json");
  const report = (text: string) => hub.publishJournalSignals({
    graphId: "g", graphName: "试验", signals: [{
      blockUuid: "first-block", pageName: "今天", text, journalDate: "2026-12-16", updatedAt: 123,
    }],
  });
  await report("第一条");
  const before = await stat(path);
  const firstVersion = (await hub.snapshot()).version;
  await report("第一条");
  assert.equal((await stat(path)).ino, before.ino);
  assert.equal((await hub.snapshot()).version, firstVersion);
  await rm(path);
  await report("第一条");
  assert.match(await readFile(path, "utf8"), /第一条/);
  await rm(path);
  await mkdir(path);
  await assert.rejects(report("未提交"));
  assert.equal((await hub.snapshot()).inbox[0]?.text, "第一条");
  await rm(path, { recursive: true });
  await report("已提交");
  assert.equal((await hub.snapshot()).inbox[0]?.text, "已提交");
  await hub.reportActiveGraph({ graphId: "other", graphName: "别的图谱" });
  assert.deepEqual((await hub.snapshot()).inbox, []);
});

test("wire view stays equivalent across selection, rolling age, rollback and expiring highlights", async t => {
  let now = new Date(2026, 11, 16, 10).getTime();
  t.mock.method(Date, "now", () => now);
  const { hub, inboxDirectory, root } = await setup(t);
  await publishCatalog(root, catalog('引号"、反斜线\\与括号{}+'));
  await writeFile(join(inboxDirectory, "first.json"), JSON.stringify({ item: {
    id: "x", originalContent: "提醒", updatedAt: new Date(now - 86_399_000).toISOString(),
  } }));
  const wire = async (): Promise<StageSnapshot> => {
    const snapshot = JSON.parse((await hub.snapshotJson()).toString());
    assert.deepEqual(snapshot, JSON.parse(JSON.stringify(await hub.snapshot())));
    return snapshot;
  };
  assert.equal((await wire()).inbox[0]?.ageDays, 0);
  await hub.applyAction({ type: "set-viewport", source: "standalone", viewport: { activeTab: "today" } });
  now += 1_000;
  const moved = await wire();
  assert.equal(moved.viewport.activeTab, "today");
  assert.equal(moved.inbox[0]?.ageDays, 1);
  now -= 1_000;
  assert.equal((await wire()).inbox[0]?.ageDays, 0);
  await hub.mcpHighlight({ targetIds: ["x"], reason: "现在", agent: "验证" });
  assert.equal((await wire()).highlights.length, 1);
  now += 20_001;
  assert.equal((await wire()).highlights.length, 0);
});

test("iCloud file reads are bounded, evicted downloads stay off the read path, and unchanged bytes are not reread", async t => {
  const { icloudInboxDirectory: directory } = await setup(t);
  for (let i = 0; i < 13; i++) await writeFile(join(directory, i + ".md"), "语音 " + i);
  await writeFile(join(directory, ".missing.md.icloud"), "");
  let running = 0, peak = 0, reads = 0, downloads = 0;
  const files: VoiceFileCache = new Map();
  const scan = () => scanIcloudInbox({
    directory, archivedIds: new Set(), archivedSignatures: new Set(), files,
    fsOps: {
      readFile: (async (path: string) => {
        peak = Math.max(peak, ++running);
        reads++;
        await tick();
        try { return await readFile(path, "utf8"); } finally { running--; }
      }) as typeof readFile,
      downloadPlaceholder: async () => { downloads++; return new Promise(() => {}); },
    },
  });
  const first = await scan();
  assert.equal(first.items.length, 13);
  assert.equal(downloads, 1);
  assert.ok(peak > 1 && peak <= 6);
  assert.deepEqual((await scan()).items, first.items);
  assert.equal(reads, 13);
  const path = join(directory, "0.md");
  await writeFile(path + ".new", "语音 X");
  await rename(path + ".new", path);
  const changed = await scan();
  assert.equal(reads, 14);
  assert.ok(changed.items.some(item => item.text === "语音 X"));
});
