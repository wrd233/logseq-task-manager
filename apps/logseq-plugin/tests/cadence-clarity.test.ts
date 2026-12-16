import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Window } from "happy-dom";
import { workKey, type CatalogSnapshot } from "@task-copilot/contracts";
import { mountSharedStageView, StageEngine, TimeEngine, type StageUserAction } from "@task-copilot/stage-runtime";

const dusk = new Date(2026, 11, 16, 18, 7).getTime();
const date = "2026-12-17";
const page = { kind: "logseq", sourceKind: "page", graphId: "isolated", rootUuid: "test" } as const;
const catalog: CatalogSnapshot = { schemaVersion: 1, graphId: page.graphId, graphName: "试写", refreshedAt: dusk,
  works: [{ objectType: "Project", title: "栈桥", updatedAt: dusk, location: "", workRef: page }] };

function mount(t: TestContext, count = 0) {
  const win = new Window({ url: "http://localhost/" });
  const original = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, CSS: globalThis.CSS };
  Object.assign(globalThis, { window: win, document: win.document, HTMLElement: win.HTMLElement, CSS: win.CSS });
  const stage = new StageEngine();
  const proposal = stage.proposeAreas({ catalog: [catalog], agent: "fixture",
    areas: [{ name: "堤岸", focusRole: "main", workKeys: [workKey(page)] }] });
  stage.resolveProposals([{ proposalId: proposal.id, action: "accept" }], dusk);
  stage.setViewport({ activeTab: "today" });
  const plan = new TimeEngine();
  const ids = Array.from({ length: count }, (_, i) =>
    plan.placeDayItem({ title: "原定" + (i + 1), date, slotId: "morning" }, dusk).item.id);
  const sent: StageUserAction[] = [];
  let now = dusk;
  const data = () => stage.buildSnapshot([catalog], [], now, undefined, undefined, plan.buildSnapshot(now));
  const view = mountSharedStageView(document.body, {
    source: "logseq", dispatch: async request => {
      sent.push(request);
      if (request.type === "time") {
        if (!plan.applyAction(request.action, now).mutatedRegistry) throw new Error("安排已变化，未保存");
      } else stage.applyUserAction(request, { catalog: [catalog], inbox: [], now });
      return data();
    }, onOpenTargetInLogseq: () => {},
  });
  view.update(data());
  t.after(() => { view.dispose(); Object.assign(globalThis, original); void win.close(); });
  const get = <E extends HTMLElement = HTMLButtonElement>(selector: string) => {
    const node = document.querySelector<E>(selector);
    assert.ok(node, selector);
    return node;
  };
  const click = async (selector: string) => {
    get(selector).click();
    await new Promise<void>(resolve => setTimeout(resolve, 10));
  };
  const type = (selector: string, value: string) => {
    const field = get<HTMLInputElement>(selector);
    field.value = value;
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
  };
  return { click, type, get, data, plan, stage, ids, sent, refresh(at = dusk) { now = at; view.update(data()); } };
}

const field = "[data-shutdown-form] textarea";
const confirm = "[data-shutdown-form] button[type=submit]";

test("dusk has one first step, displacement is previewed and the same first arrives in morning", async t => {
  const d = mount(t, 3);
  await d.click('[data-cadence="shutdown"]');
  await d.click("[data-morning-rest] summary");
  assert.match(d.get("[data-morning-rest]").textContent ?? "", /原定2.*原定3/su);
  await d.click("[data-change-first] summary");
  d.type(field, "先看潮汐");
  assert.match(d.get("[data-shutdown-form]").textContent ?? "", /原定1.*顺延到 12 月 18 日/su);
  assert.equal(d.sent.length, 0);
  await d.click(confirm);
  assert.deepEqual(d.data().time?.tomorrowSlots[0]?.items.map(i => i.title), ["先看潮汐", "原定2", "原定3"]);
  assert.equal(d.get("[data-first-step]").textContent, "先看潮汐");
  assert.equal(d.get<HTMLDetailsElement>("[data-change-first]").open, false);
  d.refresh(new Date(2026, 11, 17, 8).getTime());
  await d.click('[data-cadence="morning"]');
  assert.equal(d.get("[data-morning-choice] h2").textContent, "先看潮汐");
  assert.match(d.get("[data-morning-choice]").textContent ?? "", /没留位置/u);
  d.get("[data-choice-next]").focus();
  await d.click("[data-choice-next]");
  assert.equal(document.activeElement, d.get("[data-choice-next]"));
  assert.equal(d.get("[data-morning-choice] h2").textContent, "原定2");
});

