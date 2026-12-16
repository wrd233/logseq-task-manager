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

test("a one-line task has no heavy card, timer stays secondary, and unknown calendar is said once", async (t) => {
  const d = desk(t, "today", { onOpenJournal: () => true });
  d.plan.placeDayItem({ title: "交接：把栈桥验收表发给叶班长", date: "2026-12-14", slotId: "morning" }, NOW);
  d.view.update(d.data());
  await d.click('[data-cadence="morning"]');
  assert.equal(document.querySelector("[data-morning-choice].tcs-sheet"), null);
  assert.equal(d.get("[data-start-attention]").classList.contains("tcs-btn-primary"), false);
  assert.match(d.get("[data-journal]").textContent ?? "", /日记/u);
  assert.equal(d.get("[data-constraint]").textContent?.trim(), "日历未连接");
});

test("blank shutdown remains quiet through input composition, and re-entering restores save eligibility", async (t) => {
  const d = desk(t, "today");
  await d.click('[data-cadence="shutdown"]');
  const disabled = () => d.get("[data-shutdown-form] button[type=submit]").disabled;
  assert.ok(disabled());
  const field = d.input("[data-shutdown-form] textarea", "   ");
  assert.ok(disabled());
  field.dispatchEvent(new window.Event("compositionstart", { bubbles: true }));
  d.input("[data-shutdown-form] textarea", "回来先对账");
  assert.ok(disabled());
  field.dispatchEvent(new window.Event("compositionend", { bubbles: true }));
  assert.equal(disabled(), false);
  await d.click('[data-cadence="weekend"]');
  await d.click('[data-cadence="shutdown"]');
  assert.equal(disabled(), false);
  await d.submit("[data-shutdown-form]");
  assert.ok(disabled());
});

test("the same draft identity survives uncertain replies; a genuine retype is a new request even with the same text", async (t) => {
  const d = desk(t, "week");
  const title = "交接：把栈桥验收表发给叶班长";
  d.fail(true);
  const input = "[data-week-add-form] input";
  d.input(input, title);
  const request = async () => {
    await d.submit("[data-week-add-form]");
    const a = d.sent.at(-1);
    assert.ok(a?.type === "time" && a.action.type === "add-week-move");
    assert.ok(a.action.requestId);
    return a.action;
  };
  const first = await request();
  await d.click('[data-cadence="quarter"]');
  await d.click('[data-tcs-tab="week"]');
  const second = await request();
  assert.equal(first.requestId, second.requestId);
  d.input(input, "");
  d.input(input, title);
  const fresh = await request();
  assert.notEqual(first.requestId, fresh.requestId);
  d.plan.applyAction(first, NOW);
  d.view.update(d.data());
  assert.equal(d.get<HTMLInputElement>(input).value, title, "equal title is not proof of a second save");
  d.plan.applyAction(fresh, NOW);
  d.view.update(d.data());
  assert.equal(d.get<HTMLInputElement>(input).value, "");
  assert.equal(d.data().time?.weekMoves.length, 2);
});

test("empty acknowledgements, a wrong graph and another operation do not clear standalone Journal text", async (t) => {
  let attempts = 0;
  const d = desk(t, "today", { source: "standalone", dispatch: async (action) => {
    assert.ok(action.type === "save-evening-note");
    attempts++;
    assert.ok(current.reflection);
    const reflection = {
      ...current.reflection, graphId: attempts === 2 ? "wrong" : ORIGINAL.graphId,
      acknowledgedNoteIds: attempts === 1 ? [] : attempts === 3 ? ["someone-else"] : [action.requestId],
    };
    return { ...current, reflection };
  } });
  const { reflectToday } = await import("@task-copilot/stage-runtime");
  const current: StageSnapshot = { ...d.data(), reflection: reflectToday({ graphId: ORIGINAL.graphId, date: "2026-12-14" }) };
  d.view.update(current);
  await d.click('[data-cadence="reflect"]');
  const raw = "我  想慢一点。\n 不抹掉原来的间隔。";
  const editor = d.input("[data-rf-note] textarea", raw);
  for (let i = 0; i < 3; i++) {
    await d.submit("[data-rf-note]");
    assert.equal(editor.value, raw);
    assert.doesNotMatch(d.get("[data-rf-receipt]").textContent ?? "", /已存进/u);
  }
  await d.submit("[data-rf-note]");
  assert.equal(attempts, 4);
  assert.equal(editor.value, "");
});

