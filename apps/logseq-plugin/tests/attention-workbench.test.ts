import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Window } from "happy-dom";
import { workKey, type CatalogSnapshot } from "@task-copilot/contracts";
import {
  StageEngine,
  TimeEngine,
  mountSharedStageView,
  type StageSnapshot,
  type StageUserAction,
  type StageViewPort,
  type StageViewTab,
} from "@task-copilot/stage-runtime";

const NOW = new Date(2026, 11, 14, 8, 22).getTime();
const ORIGINAL = { kind: "logseq", graphId: "graph:/desk", rootUuid: "refund", sourceKind: "page" } as const;
const catalog: CatalogSnapshot = {
  schemaVersion: 1, graphId: ORIGINAL.graphId, graphName: "纸上", refreshedAt: NOW,
  works: [{ workRef: ORIGINAL, title: "退款条件", objectType: "Project", location: "产品 / 退款", updatedAt: NOW - 8 * 86_400_000 }],
};

function desk(t: TestContext, tab: StageViewTab, extra: Partial<StageViewPort> = {}) {
  const win = new Window({ url: "http://localhost/" });
  const before = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, CSS: globalThis.CSS };
  Object.assign(globalThis, { window: win, document: win.document, HTMLElement: win.HTMLElement, CSS: win.CSS });
  const engine = new StageEngine();
  const plan = new TimeEngine();
  const proposal = engine.proposeAreas({ catalog: [catalog], agent: "test",
    areas: [{ name: "产品", focusRole: "main", workKeys: [workKey(ORIGINAL)] }] });
  engine.resolveProposals([{ proposalId: proposal.id, action: "accept" }], NOW);
  engine.setViewport({ activeTab: tab });
  const data = (): StageSnapshot => engine.buildSnapshot([catalog], [], NOW, undefined, undefined, plan.buildSnapshot(NOW));
  const sent: StageUserAction[] = [];
  let failure = false;
  const view = mountSharedStageView(document.body, {
    source: "logseq", dispatch: async (action) => {
      sent.push(action);
      if (failure && action.type !== "set-viewport") throw new Error("伴随服务未连接，未保存");
      if (action.type === "time") plan.applyAction(action.action, NOW);
      else engine.applyUserAction(action, { catalog: [catalog], inbox: [], now: NOW });
      return data();
    }, ...extra,
  });
  view.update(data());
  t.after(() => { view.dispose(); Object.assign(globalThis, before); void win.close(); });
  const get = <E extends HTMLElement = HTMLButtonElement>(selector: string) => {
    const el = document.querySelector<E>(selector);
    assert.ok(el, selector);
    return el;
  };
  const settle = () => new Promise<void>((r) => setTimeout(r, 12));
  const click = async (selector: string) => { get(selector).click(); await settle(); };
  const submit = async (selector: string) => {
    get(selector).dispatchEvent(new window.Event("submit", { cancelable: true, bubbles: true }));
    await settle();
  };
  const input = (selector: string, value: string) => {
    const box = get<HTMLInputElement>(selector);
    box.value = value;
    box.dispatchEvent(new window.Event("input", { bubbles: true }));
    return box;
  };
  return { engine, plan, view, sent, data, click, submit, input, get, settle, fail(flag: boolean) { failure = flag; } };
}

test("absence of a calendar is unknown, not free time, even before the first trusted snapshot", async (t) => {
  const d = desk(t, "today");
  const paper = () => d.get("[data-tcs-stage]").textContent ?? "";
  assert.match(paper(), /日历未连接/u);
  assert.doesNotMatch(paper(), /可用|固定日程 空/u);
  await d.click('[data-tcs-tab="week"]');
  assert.doesNotMatch(paper(), /固定日程 空|常规能量周|留白/u);
  assert.match(paper(), /日历未连接/u);
  d.view.update({ ...d.data(), connection: { status: "offline" } });
  assert.match(document.body.textContent ?? "", /伴随服务未连接/u);
  assert.doesNotMatch(document.body.textContent ?? "", /三口袋 0|小尾巴 0|0 条|固定日程 空/u);
});