test("a concurrent move while writing cannot silently replace a newly promoted first or lose input", async t => {
  const d = mount(t, 3);
  await d.click('[data-cadence="shutdown"]');
  await d.click("[data-change-first] summary");
  d.type(field, "待复核");
  d.plan.moveDayItem({ itemId: d.ids[0]!, date, slotId: "afternoon" }, dusk + 5);
  const state = d.plan.getRegistry();
  await d.click(confirm);
  assert.deepEqual(d.plan.getRegistry(), state);
  assert.equal(d.get<HTMLInputElement>(field).value, "待复核");
  assert.match(d.get("[data-tcs-toast]").textContent ?? "", /安排已变化/u);
});

test("keep, move to week and replace are three different actions, not three ways of adding to morning", async t => {
  const d = mount(t, 3);
  await d.click('[data-cadence="shutdown"]');
  await d.click("[data-shutdown-form] [data-close-paper]");
  assert.equal(d.sent.length, 0);
  await d.click('[data-cadence="shutdown"]');
  await d.click("[data-change-first] summary");
  d.type(field, "等到周五");
  await d.click("[data-shutdown-week]");
  assert.deepEqual(d.data().time?.tomorrowSlots[0]?.items.map(i => i.title), ["原定1", "原定2", "原定3"]);
  assert.deepEqual(d.data().time?.weekMoves.map(m => m.title), ["等到周五"]);
  assert.equal(d.get<HTMLInputElement>(field).value, "");
});

test("a linked week row shows its actual slot rather than a second button for tomorrow; names alone don't match", async t => {
  const d = mount(t);
  const target = d.plan.addWeekMove({ title: "核表" }, dusk);
  const other = d.plan.addWeekMove({ title: "核表" }, dusk);
  d.plan.placeDayItem({ title: target.title, date, slotId: "afternoon", weekMoveId: target.id }, dusk);
  d.refresh();
  await d.click('[data-day-mode="tomorrow"]');
  assert.match(d.get(`[data-scheduled-week="${target.id}"]`).textContent ?? "", /已排.*下午/u);
  assert.equal(document.querySelector(`[data-week-to-tomorrow^="${target.id}|"]`), null);
  assert.ok(d.get(`[data-week-to-tomorrow^="${other.id}|"]`));
  await d.click('[data-tcs-tab="week"]');
  assert.match(d.get(`[data-week-move-id="${target.id}"]`).textContent ?? "", /已排.*下午/u);
  assert.equal(document.querySelector(`[data-week-to-tomorrow^="${target.id}|"]`), null);
});

test("the quarter's saved anti-goal remains visible, even when its draft is deliberately empty", async t => {
  const d = mount(t);
  const area = d.data().areas[0]!;
  d.stage.applyUserAction({ type: "update-area-meta", areaId: area.id, quarterGoal: "重修栈桥", antiGoal: "不改灯号" },
    { catalog: [catalog], inbox: [], now: dusk });
  d.refresh();
  await d.click('[data-cadence="quarter"]');
  await d.click("[data-quarter-draft] summary");
  const target = '[data-quarter-form] [name="antiGoal"]';
  d.type(target, "");
  await d.click("[data-quarter-form] [data-close-paper]");
  await d.click('[data-cadence="quarter"]');
  assert.equal(d.get<HTMLInputElement>(target).value, "");
  assert.match(d.get("[data-quarter-current]").textContent ?? "", /不改灯号/u);
  assert.equal(d.get<HTMLDetailsElement>("[data-quarter-draft]").open, true);
  await d.click("[data-quarter-discard]");
  assert.equal(d.get<HTMLInputElement>(target).value, "不改灯号");
  assert.equal(d.data().areas[0]?.antiGoal, "不改灯号");
  assert.equal(d.sent.length, 0);
});

test("weekend can take back an unscheduled choice and does not duplicate an identically typed choice", async t => {
  const d = mount(t);
  await d.click('[data-cadence="weekend"]');
  await d.click("[data-week-pick]");
  d.type("[data-weekend-form] input", "栈桥");
  await d.click("[data-weekend-form] button");
  assert.equal(d.data().time?.nextWeekMoves?.length, 1);
  await d.click("[data-week-remove-next]");
  assert.equal(d.data().time?.nextWeekMoves?.length, 0);
});

test("a quarter change retains focus and refuses to park a renamed area behind a stale preview", async t => {
  const d = mount(t);
  const area = d.data().areas[0]!;
  await d.click('[data-cadence="quarter"]');
  const role = '[data-quarter-role="parked"]';
  d.get(role).focus();
  await d.click(role);
  assert.equal(document.activeElement, d.get(role));
  d.type('[data-quarter-form] [name="antiGoal"]', "不换灯号");
  assert.ok(d.stage.renameArea(area.id, "新名称", dusk + 10));
  await d.click("[data-quarter-form] button[type=submit]");
  assert.equal(d.data().areas[0]?.focusRole, "main");
  assert.equal(d.get<HTMLInputElement>('[name="antiGoal"]').value, "不换灯号");
  assert.match(d.get("[data-tcs-toast]").textContent ?? "", /领域范围或主线已变/u);
});