test("switching posture dismisses stale confirmations without changing planning data", async (t) => {
  const d = desk(t, "today");
  d.input('[data-slot-add-form="morning"] input', "核对船班");
  await d.submit('[data-slot-add-form="morning"]');
  assert.equal(d.get("[data-tcs-toast]").style.display, "flex");
  await d.click('[data-cadence="shutdown"]');
  assert.equal(d.get("[data-tcs-toast]").style.display, "none");
  assert.equal(d.data().time?.todaySlots[0]?.items[0]?.title, "核对船班");
});

test("weekend uses exactly five verified weekdays, with real busy time and no synthetic empty bars", async (t) => {
  const d = desk(t, "today");
  await d.click('[data-cadence="weekend"]');
  assert.equal(Boolean(document.querySelector("[data-week-mist]")), false);
  const days = d.plan.buildSnapshot(NOW, [{
    id: "calendar-test", title: "交接", calendarName: "测试", date: "2026-12-21", startTime: "10:00", endTime: "10:30",
    startAt: "2026-12-21T10:00", endAt: "2026-12-21T10:30", durationMinutes: 30, slotId: "morning",
  }], { status: "ok", throughDate: "2026-12-25", eventCount: 1, checkedAt: NOW, footprintCalendarEnabled: false, footprintCalendarName: "测试" });
  d.view.update({ ...d.data(), time: days });
  const bars = d.get("[data-week-mist]");
  assert.equal(bars.childElementCount, 5);
  assert.match(bars.firstElementChild?.textContent ?? "", /30 分钟/u);
  assert.equal(bars.querySelectorAll("b").length, 5);
});

// The Logseq host consumes Escape in capture and calls focusZoomOut; standalone
// hosts deliver it to the stage. Exercise both paths, not a renderer-only mock.
function escapeDesk(target: HTMLElement, extra: KeyboardEventInit = {}) {
  target.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...extra }));
}

for (const origin of ["morning", "shutdown", "weekend", "quarter"] as const) {
  test(`internal Journal from ${origin} closes to the same paper, not the host`, async t => {
    let exits = 0;
    const d = desk(t, "season", { onRequestClose: () => { exits++; }, showCloseButton: true });
    d.plan.placeDayItem({ date: "2026-12-14", slotId: "morning", title: "核对接驳表" }, NOW);
    d.plan.placeDayItem({ date: "2026-12-14", slotId: "afternoon", title: "核对现场名单" }, NOW);
    d.view.update(d.data());
    await d.click('[data-cadence="' + origin + '"]');
    const pick = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-closure-id]")).at(-1)!;
    assert.ok(pick, origin);
    pick.click();
    const list = d.get("[data-closure-overview]");
    list.scrollTop = 96;
    const at = list.scrollTop;
    const active = () => d.get('[data-closure-id][aria-pressed=true]').dataset.closureId;
    const selected = pick.dataset.closureId;
    assert.equal(active(), selected);
    for (const how of ["button", "capture", "standalone"]) {
      await d.click("[data-cadence=reflect]");
      assert.equal(d.get(".tcs-root").dataset.activeTab, "reflect");
      assert.match(d.get("[data-close-reflect]").title, /回到/u);
      if (how === "button") await d.click("[data-close-reflect]");
      else if (how === "capture") d.view.focusZoomOut();
      else escapeDesk(d.get("[data-close-reflect]"));
      await d.settle();
      assert.equal(d.get("[data-attention-view]").dataset.attentionView, origin);
      assert.equal(active(), selected);
      assert.equal(d.get("[data-closure-overview]").scrollTop, at);
      assert.equal(exits, 0);
      assert.equal(d.sent.length, 0);
    }
    await d.click("[data-tcs-close]");
    assert.equal(exits, 1);
  });
}

test("direct Journal has no fabricated morning parent", async t => {
  let exits = 0;
  const d = desk(t, "reflect", { onRequestClose: () => { exits++; } });
  assert.equal(d.get("[data-stage-back]").hidden, true);
  await d.click("[data-close-reflect]");
  assert.equal(exits, 1);
});

