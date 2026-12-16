import assert from "node:assert/strict";
import test from "node:test";
import { workKey, type CatalogSnapshot } from "@task-copilot/contracts";
import { parseStageRegistry, StageEngine } from "../src/engine.ts";
import { TimeEngine } from "../src/time-engine.ts";
import { readWeek, weekDays } from "../src/views/horizon-week.ts";
import { quarterArea, quarterView } from "../src/views/quarter-view.ts";
import { canTakeBack, weekendCandidates, weekendView } from "../src/views/weekend-view.ts";
import { resolveWork, workIndex } from "../src/work-target.ts";

const now = new Date(2026, 11, 16, 12).getTime();
const next = "2026-12-21";
const graphId = "isolated";
const ref = (id: number) => ({ kind: "logseq" as const, graphId, sourceKind: "page" as const, rootUuid: "p" + id });
const key = (id: number) => workKey(ref(id));

function fixture() {
  const catalog: CatalogSnapshot = {
    schemaVersion: 1, graphId, graphName: "合成图", refreshedAt: now,
    works: Array.from({ length: 23 }, (_, i) => ({
      title: ["南厅投屏", "南厅投屏", "夜班交接", "家书", "旧相机", "撤下的项目", "无人领的旧项目"][i] ?? "灯号" + i,
      workRef: ref(i), objectType: "Project", location: "", updatedAt: now - 1000,
      ...(i === 5 ? { lifecycleState: " DONE " } : i === 6 ? { lifecycleState: "已归档" } : {}),
    })),
  };
  const stage = new StageEngine(parseStageRegistry({
    schemaVersion: 1,
    areas: [
      { id: "m", name: "灯塔", focusRole: "main", workKeys: [key(0), key(5)] },
      { id: "s", name: "栈桥", focusRole: "side", workKeys: [key(1)] },
      { id: "w", name: "轮值", focusRole: "maintenance", workKeys: [key(2)] },
      { id: "l", name: "家", focusRole: "maintenance", domain: "life", workKeys: [key(3)] },
      { id: "p", name: "旧影", focusRole: "parked", domain: "life", workKeys: [key(4), "missing"],
        quarterGoal: "晒出底片 <一>", antiGoal: "不买新镜头", weeklyMinimum: "每月留一张照片", parkedReason: "冬天再开" },
    ].map(a => ({ createdAt: now, ...a })),
    advancements: [
      { id: "closed", title: "上楼测灯", state: "done", areaId: "w" },
      { id: "active", title: "交接灯号表", state: "active", areaId: "w" },
    ].map(a => ({ ...a, createdAt: now - 2000 })),
  }), now);
  const plan = new TimeEngine(undefined, now);
  const snap = () => stage.buildSnapshot([catalog], [], now, undefined, undefined, plan.buildSnapshot(now));
  return { snap, plan, stage, catalog };
}

test("all five roles can be compared and parked goals survive a compact snapshot and reactivation", () => {
  const { snap, stage, catalog } = fixture();
  const view: ReturnType<typeof snap> = JSON.parse(JSON.stringify(snap()));
  const original = stage.getRegistry();
  const html = quarterView(view, "p", { domain: "life", focusRole: "main" });
  const [overview, focus] = html.split("data-closure-focus");
  assert.equal(overview!.match(/data-closure-id=/gu)?.length, 5);
  for (const label of ["主线", "支线", "工作维护", "生活维护", "已搁置", "每月留一张照片"]) assert.ok(overview!.includes(label));
  assert.doesNotMatch(html, /<select|每周 每月|<一>/u);
  assert.match(overview!, /data-closure-id="p"\s+aria-pressed="true"/u);
  for (const text of ["当前生效", "生活 · 搁置", "冬天再开", "有更新", "旧相机", "晒出底片 &lt;一&gt;",
    "不买新镜头", "修改草稿 · 未生效", "「灯塔」将改为支线", "确认换主线"]) assert.ok(focus!.includes(text), text);
  assert.deepEqual(stage.getRegistry(), original);
  const parked = quarterArea(view, "p")!;
  assert.equal(parked.scopeSize, 2); // one real project and a link not in the current graph
  assert.equal(parked.projects.length, 0);
  const result = stage.applyUserAction({ type: "update-area-meta", areaId: "p", focusRole: "side", domain: "life",
    expectedArea: { name: parked.name, role: parked.focusRole, count: parked.scopeSize!, mainId: "m" },
    quarterGoal: parked.quarterGoal ?? null, antiGoal: parked.antiGoal ?? null, weeklyMinimum: parked.weeklyMinimum ?? null,
  }, { catalog: [catalog], inbox: [], now });
  assert.ok(result.mutatedRegistry);
  const active = snap().areas.find(a => a.id === "p")!;
  assert.equal(active.quarterGoal, "晒出底片 <一>");
  assert.equal(active.antiGoal, "不买新镜头");
  assert.equal(active.weeklyMinimum, "每月留一张照片");
  assert.equal(active.scopeSize, 2);
});

