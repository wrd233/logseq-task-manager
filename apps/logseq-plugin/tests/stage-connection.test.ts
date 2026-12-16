import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { StageEngine, TimeEngine, type StageSnapshot, type StageUserAction } from "@task-copilot/stage-runtime";
import { GlobalStageOverlay, type GlobalStageHostPort } from "../src/features/stage/overlay.ts";

function scene(t: TestContext, additions: Partial<GlobalStageHostPort> = {}) {
  const win = new Window({ url: "http://localhost/" });
  const previous = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, CSS: globalThis.CSS };
  Object.assign(globalThis, { window: win, document: win.document, HTMLElement: win.HTMLElement, CSS: win.CSS });
  const stage = new StageEngine();
  stage.setViewport({ activeTab: "today" });
  const plan = new TimeEngine();
  plan.placeDayItem({ title: "继续起草缓存设计", slotId: "morning" });
  const trusted: StageSnapshot[] = [];
  const notices: string[] = [];
  let version = 85;
  let online = true;
  let graph = "fixture:A";
  let sends = 0;
  let loseResponse = false;
  let probes = 0;
  const state = async () => {
    probes++;
    if (!online) throw new Error("COMPANION_OFFLINE");
    return { ...stage.buildSnapshot([], [], Date.now(), undefined, undefined, plan.buildSnapshot()), version };
  };
  const overlay = new GlobalStageOverlay({
    remote: {
      stageState: state,
      stageAnchor: state,
      stageAction: async action => {
        sends++;
        if (!online) throw new Error("COMPANION_OFFLINE");
        if (action.type === "time") plan.applyAction(action.action);
        if (action.type === "set-viewport") stage.setViewport(action.viewport);
        if (loseResponse) throw new Error("response lost");
        return { snapshot: await state(), archivedInboxIds: [] };
      },
    },
    readGraphId: async () => graph,
    readLocalCatalog: async () => ({ schemaVersion: 1, graphId: graph, graphName: "测试", refreshedAt: Date.now(), works: [] }),
    onSnapshot: snap => trusted.push(snap),
    openProject: async () => undefined, promoteTodo: async () => undefined,
    openExternalUrl: async () => undefined, notify: m => { notices.push(m); },
    ...additions,
  });
  t.after(() => { overlay.dispose(); Object.assign(globalThis, previous); void win.close(); });
  const retry = async () => {
    const button = document.querySelector<HTMLButtonElement>("[data-retry-connection]");
    assert.ok(button);
    button.click();
    await new Promise(r => setTimeout(r, 20));
  };
  const toggle = (value: boolean) => { online = value; };
  return { overlay, trusted, notices, retry, toggle, plan, sends: () => sends, probes: () => probes,
    switchGraph: () => { graph = "fixture:B"; stage.setViewport({ activeTab: "today" }); }, loseResponse: () => { loseResponse = true; },
    reboot: () => { online = true; version = 1; loseResponse = false; stage.setViewport({ activeTab: "season" }); } };
}

const task: StageUserAction = { type: "time", action: { type: "place-day-item", slotId: "afternoon", title: "意外打断前的原句" } };

test("offline shows the last confirmed snapshot and reconnects at a lower service version without resending writes", async t => {
  const d = scene(t);
  await d.overlay.open();
  assert.equal(d.trusted.at(-1)?.version, 85);
  d.toggle(false);
  await d.overlay.open();
  assert.match(document.body.textContent ?? "", /继续起草缓存设计/);
  assert.match(document.body.textContent ?? "", /伴随服务未连接/);
  await assert.rejects(d.overlay.dispatchAction(task), /未保存/);
  assert.equal(d.sends(), 0);
  assert.equal(d.trusted.length, 1, "no fabricated snapshot forwarded to focus");
  d.reboot();
  await d.retry();
  assert.equal(d.trusted.at(-1)?.version, 1);
  assert.equal(d.trusted.at(-1)?.viewport.activeTab, "today", "restarting Companion must not force its default season tab");
  assert.equal(d.sends(), 0);
  await d.overlay.dispatchAction(task);
  assert.equal(d.sends(), 1);
  d.toggle(false);
  await d.overlay.open();
  assert.match(document.body.textContent ?? "", /意外打断前的原句/);
  d.reboot();
  await d.retry();
  const changed = await d.overlay.dispatchAction({ type: "set-viewport", viewport: { activeTab: "week" } });
  assert.equal(changed.viewport.activeTab, "week", "explicit navigation takes precedence over reconnect restoration");
});

