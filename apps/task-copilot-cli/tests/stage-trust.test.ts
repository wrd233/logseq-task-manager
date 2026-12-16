import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { Script } from "node:vm";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppleCalendarBridge, type AppleCalendarBridgeOptions } from "../src/apple-calendar.ts";
import { TimeHub } from "../src/time-hub.ts";
import { StageHub, renderStandaloneStageHtml } from "../src/stage-hub.ts";

const range = {
  startDate: "2026-12-14", endDate: "2026-12-25",
  footprintCalendarName: "我的足迹", footprintCalendarEnabled: false,
};
test("calendar absence, denied access, malformed response and genuinely empty results stay distinct", async () => {
  const cases: Array<[AppleCalendarBridgeOptions, string]> = [
    [{ disabled: true }, "unconnected"],
    [{ platform: "linux" }, "unconnected"],
    [{ runOsascript: async () => { throw new Error("Not authorized (-1743)"); } }, "denied"],
    [{ runOsascript: async () => { throw new Error("OSASCRIPT_TIMEOUT"); } }, "error"],
    [{ runOsascript: async () => "" }, "error"],
    [{ runOsascript: async () => "{}" }, "error"],
    [{ runOsascript: async () => "[{}]" }, "error"],
    [{ runOsascript: async () => "[]" }, "ok"],
  ];
  for (const [options, expected] of cases) {
    const bridge = new AppleCalendarBridge({ platform: "darwin", disabled: false, ...options });
    const { diagnostics } = await bridge.readHardEvents(range);
    assert.equal(diagnostics.availability, expected);
    assert.equal(diagnostics.throughDate, expected === "ok" ? range.endDate : undefined);
  }
});

const fixture = async () => {
  const dir = await mkdtemp(join(tmpdir(), "tc-stage-trust-"));
  const options = {
    stateDirectory: dir,
    inboxDirectory: join(dir, "inbox"),
    icloudInboxDirectory: join(dir, "voice"),
    watchIcloud: false,
    appleCalendar: { disabled: true },
  };
  return { dir, options, dispose: () => rm(dir, { recursive: true, force: true }) };
};

test("failed time-stage write cannot reappear on read, in a subsequent write, or after a restart", async () => {
  const { dir, options, dispose } = await fixture();
  try {
    const hub = new TimeHub(options);
    await hub.snapshot();
    const path = join(dir, "time-stage.json");
    await mkdir(path);
    await assert.rejects(hub.applyAction({ type: "place-day-item", title: "未写成", slotId: "morning" }));
    assert.equal((await hub.snapshot()).todaySlots[0]?.items.length, 0);
    await rm(path, { recursive: true });
    await hub.applyAction({ type: "place-day-item", title: "重连后另写", slotId: "morning" });
    const restarted = new TimeHub(options);
    assert.deepEqual((await restarted.snapshot()).todaySlots[0]?.items.map(i => i.title), ["重连后另写"]);
    await assert.rejects(hub.applyAction({ type: "toggle-day-item-done", itemId: "unknown" }));
  } finally { await dispose(); }
});

test("malformed time data is not empty and cannot be silently overwritten; a repaired file can be retried", async () => {
  const { dir, options, dispose } = await fixture();
  try {
    const path = join(dir, "time-stage.json");
    const hub = new TimeHub(options);
    for (const damaged of ["{", "{}", '{"schemaVersion":1,"dayItems":"bad"}']) {
      await writeFile(path, damaged);
      await assert.rejects(hub.snapshot());
      await assert.rejects(hub.applyAction({ type: "add-week-move", title: "别覆盖" }));
      assert.equal(await readFile(path, "utf8"), damaged);
    }
    await rm(path);
    assert.equal((await hub.snapshot()).weekMoves.length, 0);
  } finally { await dispose(); }
});