test("completed plans, stale stops and closed sources stay in the review, never in the candidate pool", () => {
  const { snap, plan } = fixture();
  const move = plan.addWeekMove({ title: "沉淀南厅应急小抄", areaId: "m", workRef: ref(0) }, now);
  plan.startFocus({ weekMoveId: move.id, title: move.title }, now - 120000);
  plan.finishFocus({ stopNote: "等再次确认", lastBlockUuid: "real-stop" }, now - 60000);
  plan.toggleWeekMoveState(move.id, "done", now);
  plan.addWeekMove({ title: "旧标题", areaId: "m", projectWorkKey: key(5) }, now);
  plan.addWeekMove({ title: "另一处旧标题", workRef: ref(6) }, now);
  plan.addWeekMove({ title: "改名的原待办", sourceAdvancementId: "closed", areaId: "w" }, now);
  plan.addWeekMove({ title: "暂时搁置", areaId: "p", workRef: ref(4) }, now);
  plan.addWeekMove({ title: "只留了旧地址", workRef: ref(4) }, now);
  const data = snap();
  assert.equal(data.unassignedWorks.find(w => w.workKey === key(6))?.lifecycleState, "已归档");
  const choices = weekendCandidates(data);
  const picked = choices.map(c => c.id);
  assert.ok(!picked.includes(move.id));
  assert.ok(!picked.includes(key(0)));
  assert.ok(picked.includes(key(1)), "another project with the exact same name remains independent");
  assert.ok(choices.some(c => c.id === "active" && c.sourceAdvancementId === "active"));
  const html = weekendView(data, "review:" + move.id);
  assert.match(html, /已完成 1 · 未完 5/u);
  assert.match(html, /data-week-review/u);
  assert.match(html, /等再次确认/u);
  assert.doesNotMatch(html, /data-week-pick=/u);
  const pool = html.split("data-week-pool")[1]!.split("data-week-review-list")[0]!;
  assert.doesNotMatch(pool, /应急小抄|旧标题|撤下的项目|无人领的旧项目|改名的原待办|上楼测灯|暂时搁置|只留了旧地址|旧相机/u);
  assert.equal(pool.match(/data-closure-id=/gu)?.length, choices.length);
  assert.match(pool, /灯号22/u); // all candidates, not just the first few
  assert.doesNotMatch(pool, /<details|<select/u);
  const tail = weekendView(data, key(22));
  assert.equal(tail.match(/data-week-pick="([^"]+)"/u)?.[1]?.replaceAll("&quot;", '"'), key(22));
  assert.doesNotMatch(weekendView(data, move.id), /data-week-pick=/u, "a formerly open selection stays on its own review");
});