test("Escape and the inbox close button do not skip a day, a plan or a workbench root", async t => {
  let exits = 0;
  const d = desk(t, "season", { showCloseButton: true, onRequestClose: () => { exits++; } });
  const input = '[data-slot-add-form="morning"] input';
  const value = () => d.get<HTMLInputElement>(input).value;
  await d.click("[data-open-planning]");
  d.input(input, "今天，送回票根");
  await d.click("[data-day-mode=tomorrow]");
  assert.equal(value(), "");
  d.input(input, "明早，交接车钥匙");
  await d.click("[data-tcs-tab=week]");
  await d.click("[data-tcs-toggle-inbox]");
  assert.equal(d.get("[data-tcs-toggle-inbox]").getAttribute("aria-expanded"), "true");
  d.view.focusZoomOut();
  assert.equal(d.get("[data-tcs-toggle-inbox]").getAttribute("aria-expanded"), "false");
  assert.equal(d.get(".tcs-root").dataset.activeTab, "week");
  await d.click("[data-tcs-toggle-inbox]");
  await d.click("[data-close-inbox]");
  assert.equal(d.get(".tcs-root").dataset.activeTab, "week");
  d.view.focusZoomOut();
  await d.settle();
  assert.equal(value(), "明早，交接车钥匙");
  escapeDesk(d.get(input), { repeat: true });
  assert.equal(value(), "明早，交接车钥匙");
  escapeDesk(d.get(input));
  assert.equal(value(), "今天，送回票根");
  await d.click("[data-stage-back]");
  assert.equal(d.get(".tcs-root").dataset.cadenceView, "morning");
  d.view.focusZoomOut();
  assert.equal(exits, 0);
  assert.equal(document.activeElement?.hasAttribute("data-tcs-close"), true);
  assert.ok(d.sent.every(action => action.type === "set-viewport"));
});

test("keyboard selection keeps the same overview and dispatches only the chosen real item", async t => {
  const d = desk(t, "season");
  for (const title of ["第一次核对", "第二次核对", "第三次核对"]) {
    d.plan.placeDayItem({ date: "2026-12-14", slotId: "morning", title }, NOW);
  }
  d.view.update(d.data());
  const list = d.get("[data-closure-overview]");
  const focus = d.get("[data-closure-focus]");
  const rows = Array.from(list.querySelectorAll<HTMLButtonElement>("[data-closure-id]"));
  assert.ok(rows.length >= 3);
  const first = rows[0]!;
  first.focus();
  const key = (key: string) => document.activeElement?.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true }));
  key("ArrowDown");
  assert.equal(document.activeElement === rows[1], true);
  assert.equal(rows[1]?.getAttribute("aria-pressed"), "true");
  assert.match(focus.textContent ?? "", /第二次核对/u);
  assert.equal(list.isConnected, true);
  assert.equal(d.get("[data-closure-overview]") === list, true);
  assert.equal(d.get("[data-closure-focus]") === focus, true);
  key("Home");
  assert.equal(document.activeElement === first, true);
  key("End");
  assert.equal(document.activeElement === rows.at(-1), true);
  key("Home");
  key("ArrowDown");
  assert.equal(list.querySelectorAll('[tabindex="0"][data-closure-id]').length, 1);
  assert.equal(d.sent.length, 0);
  await d.click("[data-start-attention]");
  assert.equal(d.plan.getRegistry().activeFocus?.title, "第二次核对");
});

test("standalone text has an explicit discard boundary; composition, Escape and later re-entry do not lose it", async t => {
  let exits = 0;
  const d = desk(t, "today", { source: "standalone", showCloseButton: true, onRequestClose: () => { exits++; } });
  const selector = '[data-slot-add-form="morning"] input';
  const field = d.input(selector, "  留到明早  ");
  field.focus();
  field.dispatchEvent(new window.Event("compositionstart", { bubbles: true }));
  await d.click("[data-cadence=reflect]");
  d.view.focusZoomOut();
  await d.click("[data-tcs-close]");
  assert.equal(exits, 0);
  assert.equal(d.get(".tcs-root").dataset.activeTab, "today");
  assert.equal(d.get("[data-exit-warning]").hidden, true);
  field.dispatchEvent(new window.Event("compositionend", { bubbles: true }));
  await d.click("[data-cadence=reflect]");
  await d.click("[data-close-reflect]");
  assert.equal(d.get<HTMLInputElement>(selector).value, "  留到明早  ");
  await d.click("[data-tcs-close]");
  assert.equal(d.get("[data-exit-warning]").hidden, false);
  escapeDesk(d.get("[data-keep-writing]"));
  assert.equal(d.get("[data-exit-warning]").hidden, true);
  assert.equal(exits, 0);
  await d.click("[data-tcs-close]");
  await d.click("[data-discard-exit]");
  assert.equal(exits, 1);
});