test("evening queue rejects invalid dates, truncation and id reuse with changed content without adding an entry", async () => {
  const { options, dispose } = await fixture();
  const hub = new StageHub(options);
  try {
    const action = { type: "save-evening-note" as const, graphId: "synthetic", requestId: "note-test", date: "2026-12-15", text: "  我自己的原文\n  " };
    await assert.rejects(hub.applyAction({ ...action, date: "2026-02-30" }));
    await assert.rejects(hub.applyAction({ ...action, text: "字".repeat(32_001) }));
    await hub.applyAction(action);
    await hub.applyAction(action);
    await assert.rejects(hub.applyAction({ ...action, text: "改过了" }));
    await assert.rejects(hub.applyAction({ ...action, date: "2026-12-16" }));
    const queue = await hub.getPendingJournalCaptures(action.graphId);
    assert.equal(queue.length, 1);
    assert.equal(queue[0]?.journalDate, action.date);
    assert.equal(queue[0]?.text, action.text);
  } finally { await dispose(); }
});

test("a failed queue write remains private, even after concurrent retries", async () => {
  const { dir, options, dispose } = await fixture();
  const hub = new StageHub(options);
  try {
    const action = { type: "save-evening-note" as const, graphId: "synthetic", requestId: "note-2", date: "2026-12-15", text: "不要写错日子" };
    const path = join(dir, "stage-pending-journal.json");
    await hub.getPendingJournalCaptures(action.graphId);
    await mkdir(path);
    await Promise.all([assert.rejects(hub.applyAction(action)), assert.rejects(hub.applyAction(action))]);
    assert.deepEqual(await hub.getPendingJournalCaptures(action.graphId), []);
    await rm(path, { recursive: true });
    await Promise.all([hub.applyAction(action), hub.applyAction(action)]);
    const ack = { captureId: "evening:note-2", blockUuid: action.requestId, graphId: action.graphId, journalDate: action.date, pageName: "昨天" };
    await assert.rejects(hub.ackPendingJournalCapture({ ...ack, graphId: "different" }));
    await assert.rejects(hub.ackPendingJournalCapture({ ...ack, journalDate: "2026-12-16" }));
    assert.equal((await hub.getPendingJournalCaptures(action.graphId)).length, 1);
    await hub.ackPendingJournalCapture(ack);
    assert.deepEqual(await hub.getPendingJournalCaptures(action.graphId), []);
  } finally { await dispose(); }
});

test("concurrent initial reads wait for the same registry, including a failed read and repair", async () => {
  const { dir, options, dispose } = await fixture();
  const hub = new StageHub(options);
  try {
    const path = join(dir, "stage-areas.json");
    await writeFile(path, "{");
    const results = await Promise.allSettled([hub.snapshot(), hub.snapshot(), hub.getPendingJournalCaptures()]);
    assert.ok(results.every(x => x.status === "rejected"));
    assert.equal(await readFile(path, "utf8"), "{");
    await writeFile(path, JSON.stringify({ schemaVersion: 1, areas: [], advancements: [] }));
    assert.equal((await hub.snapshot()).areas.length, 0);
  } finally { await dispose(); }
});

test("standalone cannot silently claim a live view after an EventSource disconnection", () => {
  const html = renderStandaloneStageHtml("test-only", "instance");
  const js = html.match(/<script>([\s\S]+)<\/script>/u)?.[1];
  assert.ok(js);
  assert.doesNotThrow(() => new Script(js));
  assert.match(js, /addEventListener\("error"/u);
  assert.match(js, /伴随服务未连接/u);
  assert.doesNotMatch(js, /SSE 实时共视/u);
});

test("a missing native Calendar ID is never replaced with a made-up shield or footprint", async () => {
  const bridge = new AppleCalendarBridge({ disabled: false, platform: "darwin", runOsascript: async () => "{}" });
  const shield = await bridge.createShieldEvent({ date: "2026-12-16", title: "方案" });
  assert.equal(shield.ok, false);
  const record = await bridge.writeFocusFootprint({ startedAt: 0, endedAt: 90_000, title: "方案", calendarName: "足迹" });
  assert.equal(record.ok, false);
});

test("stale calendar events remain readable while capacity estimates await a fresh result", async () => {
  const bridge = new AppleCalendarBridge({
    disabled: false, platform: "darwin", cacheTtlMs: 10,
    runOsascript: async () => "[]",
  });
  const first = await bridge.readHardEvents({ ...range, now: 100 });
  const stale = await bridge.readHardEvents({ ...range, now: 5000 });
  assert.equal(first.diagnostics.availability, "ok");
  assert.notEqual(stale.diagnostics.availability, "ok");
  assert.equal(stale.diagnostics.throughDate, undefined);
});