test("Mon–Sun inventory fills the gaps without duplicating slots, counting old moves or reopening contradictory links", () => {
  const { snap, plan } = fixture();
  const place = (title: string, date: string, weekMoveId?: string) =>
    plan.placeDayItem({ title, date, slotId: "morning", weekMoveId: weekMoveId ?? null }, now).item;
  const monday = place("实地量尺", "2026-12-14");
  plan.toggleDayItemDone(monday.id, now);
  place("补收据", "2026-12-15");
  place("打包", "2026-12-16");
  place("交付", "2026-12-17");
  const open = plan.addWeekMove({ title: "收图" }, now);
  place(open.title, "2026-12-18", open.id);
  const done = plan.addWeekMove({ title: "旧灯" }, now);
  plan.toggleWeekMoveState(done.id, "done", now);
  place(done.title, "2026-12-19", done.id);
  const pending = plan.addWeekMove({ title: "报修" }, now);
  plan.toggleDayItemDone(place(pending.title, "2026-12-20", pending.id).id, now);
  place("上周遗留", "2026-12-13");
  place("下周另排", next);
  for (const weekKey of ["2026-12-07", next]) plan.addWeekMove({ title: "无关旧事", weekKey }, now);
  const dropped = plan.addWeekMove({ title: "已撤" }, now);
  plan.toggleWeekMoveState(dropped.id, "dropped", now);
  const view = snap();
  const { facts, candidates } = readWeek(view);
  assert.equal(view.time!.otherWeekDays?.length, 4);
  view.time!.otherWeekDays!.push({ ...monday }); // A mixed-version transport may repeat a cached row.
  assert.equal(weekDays(view.time!).length, 7);
  assert.equal(facts.length, 9); // one matched move + two split pairs + four independent days
  assert.equal(facts.filter(f => f.plan.state === "done").length, 3);
  assert.equal(candidates.filter(c => c.title === "收图").length, 1);
  assert.ok(facts.every(f => !["无关旧事", "上周遗留", "下周另排", "已撤"].includes(f.plan.title)));
  assert.ok(candidates.every(c => !["报修", "旧灯", "无关旧事", "上周遗留", "下周另排", "已撤", "实地量尺"].includes(c.title)));
  assert.match(weekendView(view), /对应的周计划已完成/u);
  assert.match(weekendView(view), /已排的日程已完成/u);
});

test("a next-week item is removable only if no real placement depends on its id, including after rescheduling", () => {
  const { snap, plan } = fixture();
  const assigned = plan.addWeekMove({ title: "上山取样", weekKey: next }, now);
  const free = plan.addWeekMove({ title: "上山取样", weekKey: next }, now);
  const place = () => plan.placeDayItem({ title: "换过名称", date: "2026-12-25", slotId: "morning", weekMoveId: assigned.id }, now).item;
  const first = place();
  const duplicate = place();
  const time = snap().time!;
  assert.deepEqual(time.nextWeekPlacements, [{ date: "2026-12-25", slotId: "morning", weekMoveId: assigned.id }]);
  assert.equal(canTakeBack(time, assigned), false);
  assert.equal(canTakeBack(time, free), true);
  const html = weekendView(snap());
  assert.equal(html.match(/12月25日上午/gu)?.length, 1);
  assert.ok(html.includes('data-week-remove-next="' + free.id + '"'));
  assert.ok(!html.includes('data-week-remove-next="' + assigned.id + '"'));
  plan.removeDayItem(duplicate.id, now);
  plan.moveDayItem({ itemId: first.id, date: "2027-01-04", slotId: "afternoon" }, now);
  assert.match(weekendView(snap()), /已排 2027年1月4日下午/u);
  plan.triageCarryover({ itemId: first.id, decision: "drop" }, now);
  assert.equal(canTakeBack(snap().time!, assigned), true);
});

