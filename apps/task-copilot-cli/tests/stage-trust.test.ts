import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { Script } from "node:vm";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppleCalendarBridge, type AppleCalendarBridgeOptions } from "../src/apple-calendar.ts";
import { dateKey, offsetDate, weekKeyFor } from "@task-copilot/stage-runtime";
import { TimeHub } from "../src/time-hub.ts";
import { startWorkspaceServer } from "../src/workspace-server.ts";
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
  const dir = await realpath(await mkdtemp(join(tmpdir(), "tc-stage-trust-")));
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

test("one submitted revision, including after a lost reply and restart, is one operation, not one title", async () => {
  const { options, dispose } = await fixture();
  let hub = new StageHub(options);
  const requestId = "6568c4ae-dcf3-4fb1-8a6e-62d66bf3a10b";
  const graphId = "graph:fixture-A";
  const action = { type: "place-day-item" as const, title: "从表二续写", date: dateKey(), slotId: "afternoon" as const, requestId };
  const place = (patch: Partial<typeof action> = {}) =>
    hub.applyAction({ type: "time", action: { ...action, ...patch } }, "logseq");
  try {
    await hub.reportActiveGraph({ graphId });
    await assert.rejects(place({ requestId: "invalid" }));
    const results = await Promise.all([place(), place(), place()]);
    for (const out of results) {
      const rows = out.snapshot.time?.todaySlots[1]?.items;
      assert.deepEqual(rows?.map(x => x.id), ["ditem-" + requestId]);
    }
    hub.dispose();
    hub = new StageHub(options);
    const replay = await place();
    assert.equal(replay.snapshot.time?.todaySlots[1]?.items.length, 1);
    assert.equal(replay.snapshot.time?.canUndo, false, "replay after restart does not create an undo entry");
    await assert.rejects(place({ date: offsetDate(action.date, 1) }));
    await assert.rejects(place({ title: "标题已改" }));
    await assert.rejects(hub.applyAction({ type: "time", action: { ...action, slotId: "morning" } }, "logseq"));
    await assert.rejects(hub.applyAction({ type: "time", action }, "standalone"));
    await assert.rejects(hub.applyAction({ type: "time", action: {
      type: "add-week-move", title: action.title, weekKey: weekKeyFor(action.date), requestId,
    } }, "logseq"));
    await hub.reportActiveGraph({ graphId: "graph:fixture-B" });
    await assert.rejects(place());
    await hub.reportActiveGraph({ graphId });
    const next = await place({ requestId: "7f17026c-1146-4b1f-916f-e5a314e05306" });
    assert.equal(next.snapshot.time?.todaySlots[1]?.items.length, 2, "an intentional second identical title is allowed");
  } finally { hub.dispose(); await dispose(); }
});

test("week placement retry does not consume undo, resurrect undone work, or displace another item", async () => {
  const { options, dispose } = await fixture();
  const hub = new StageHub(options);
  try {
    await hub.reportActiveGraph({ graphId: "graph:fixture-W" });
    const requestId = "e11e5058-eded-4f74-89f2-e37f08283244";
    const action = { type: "add-week-move" as const, requestId, weekKey: weekKeyFor(dateKey()), title: "本周对照" };
    const put = () => hub.applyAction({ type: "time", action }, "logseq");
    await put();
    const replay = await put();
    assert.deepEqual(replay.snapshot.time?.weekMoves.map(m => m.id), ["wmove-" + requestId]);
    const undone = await hub.applyAction({ type: "time", action: { type: "undo-time" } });
    assert.deepEqual(undone.snapshot.time?.weekMoves, []);
    await assert.rejects(put());
    assert.equal((await hub.snapshot()).time?.weekMoves.length, 0);
  } finally { hub.dispose(); await dispose(); }
});

test("only confirmed Journal writes for this graph appear in the two-day acknowledgment window", async () => {
  const { options, dispose } = await fixture();
  let hub = new StageHub(options);
  const graphId = "graph:personal";
  const record = async (requestId: string, date: string) => {
    await hub.applyAction({ type: "save-evening-note", requestId, date, graphId, text: "亲手写的" });
    await hub.ackPendingJournalCapture({ graphId, captureId: "evening:" + requestId, blockUuid: requestId, journalDate: date, pageName: "日志" });
  };
  try {
    await hub.reportActiveGraph({ graphId });
    await record("old-note", offsetDate(dateKey(), -2));
    await record("yesterday-note", offsetDate(dateKey(), -1));
    await record("today-note", dateKey());
    hub.dispose();
    hub = new StageHub(options);
    assert.deepEqual((await hub.snapshot()).reflection?.acknowledgedNoteIds, ["yesterday-note", "today-note"]);
    const ack = { captureId: "evening:today-note", blockUuid: "today-note", graphId, journalDate: dateKey(), pageName: "日志" };
    assert.equal((await hub.ackPendingJournalCapture(ack)).acknowledged, true);
    assert.equal((await hub.ackPendingJournalCapture({ ...ack, graphId: "graph:other" })).acknowledged, false);
    assert.equal((await hub.ackPendingJournalCapture({ ...ack, captureId: "evening:unknown" })).acknowledged, false);
    await assert.rejects(hub.applyAction({
      type: "save-evening-note", requestId: "today-note", graphId, date: dateKey(), text: "新的内容",
    }));
    await hub.reportActiveGraph({ graphId: "graph:other" });
    assert.deepEqual((await hub.snapshot()).reflection?.acknowledgedNoteIds ?? [], []);
  } finally { hub.dispose(); await dispose(); }
});

test("plugin and standalone bind the same revision to their authenticated route, not to client hints", async () => {
  const { options, dispose } = await fixture();
  const server = await startWorkspaceServer(options);
  const { baseUrl, instanceId, token } = server.descriptor;
  try {
    const { pluginToken } = JSON.parse(await readFile(server.pluginDescriptorPath, "utf8")) as { pluginToken: string };
    const post = async (path: string, data: object, expected = 200) => {
      const response = await fetch(baseUrl + path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json", "x-workspace-instance": instanceId,
          ...(path.startsWith("/plugin/") ? { "x-workspace-plugin": pluginToken } : { Authorization: "Bearer " + token }),
        },
        body: JSON.stringify(data),
      });
      const body = await response.json() as { value?: { time?: { weekMoves: { id: string }[] } }; error?: { code: string } };
      assert.equal(response.status, expected);
      if (expected !== 200) assert.equal(body.error?.code, "TIME_ACTION_REJECTED");
      return body.value;
    };
    await post("/plugin/stage/graph", { graphId: "graph:http" });
    const action = {
      type: "add-week-move", title: "核对附图", weekKey: weekKeyFor(dateKey()),
      requestId: "22489c70-9736-4197-aa9e-e178478b2b86",
    };
    // Discard the action reply before verifying through the other supported endpoint.
    await post("/plugin/time/action", { action });
    const stageWrite = { action: { type: "time", action, source: "logseq" } };
    await post("/plugin/stage/action", stageWrite);
    await post("/stage/action", stageWrite, 400);
    await post("/stage/time/action", { action }, 400);
    await post("/plugin/stage/graph", { graphId: "graph:another" });
    await post("/plugin/time/action", { action }, 400);
    await post("/plugin/stage/graph", { graphId: "graph:http" });
    assert.deepEqual((await post("/plugin/stage/state", {}))?.time?.weekMoves.map(m => m.id), ["wmove-" + action.requestId]);
  } finally { await server.close(); await dispose(); }
});
