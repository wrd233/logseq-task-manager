import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Window } from "happy-dom";
import { StageEngine, TimeEngine, reflectToday, type StageSnapshot, type StageUserAction } from "@task-copilot/stage-runtime";
import { StageConnection } from "../src/features/stage/connection.ts";
import { GlobalStageOverlay, type GlobalStageHostPort, type GlobalStageRemotePort } from "../src/features/stage/overlay.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function paper(title: string, version = 1, graphId?: string): StageSnapshot {
  const stage = new StageEngine();
  stage.setViewport({ activeTab: "today" });
  const time = new TimeEngine();
  time.placeDayItem({ title, slotId: "morning" });
  const plan = time.buildSnapshot();
  return { ...stage.buildSnapshot([], [], Date.now(), undefined, undefined, plan), version,
    ...(graphId ? { reflection: reflectToday({ date: plan.today, graphId }) } : {}) };
}

const task: StageUserAction = { type: "time", action: { type: "resume-focus" } };
const title = "核对原稿";
const body = () => document.body.textContent ?? "";

function scene(t: TestContext) {
  const win = new Window({ url: "http://localhost/" });
  const previous = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, CSS: globalThis.CSS };
  Object.assign(globalThis, { window: win, document: win.document, HTMLElement: win.HTMLElement, CSS: win.CSS });
  let invalidate!: () => void;
  const trusted: number[] = [];
  const writes: StageUserAction[] = [];
  const original = paper(title);
  const remote: GlobalStageRemotePort = {
    stageState: async () => original,
    stageAnchor: async () => original,
    stageAction: async action => {
      writes.push(action);
      return { snapshot: paper("确认新稿", 2), archivedInboxIds: [] };
    },
  };
  const port: GlobalStageHostPort = {
    remote, readGraphId: () => "A",
    onGraphChange: listener => { invalidate = listener; return () => {}; },
    onSnapshot: snap => { trusted.push(snap.version); },
    readLocalCatalog: async () => { throw Error("unexpected local scan"); },
    openProject: async () => {}, openExternalUrl: async () => {}, promoteTodo: async () => {}, notify: () => {},
  };
  const overlay = new GlobalStageOverlay(port);
  t.after(() => { overlay.dispose(); Object.assign(globalThis, previous); void win.close(); });
  return { port, original, overlay, trusted, writes, remote, invalidate };
}

function holdRead(remote: GlobalStageRemotePort) {
  const entered = deferred<void>();
  const gate = deferred<StageSnapshot>();
  remote.stageState = () => { entered.resolve(); return gate.promise; };
  return { started: entered.promise, ...gate };
}

test("capsule prewarm is visible with freshness before the network returns, never a fresh receipt", async t => {
  const { overlay, remote, trusted } = scene(t);
  assert.equal((await overlay.fetchForCapsule())?.version, 1);
  const read = holdRead(remote);
  const opening = overlay.open();
  await read.started;
  assert.match(body(), /核对原稿/);
  assert.match(document.querySelector("[data-tcs-refreshing]")?.textContent ?? "", /上次同步/);
  assert.deepEqual(trusted, []);
  assert.equal(await overlay.fetchForCapsule(), null, "the open desk already polls");
  read.resolve(paper("调阅修订稿", 2));
  await opening;
  assert.match(body(), /调阅修订稿/);
  assert.equal(document.querySelector("[data-tcs-refreshing]"), null);
  assert.deepEqual(trusted, [2]);
});

test("timestamp-only refresh skips serialization and DOM replacement; same-version plan edit is visible", async t => {
  const { overlay, remote, original, trusted } = scene(t);
  await overlay.open();
  const field = document.querySelector("[data-slot-add-form]");
  assert.ok(field);
  const reordered = Object.fromEntries(Object.entries(structuredClone(original)).reverse());
  const refreshed = { ...original, ...reordered, generatedAt: original.generatedAt + 1 };
  remote.stageState = async () => refreshed;
  const spy = t.mock.method(JSON, "stringify");
  await overlay.open();
  assert.equal(spy.mock.callCount(), 0);
  spy.mock.restore();
  assert.equal(document.querySelector("[data-slot-add-form]"), field);
  assert.deepEqual(trusted, [1]);
  const { time } = paper("重审破折号");
  remote.stageState = async () => ({ ...refreshed, time: time! });
  await overlay.open();
  assert.match(body(), /重审破折号/);
  assert.deepEqual(trusted, [1, 1]);
});

for (const failure of [false, true]) {
  test("an acknowledged write bypasses a stalled read and supersedes its late " + (failure ? "error" : "payload"), async t => {
    const { overlay, remote, original, trusted, writes } = scene(t);
    await overlay.open();
    overlay.close();
    const read = holdRead(remote);
    const opening = overlay.open();
    await read.started;
    await overlay.dispatchAction(task);
    assert.equal(writes.length, 1);
    assert.match(body(), /确认新稿/);
    if (failure) read.reject(Error("late disconnect")); else read.resolve(original);
    await opening;
    assert.deepEqual(trusted, [1, 2]);
    assert.match(body(), /确认新稿/);
    assert.doesNotMatch(body(), /核对原稿/);
    assert.equal(document.querySelector<HTMLElement>("[data-tcs-connection]")?.hidden, true);
  });
}