test("unknown projections are not zeroes, free time, unedited goals or permission to remove a linked move", () => {
  const { plan, snap } = fixture();
  const move = plan.addWeekMove({ title: "校对照片", weekKey: next }, now);
  const old = snap();
  const parked = old.dormantAreas.find(a => a.id === "p")!;
  delete parked.hasQuarterDetails;
  delete parked.quarterGoal;
  delete parked.antiGoal;
  delete parked.weeklyMinimum;
  delete old.time!.otherWeekDays;
  delete old.time!.nextWeekPlacements;
  assert.match(quarterView(old, "p"), /底线未读取/u);
  assert.doesNotMatch(quarterView(old, "p"), /data-quarter-form|每周 底线未读取/u);
  assert.equal(canTakeBack(old.time!, move), false);
  const html = weekendView(old);
  assert.match(html, /只读到部分安排/u);
  assert.match(html, /排期未读全/u);
  assert.doesNotMatch(html, /已完成 0|未完 0|data-week-remove-next|可用|无固定日程/u);
  delete old.time!.nextWeekMoves;
  assert.doesNotMatch(weekendView(old), /data-week-pick|data-weekend-form|下周还没选/u);
  old.connection = { status: "offline" };
  assert.doesNotMatch(weekendView(old), /下周已选|放入下周/u);
  assert.doesNotMatch(quarterView(old), /data-quarter-form|0 个领域/u);
});

test("a two-day calendar read shows exactly two measured bars, not three fabricated free days", () => {
  const { plan, snap } = fixture();
  const time = plan.buildSnapshot(now, [], { status: "ok", checkedAt: now, throughDate: "2026-12-22", eventCount: 0,
    footprintCalendarEnabled: false, footprintCalendarName: "隔离" });
  const html = weekendView({ ...snap(), time });
  assert.equal(html.match(/<b style="width:/gu)?.length, 2);
  assert.equal(html.match(/<span>未读取<\/span>/gu)?.length, 3);
  assert.doesNotMatch(html, /建议不超过|可用/u);
});

test("bulk work resolution has exactly the same graph and identity checks as single-address resolution", () => {
  const data = fixture().snap();
  const index = workIndex(data);
  for (const hint of [
    { title: "南厅投屏", projectWorkKey: key(1) },
    { title: "灯号22", projectWorkKey: key(22) },
    { title: "南厅投屏", projectWorkKey: key(1), workRef: ref(0) },
    { title: "南厅投屏", workRef: { ...ref(1), graphId: "other" } },
    { title: "南厅投屏" },
  ]) assert.deepEqual(resolveWork(data, hint, index), resolveWork(data, hint));
  assert.equal(resolveWork(data, { title: "南厅投屏", workRef: { ...ref(1), graphId: "other" } }, index), undefined);
});

test("a long completed section never buries the five-day strip or the active choice; withdrawal restores just its source", () => {
  const { plan, snap } = fixture();
  for (let i = 1; i <= 22; i++) plan.toggleWeekMoveState(plan.addWeekMove({ title: "巡检标记" + i }, now).id, "done", now);
  const draft = plan.addWeekMove({ title: "核对旧线", sourceAdvancementId: "active", areaId: "w" }, now);
  const time = plan.buildSnapshot(now, [], { status: "ok", checkedAt: now, throughDate: "2026-12-25", eventCount: 0,
    footprintCalendarEnabled: false, footprintCalendarName: "隔离" });
  const html = weekendView({ ...snap(), time });
  assert.match(html, /已完成 22 · 未完 1.*data-week-mist.*data-week-pool.*核对旧线.*data-week-review-list.*巡检标记22/su);
  assert.equal(html.match(/巡检标记[0-9]+</gu)?.length, 22);
  const linked = () => weekendCandidates(snap()).filter(choice => choice.sourceAdvancementId === "active").map(choice => choice.id);
  assert.deepEqual(linked(), [draft.id]);
  const picked = plan.addWeekMove({ title: "后来改了名字", weekKey: next, sourceAdvancementId: "active", areaId: "w" }, now);
  assert.deepEqual(linked(), []);
  assert.match(weekendView(snap(), draft.id), /data-week-review>.*下周已有安排/su);
  const outcome = plan.applyAction({ type: "remove-week-move", moveId: picked.id,
    expectedUnscheduled: { weekKey: next, updatedAt: picked.updatedAt, title: picked.title } }, now);
  assert.equal(outcome.mutatedRegistry, true);
  assert.deepEqual(linked(), [draft.id]);
  assert.equal(snap().time?.weekMoves.filter(move => move.state === "done").length, 22);
});