test("unconfirmed input survives IME, loss of service, poll, blur and successful retry", async (t) => {
  const d = desk(t, "today");
  const form = '[data-slot-add-form="morning"]';
  const raw = " 审阅 <退款> & 期限 ";
  d.fail(true);
  const input = d.input(form + " input", raw);
  input.focus();
  input.dispatchEvent(new window.Event("compositionstart", { bubbles: true }));
  await d.submit(form);
  assert.equal(d.sent.length, 0);
  input.dispatchEvent(new window.Event("compositionend", { bubbles: true }));
  await d.submit(form);
  assert.equal(input.value, raw);
  assert.match(d.get("[data-tcs-toast]").textContent ?? "", /未保存/u);
  d.view.update({ ...d.data(), connection: { status: "offline", lastSyncedAt: NOW } });
  assert.equal(document.activeElement, input);
  input.blur();
  await d.settle();
  assert.equal(d.get<HTMLInputElement>(form + " input").value, raw);
  d.fail(false);
  d.view.update({ ...d.data(), connection: { status: "online" } });
  assert.equal(d.get<HTMLInputElement>(form + " input").value, raw);
  await d.submit(form);
  assert.equal(d.plan.getRegistry().dayItems.length, 1);
  assert.equal(d.get<HTMLInputElement>(form + " input").value, "");
});

test("candidate → week → day → timer carries the original work, not a display title", async (t) => {
  const d = desk(t, "week");
  await d.click("[data-candidate-to-week]");
  assert.deepEqual(d.plan.getRegistry().weekMoves[0]?.workRef, ORIGINAL);
  await d.click('[data-week-to-day$="|morning"]');
  assert.deepEqual(d.plan.getRegistry().dayItems[0]?.workRef, ORIGINAL);
  await d.click('[data-tcs-tab="today"]');
  await d.click("[data-day-focus]");
  assert.deepEqual(d.plan.getRegistry().activeFocus?.workRef, ORIGINAL);
});

test("deferring a tomorrow conflict names and saves the day after tomorrow, not 'tomorrow'", async (t) => {
  const d = desk(t, "today");
  d.plan.placeDayItem({ date: "2026-12-15", slotId: "morning", title: "第一件" }, NOW);
  d.view.update(d.data());
  await d.click('[data-day-mode="tomorrow"]');
  const form = '[data-slot-add-form="morning"]';
  d.input(form + " input", "第二件");
  await d.submit(form);
  const defer = '[data-friction-resolve="defer-tomorrow"]';
  assert.match(d.get(defer).textContent ?? "", /12 月 16 日（周三）上午/u);
  await d.click(defer);
  assert.equal(d.plan.getRegistry().dayItems.find((i) => i.title === "第二件")?.date, "2026-12-16");
  assert.match(d.get("[data-tcs-toast]").textContent ?? "", /12 月 16 日（周三）上午/u);
});
test("restart into the default map cannot hide a failed draft, even while retrying after blur", async (t) => {
  const d = desk(t, "today");
  const field = '[data-slot-add-form="morning"] input';
  const value = "最后两个字还在";
  d.input(field, value).focus();
  d.fail(true);
  await d.submit('[data-slot-add-form="morning"]');
  d.get(field).blur();
  const snapshot = d.data();
  d.view.update({ ...snapshot, connection: { status: "offline", lastSyncedAt: NOW } });
  d.view.update({ ...snapshot, connection: { status: "online" }, viewport: { ...snapshot.viewport, activeTab: "season" } });
  assert.equal(d.get<HTMLInputElement>(field).value, value);
  assert.equal(d.get(".tcs-root").dataset.activeTab, "today");
});

test("50 captures and 7 old plans leave one promise visible; reading a block never changes the timer", async (t) => {
  const opened: string[] = [];
  const d = desk(t, "today", { onOpenTargetInLogseq(target) { opened.push(target.workRef.kind === "logseq" ? target.workRef.rootUuid : "wrong"); } });
  for (let i = 0; i < 7; i++) d.plan.placeDayItem({ title: "旧事 " + i, slotId: "afternoon", date: "2026-12-07" }, NOW - 7 * 86400000);
  d.plan.placeDayItem({ title: "审核退款条件", workRef: ORIGINAL, date: "2026-12-14", slotId: "morning" }, NOW - 3 * 86400000);
  const captures = Array.from({ length: 50 }, (_, i) => ({
    id: String(i), text: i === 1 ? "答应小王 12 月 18 日交付判据" : i === 47 ? "答应老严明天回电" : "顺手回消息 " + i,
    status: "new", createdAt: NOW, updatedAt: NOW,
  }));
  d.view.update(d.engine.buildSnapshot([catalog], captures, NOW, undefined, undefined, d.plan.buildSnapshot(NOW)));
  assert.equal(document.querySelector(".tcs-restart-card"), null);
  assert.equal(d.get<HTMLDetailsElement>("[data-prior-plans]").open, false);
  assert.equal(d.get("[data-prior-plans]").querySelectorAll("[data-carryover]").length, 21);
  assert.equal(document.querySelectorAll("[data-pinned-commitment]").length, 1);
  assert.match(d.get("[data-pinned-commitment]").textContent ?? "", /老严/u);
  assert.equal(d.get("[data-tcs-inbox-pane]").classList.contains("is-collapsed"), true);
  assert.equal(document.querySelectorAll("[data-inbox-id]").length, 0);
  await d.click("[data-day-resume]");
  assert.deepEqual(opened, ["refund"]);
  assert.equal(d.plan.getRegistry().activeFocus, null);
  assert.equal(d.sent.length, 0);
});