test("a failed passive probe cannot overwrite a write while reading the local Journal", async t => {
  const { port, remote } = scene(t);
  const c = new StageConnection(port, "A");
  const entered = deferred<void>();
  const gate = deferred<null>();
  remote.stageState = async () => { throw Error("lost"); };
  port.readLocalTodayJournal = () => { entered.resolve(); return gate.promise; };
  const pending = c.read();
  await entered.promise;
  const ack = await c.dispatch(task);
  gate.resolve(null);
  assert.equal(await pending, null);
  assert.equal(c.snapshot, ack);
});

test("passive probes coalesce; an explicit anchor is a serialized write, not a passive read", async t => {
  const { port, remote, original } = scene(t);
  const c = new StageConnection(port, "A");
  const read = holdRead(remote);
  const probe = c.read(null, false);
  await read.started;
  assert.equal(c.read(), probe);
  read.resolve(original);
  await probe;
  const gate = deferred<StageSnapshot>();
  const entered = deferred<void>();
  const order: string[] = [];
  remote.stageAnchor = async key => { order.push(key); entered.resolve(); return gate.promise; };
  remote.stageAction = async () => { order.push("edit"); return { snapshot: original, archivedInboxIds: [] }; };
  remote.stageState = async () => { order.push("poll"); return original; };
  const anchor = c.read("anchor");
  await entered.promise;
  const edit = c.dispatch(task);
  const poll = c.read();
  assert.deepEqual(order, ["anchor"]);
  gate.resolve(original);
  await Promise.all([anchor, edit, poll]);
  assert.deepEqual(order, ["anchor", "edit", "poll"]);
});

test("close and reopen on the same graph drops the abandoned response even from the next prepaint", async t => {
  const { overlay, remote, trusted, original } = scene(t);
  const old = holdRead(remote);
  const first = overlay.open();
  await old.started;
  overlay.close();
  remote.stageState = async () => paper("新纸", 2);
  await overlay.open();
  old.resolve(original);
  await first;
  assert.deepEqual(trusted, [2]);
  overlay.close();
  const next = holdRead(remote);
  const third = overlay.open();
  await next.started;
  assert.match(body(), /新纸/);
  assert.doesNotMatch(body(), /核对原稿/);
  next.resolve(paper("新纸", 2));
  await third;
});

test("a graph round-trip or disposal invalidates even an already-issued read", async t => {
  const { overlay, remote, invalidate, original, trusted } = scene(t);
  for (const stop of [() => { invalidate(); invalidate(); }, () => overlay.dispose()]) {
    const read = holdRead(remote);
    const opening = overlay.open();
    await read.started;
    stop();
    read.resolve(original);
    await assert.rejects(opening, /图谱/);
    assert.equal(overlay.isOpen, false);
    assert.deepEqual(trusted, []);
  }
});

test("switching during a capsule graph lookup rejects the original command, even A → B → A", async t => {
  const { overlay, port, invalidate, trusted, writes } = scene(t);
  for (const nextGraph of ["B", "A"]) {
    const guard = deferred<string>();
    port.readGraphId = () => guard.promise;
    const pending = overlay.dispatchAction(task);
    invalidate();
    if (nextGraph === "A") invalidate();
    guard.resolve(nextGraph);
    await assert.rejects(pending, /图谱/);
  }
  assert.deepEqual(writes, []);
  assert.deepEqual(trusted, []);
});

test("late active-graph report never imports a foreign Journal or licenses a write", async t => {
  const { overlay, port, remote, writes, trusted } = scene(t);
  let journalReads = 0;
  port.readLocalTodayJournal = async () => { journalReads++; return null; };
  remote.stageState = async () => paper("别图私稿", 99, "B");
  assert.equal(await overlay.fetchForCapsule(), null);
  await assert.rejects(overlay.dispatchAction(task));
  assert.equal(journalReads, 0);
  await overlay.open();
  assert.doesNotMatch(body(), /别图私稿/);
  await assert.rejects(overlay.dispatchAction(task));
  assert.deepEqual(writes, []);
  assert.deepEqual(trusted, []);
  remote.stageState = async () => paper(title, 4, "A");
  await overlay.open();
  assert.match(body(), /核对原稿/);
  await overlay.dispatchAction(task);
  assert.deepEqual(trusted, [4, 2]);
});

test("returning to a graph re-syncs a reset capsule once even if its cached paper is unchanged", async t => {
  const { overlay, trusted, invalidate } = scene(t);
  await overlay.open();
  invalidate();
  invalidate();
  await overlay.open();
  await overlay.open();
  assert.deepEqual(trusted, [1, 1]);
});