test("stale weekend choice cannot be used after completion, even with an old UI reference", async t => {
  const d = desk(t, "today");
  await d.click("[data-cadence=weekend]");
  const button = d.get("[data-week-pick]");
  const next = d.data();
  next.areas[0]!.projects[0]!.lifecycleState = "done";
  d.view.update(next);
  assert.equal(button.isConnected, false);
  button.click();
  assert.equal(document.querySelectorAll("[data-week-pick]").length, 0);
  assert.equal(d.sent.length, 0);
});

test("a role redraw and a return from Journal must rebind the open local editor to Escape", async t => {
  const d = desk(t, "season");
  await d.click("[data-cadence=quarter]");
  await d.click("[data-quarter-draft] summary");
  const text = "不另开新线";
  const anti = '[data-quarter-form] [name=antiGoal]';
  d.input(anti, text);
  await d.click("[data-quarter-role=side]");
  assert.equal(d.get<HTMLDetailsElement>("[data-quarter-draft]").open, true);
  d.view.focusZoomOut();
  assert.equal(d.get<HTMLDetailsElement>("[data-quarter-draft]").open, false);
  assert.equal(d.get<HTMLTextAreaElement>(anti).value, text);
  d.plan.placeDayItem({ date: "2026-12-15", slotId: "morning", title: "原定联调" }, NOW);
  d.view.update(d.data());
  await d.click("[data-cadence=shutdown]");
  await d.click("[data-change-first] summary");
  const step = '[data-shutdown-form] textarea';
  d.input(step, "先送钥匙");
  await d.click("[data-cadence=reflect]");
  await d.click("[data-close-reflect]");
  assert.equal(d.get<HTMLDetailsElement>("[data-change-first]").open, true);
  d.view.focusZoomOut();
  assert.equal(d.get<HTMLDetailsElement>("[data-change-first]").open, false);
  assert.equal(d.get<HTMLTextAreaElement>(step).value, "先送钥匙");
  assert.equal(d.sent.length, 0);
});

test("a slow completion receives one toggle while the same tomorrow form survives selection and retry", async t => {
  const sent: StageUserAction[] = [];
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const d = desk(t, "season", { dispatch: async action => {
    sent.push(action);
    await pending;
    throw new Error("伴随服务未连接，未保存");
  } });
  for (const title of ["东桥", "西桥"]) d.plan.placeDayItem({ date: "2026-12-14", title, slotId: "morning" }, NOW);
  d.view.update(d.data());
  await d.click("[data-cadence=shutdown]");
  const form = d.get("[data-shutdown-form]");
  const input = d.input("[data-shutdown-form] textarea", "确认灯位");
  d.get("[data-closure-id]").click();
  assert.equal(d.get("[data-shutdown-form]") === form, true);
  const toggle = d.get("[data-day-toggle]");
  toggle.click();
  toggle.click();
  assert.equal(sent.length, 1);
  release();
  await d.settle();
  toggle.click();
  await d.settle();
  assert.equal(sent.length, 2);
  assert.equal(input.value, "确认灯位");
});

test("a pending poll can retract a weekend candidate without interrupting a separate typed plan", async t => {
  const d = desk(t, "season");
  await d.click("[data-cadence=weekend]");
  const field = "[data-weekend-form] input";
  const custom = d.input(field, "周三交接图纸");
  custom.focus();
  const button = d.get("[data-week-pick]");
  const changed = d.data();
  changed.areas[0]!.projects[0]!.lifecycleState = "done";
  d.view.update(changed);
  assert.equal(document.activeElement === custom, true);
  assert.equal(button.isConnected, true);
  button.click();
  await d.settle();
  assert.equal(d.sent.length, 0);
  assert.equal(d.get<HTMLInputElement>(field).value, "周三交接图纸");
  assert.equal(document.querySelectorAll("[data-week-pick]").length, 0);
  assert.match(d.get("[data-tcs-toast]").textContent ?? "", /已不在候选中/u);
});