test("open the first real project in a single step; no timer, no inbox sorting or phantom start", async (t) => {
  const opened: string[] = [];
  const d = desk(t, "season", {
    onOpenTargetInLogseq: (work) => { opened.push(work.title); },
    onOpenJournal: () => false,
  });
  assert.equal(d.get('[data-cadence="morning"]').getAttribute("aria-current"), "page");
  assert.match(d.get('[data-attention-view="morning"]').textContent ?? "", /退款条件/u);
  await d.click("[data-continue-work]");
  assert.deepEqual(opened, ["退款条件"]);
  assert.equal(d.sent.length, 0);
  await d.click("[data-journal]");
  assert.match(d.get("[data-tcs-toast]").textContent ?? "", /未能打开/u);
  await d.click("[data-open-planning]");
  assert.ok(d.get('[data-slot-add-form="morning"]'));
});

test("shutdown leaves one real step on the correct date; hidden forms and failures keep drafts", async (t) => {
  const d = desk(t, "today");
  await d.click('[data-cadence="shutdown"]');
  const fields = '[data-shutdown-form] textarea';
  const raw = "先发《退款答复》草案给小张";
  d.input(fields, raw);
  await d.click('[data-cadence="weekend"]');
  await d.click('[data-cadence="shutdown"]');
  assert.equal(d.get<HTMLTextAreaElement>(fields).value, raw);
  d.fail(true);
  await d.submit("[data-shutdown-form]");
  assert.equal(d.get<HTMLTextAreaElement>(fields).value, raw);
  d.fail(false);
  await d.submit("[data-shutdown-form]");
  assert.equal(d.data().time?.tomorrowSlots[0]?.items[0]?.title, raw);
  assert.equal(d.get<HTMLTextAreaElement>(fields).value, "");
  assert.match(d.get("[data-tcs-toast]").textContent ?? "", /12 月 15 日/u);
});

test("a next-week choice stays next-week, never silently this week, and cannot be picked twice", async (t) => {
  const d = desk(t, "week");
  await d.click('[data-cadence="weekend"]');
  const page = () => d.get('[data-attention-view="weekend"]').textContent ?? "";
  assert.match(page(), /12 月 21 日/u);
  assert.doesNotMatch(page(), /可用|留白|日程空/u);
  await d.click("[data-week-pick]");
  assert.equal(d.data().time?.weekMoves.length, 0);
  assert.equal(d.data().time?.nextWeekMoves?.[0]?.title, "退款条件");
  assert.equal(document.querySelector("[data-week-pick]"), null);
  assert.match(page(), /退款条件/u);
});

test("quarter edits use real area metadata and do not rewrite the source or lose drafts", async (t) => {
  const d = desk(t, "today");
  await d.click('[data-cadence="quarter"]');
  const fields = '[data-quarter-form] textarea[name="quarterGoal"]';
  d.input(fields, "向 3 位使用者交付退款方案");
  d.input('[data-quarter-form] textarea[name="antiGoal"]', "不改支付链路");
  d.input('[data-quarter-form] input[name="weeklyMinimum"]', "周五回一封信");
  d.fail(true);
  await d.submit("[data-quarter-form]");
  assert.equal(d.get<HTMLTextAreaElement>(fields).value, "向 3 位使用者交付退款方案");
  d.fail(false);
  await d.submit("[data-quarter-form]");
  assert.equal(d.data().areas[0]?.quarterGoal, "向 3 位使用者交付退款方案");
  assert.equal(d.data().areas[0]?.antiGoal, "不改支付链路");
  assert.equal(d.data().areas[0]?.weeklyMinimum, "周五回一封信");
  assert.equal(d.data().areas[0]?.projects[0]?.title, "退款条件");
});