test("a lost reply is not failure or success; refresh reads the write exactly once", async t => {
  const d = scene(t);
  await d.overlay.open();
  d.loseResponse();
  await assert.rejects(d.overlay.dispatchAction(task), /未能确认|未确认|无法确认/);
  assert.equal(d.sends(), 1);
  assert.doesNotMatch(d.notices.join(""), /已放入|已保存/);
  await assert.rejects(d.overlay.dispatchAction(task), /未保存/);
  d.reboot();
  await d.retry();
  assert.equal(d.sends(), 1);
  assert.equal(d.trusted.at(-1)?.time?.todaySlots[1]?.items.filter(x => x.title === "意外打断前的原句").length, 1);
});

test("an offline graph switch never reuses a different graph's last plan", async t => {
  const d = scene(t);
  await d.overlay.open();
  d.toggle(false);
  d.switchGraph();
  await assert.rejects(d.overlay.dispatchAction(task), /图谱/);
  assert.equal(d.sends(), 0);
  await d.overlay.open();
  assert.doesNotMatch(document.body.textContent ?? "", /继续起草缓存设计/);
});

test("a real local Journal acknowledgment remains distinct from a companion write across midnight", async t => {
  const rows: unknown[] = [];
  const d = scene(t, { saveLocalEveningNote: async input => { rows.push(input); } });
  d.toggle(false);
  await d.overlay.open();
  const note = { requestId: "abc", date: "2026-12-15", graphId: "fixture:A", text: "  窗外还在落雨。\n  " };
  const snap = await d.overlay.dispatchAction({ type: "save-evening-note", ...note });
  assert.equal(snap.connection?.status, "offline");
  assert.equal(d.sends(), 0);
  assert.deepEqual(rows, [note]);
  await assert.rejects(d.overlay.dispatchAction({ type: "save-evening-note", ...note, graphId: "fixture:B" }), /图谱/);
  await assert.rejects(d.overlay.dispatchAction({ type: "save-evening-note", ...note, text: " " }));
  assert.equal(rows.length, 1);
});

test("automatic polling reconnects twice and an offline form keeps the exact selection and text", async t => {
  const d = scene(t);
  let probe: (() => void) | undefined;
  const original = window.setInterval.bind(window);
  window.setInterval = ((handler: TimerHandler, delay?: number) => {
    if (delay === 2400 && typeof handler === "function") { probe = () => handler(); return 117; }
    return original(handler, delay);
  }) as typeof window.setInterval;
  const settle = () => new Promise(r => setTimeout(r, 20));
  await d.overlay.open();
  assert.ok(probe, "poll timer installed");
  const form = document.querySelector<HTMLFormElement>('[data-slot-add-form="afternoon"]')!;
  const input = form.querySelector<HTMLInputElement>('input[name="title"]')!;
  const text = "  修改周会原稿：先说结果  ";
  input.focus();
  input.value = text;
  input.setSelectionRange(3, 7);
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
  d.toggle(false);
  form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await settle();
  assert.equal(document.activeElement === input, true, "failed request did not replace focused input");
  assert.deepEqual([input.selectionStart, input.selectionEnd, input.value], [3, 7, text]);
  assert.match(document.querySelector("[data-tcs-toast]")?.textContent ?? "", /未保存/);
  d.reboot();
  probe();
  await settle();
  assert.equal(d.trusted.at(-1)?.version, 1);
  assert.equal(d.trusted.at(-1)?.viewport.activeTab, "today", "restarting Companion must not force its default season tab");
  assert.equal(document.activeElement === input, true);
  assert.equal(input.value, text);
  d.toggle(false);
  probe();
  await settle();
  d.toggle(true);
  probe();
  await settle();
  assert.equal(d.trusted.length, 3, "both reconnections were observed");
  assert.equal(d.sends(), 1, "reconnection never resubmits");
  assert.equal(input.value, text);
  d.overlay.close();
  await d.overlay.open();
  const restored = document.querySelector<HTMLInputElement>('[data-slot-add-form="afternoon"] input[name="title"]');
  assert.equal(restored?.value, text, "unsubmitted text reopens only on this graph");
  d.switchGraph();
  await d.overlay.open();
  assert.equal(document.querySelector<HTMLInputElement>('[data-slot-add-form="afternoon"] input[name="title"]')?.value, "");
});

test("a delayed lookup cannot publish after changing graph or closing the overlay", async t => {
  let release!: (snap: StageSnapshot) => void;
  const pending = new Promise<StageSnapshot>(resolve => { release = resolve; });
  const d = scene(t, { remote: {
    stageState: () => pending,
    stageAnchor: () => pending,
    stageAction: async () => { throw new Error("not expected"); },
  } });
  const opening = d.overlay.open();
  await new Promise(r => setTimeout(r, 10));
  d.switchGraph();
  d.overlay.close();
  release(new StageEngine().buildSnapshot([], []));
  await assert.rejects(opening, /图谱/);
  assert.equal(d.trusted.length, 0);
  assert.equal(d.overlay.isOpen, false);
});
