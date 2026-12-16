import assert from "node:assert/strict";
import test from "node:test";
import { workKey, type CatalogSnapshot } from "@task-copilot/contracts";
import { StageEngine } from "../src/engine.ts";
import { TimeEngine } from "../src/time-engine.ts";
import { buildMorningChoices } from "../src/attention-facts.ts";
import { morningView } from "../src/views/morning-view.ts";
import { shutdownView } from "../src/views/shutdown-view.ts";
import { weekendCandidates, weekendView } from "../src/views/weekend-view.ts";
import { renderDayPlan } from "../src/views/day-plan.ts";
import { renderWeekPlan } from "../src/views/week-plan.ts";
import { quarterView } from "../src/views/quarter-view.ts";
import type { StageInboxRawItem } from "../src/types.ts";

const now = new Date(2026, 11, 16, 8).getTime();
const TODAY = "2026-12-16";
const tomorrow = "2026-12-17";
const make = (items: StageInboxRawItem[]) => new StageEngine().buildSnapshot([], items, now, undefined, undefined, new TimeEngine().buildSnapshot(now));
const inbox = (text: string, id: string, journalDate = TODAY) => ({
  id, text, status: "new", createdAt: now, updatedAt: now, journalDate, pocketHint: "commit" as const,
});
const config = { alternatives: true, opensOriginal: true, journal: true, timerOpensSource: true };

test("a capture never opens an unrelated list; a voice promise already pinned is not printed again", () => {
  const item = { ...inbox("随口记：老船厂的钟慢了", "exact"), sourceType: "ios-shortcut", pocketHint: "sweep" as const };
  const snap = make([...Array.from({ length: 32 }, (_, i) => ({ ...inbox("修表" + i, String(i)), pocketHint: "spark" as const })), item]);
  for (const html of [shutdownView(snap), morningView(snap, undefined, config)]) {
    assert.match(html, /<button[^>]+data-closure-id="capture:exact"/u);
    assert.doesNotMatch(html.split("data-closure-focus")[0]!, /<details/u);
    assert.doesNotMatch(html, /data-open-sweep|修表0/u);
    assert.equal(html.match(/老船厂的钟慢了/gu)?.length, 1);
  }
  for (const html of [shutdownView(snap, "capture:exact"), morningView(snap, undefined, config, "capture:exact")]) {
    assert.match(html, /data-inspect-day="capture:exact"[^]*老船厂的钟慢了/u);
    assert.doesNotMatch(html, /data-open-sweep|修表0/u);
  }
  const overlap = make([{ ...inbox("答应老邓明天 9:00 前交图", "voice"), sourceType: "ios-shortcut" }]);
  assert.equal(shutdownView(overlap).match(/答应老邓明天 9:00 前交图/gu)?.length, 1);
});

test("tomorrow's fixed interval, first and remaining commitments all precede the change; no invitation to stack", () => {
  const plan = new TimeEngine();
  for (const title of ["校表", "回电", "旧港水位"]) plan.placeDayItem({ title, slotId: "morning", date: tomorrow }, now);
  const event = { date: tomorrow, slotId: "morning" as const, title: "港务会议", id: "M1", calendarName: "工作", startTime: "08:15",
    endTime: "11:30", durationMinutes: 195, startAt: tomorrow + "T08:15", endAt: tomorrow + "T11:30" };
  const time = plan.buildSnapshot(now, [event, { ...event, id: "copy", title: "护盾", isShield: true }],
    { status: "ok", eventCount: 1, checkedAt: now, throughDate: tomorrow, footprintCalendarEnabled: false, footprintCalendarName: "工作" });
  const snap = { ...make([]), time };
  const html = shutdownView(snap);
  const index = html.indexOf("<textarea");
  for (const clue of ["08:15–11:30", "港务会议", "校表", "回电", "旧港水位"]) {
    assert.ok(html.indexOf(clue) >= 0 && html.indexOf(clue) < index, clue);
  }
  assert.match(html, /<details[^>]+data-morning-rest open/u);
  assert.match(html, /type="button"[^>]+data-close-paper>收工完毕/u);
  assert.match(html, /data-change-first><summary>调整第一件/u);
  assert.match(html, /改先做这件/u);
  assert.match(html, /留在本周/u);
  assert.match(html, /12 月 18 日（周五）上午/u);
  assert.doesNotMatch(html, /护盾|一起留到|另留一步|可用/u);
});

function projects() {
  const works = ["一号灯", "二号灯", "松木桌"].map((title, index) => ({
    title, location: "", objectType: "Project", updatedAt: now - (index + 1) * 86400000,
    workRef: { kind: "logseq" as const, sourceKind: "page" as const, graphId: "test", rootUuid: String(index) },
  }));
  const catalog: CatalogSnapshot = { schemaVersion: 1, graphId: "test", graphName: "小图", refreshedAt: now, works };
  const engine = new StageEngine();
  const proposal = engine.proposeAreas({ catalog: [catalog], agent: "test",
    areas: [{ name: "航道", focusRole: "side", workKeys: works.slice(0, 2).map(p => workKey(p.workRef)) },
      { name: "家", focusRole: "side", workKeys: [workKey(works[2]!.workRef)] }] });
  engine.resolveProposals([{ proposalId: proposal.id, action: "accept" }], now);
  const snap = engine.buildSnapshot([catalog], [], now, undefined, undefined, new TimeEngine().buildSnapshot(now));
  return { snap, works };
}

test("no fake main line; week contrasts two areas, morning shows real update dates and one name per pane", () => {
  const { snap } = projects();
  const choices = buildMorningChoices(snap);
  assert.equal(choices[0]?.title, "一号灯");
  assert.match(choices[0]?.note ?? "", /12月15日.*更新|更新.*12月15日/u);
  const html = morningView(snap, choices[0], config);
  const panes = html.split("data-closure-focus");
  assert.equal(panes.length, 2);
  for (const pane of panes) assert.equal(pane.match(/一号灯/gu)?.length, 1);
  assert.match(html, /打开项目页/u);
  assert.doesNotMatch(html, /主线|今天，先做一件事|从这里接着做/u);
  assert.equal(new Set(weekendCandidates(snap).map(c => c.areaId)).size, 2);
  assert.doesNotMatch(weekendView(snap), /日程未连接.*可用|无固定日程/u);
});

test("the three address levels never borrow from an equal title or another project; a real stop beats timestamps", () => {
  const { snap, works } = projects();
  const plan = new TimeEngine();
  plan.placeDayItem({ date: TODAY, slotId: "morning", title: "一号灯" }, now);
  const { item } = plan.placeDayItem({ date: TODAY, slotId: "morning", title: "一号灯", workRef: works[0]!.workRef }, now);
  plan.startFocus({ dayItemId: item.id }, now - 86400000);
  plan.finishFocus({ stopNote: "等船长回电", lastBlockUuid: "A" }, now - 86000000);
  snap.time = plan.buildSnapshot(now);
  const [bare, real, other] = buildMorningChoices(snap);
  const html = morningView(snap, bare, config);
  assert.match(html, /没留位置/u);
  assert.doesNotMatch(html, /data-continue-work|等船长/u);
  assert.match(morningView(snap, real, config), /回原段/u);
  assert.match(real?.note ?? "", /等船长回电/u);
  assert.doesNotMatch(other?.note ?? "", /等船长/u);
});

test("same-project, same-title rows never borrow another stop or anchor, including linked days", () => {
  for (const linked of [false, true]) {
    const { snap, works } = projects();
    const plan = new TimeEngine();
    const ref = works[0]!.workRef;
    const weekMoveId = linked ? plan.addWeekMove({ title: "一号灯", workRef: ref }, now).id : undefined;
    const a = plan.placeDayItem({ date: TODAY, slotId: "morning", title: "一号灯", workRef: ref, ...(weekMoveId ? { weekMoveId } : {}) }, now).item;
    const b = plan.placeDayItem({ date: TODAY, slotId: "morning", title: "一号灯", workRef: ref, ...(weekMoveId ? { weekMoveId } : {}) }, now).item;
    plan.startFocus({ dayItemId: b.id }, now - 86400000);
    plan.finishFocus({ stopNote: "实查旧线", lastBlockUuid: "right" }, now - 86000000);
    plan.startFocus({ dayItemId: a.id }, now - 72000000);
    plan.finishFocus({ stopNote: "确认海图", lastBlockUuid: "wrong" }, now - 71000000);
    const state = plan.getRegistry();
    const row = state.dayItems.find(i => i.id === b.id)!;
    delete row.lastBlockUuid;
    for (const ownsNote of [false, true]) {
      if (ownsNote) row.lastStopNote = "换另一处试灯";
      else delete row.lastStopNote;
      snap.time = new TimeEngine(state).buildSnapshot(now);
      const choices = buildMorningChoices(snap);
      const own = choices.find(c => c.dayItemId === a.id);
      const other = choices.find(c => c.dayItemId === b.id);
      assert.equal(own?.target?.lastBlockUuid, "wrong");
      assert.equal(other?.target?.lastBlockUuid, ownsNote ? undefined : "right");
      assert.equal(other?.note, ownsNote ? "换另一处试灯" : "实查旧线");
      assert.match(morningView(snap, other, config), ownsNote ? /打开项目页/u : /回原段/u);
    }
    delete state.focusHistory[0]!.lastBlockUuid;
    delete state.focusHistory[0]!.stopNote;
    delete row.lastStopNote;
    snap.time = new TimeEngine(state).buildSnapshot(now);
    const noEvidence = buildMorningChoices(snap).find(c => c.dayItemId === b.id);
    assert.equal(noEvidence?.target?.lastBlockUuid, undefined);
    assert.doesNotMatch(noEvidence?.note ?? "", /确认海图/u);
  }
});

test("quarter distinguishes saved values from a draft, names affected projects and uses actual evidence", () => {
  const { snap } = projects();
  const area = snap.areas.find(a => a.name === "航道")!;
  area.antiGoal = "不接夜班";
  const html = quarterView(snap, area.id, { focusRole: "parked", domain: area.domain });
  assert.match(html, /当前生效/u);
  assert.match(html, /修改草稿/u);
  assert.match(html, /不接夜班/u);
  assert.match(html, /2 个项目/u);
  assert.match(html, /一号灯/u);
  assert.match(html, /更新/u);
});

test("a packed week shows the meeting that constrains it and does not count overlapping clocks twice", () => {
  const date = "2026-12-21";
  const event = (id: string, title: string, startTime: string, endTime: string, durationMinutes: number) => ({
    id, date, slotId: "morning" as const, calendarName: "合成", title, startTime, endTime, durationMinutes,
    startAt: date + "T" + startTime, endAt: date + "T" + endTime,
  });
  const source = [
    event("B", "潮位交接", "10:00", "12:00", 120),
    event("A", "年度联调", "09:00", "11:30", 150),
    { ...event("C", "留白", "08:00", "09:00", 60), isShield: true },
  ];
  const diagnostics = { status: "ok" as const, eventCount: 3, checkedAt: now, throughDate: "2026-12-27",
    footprintCalendarEnabled: false, footprintCalendarName: "合成" };
  const plan = new TimeEngine();
  const time = plan.buildSnapshot(now, source, diagnostics);
  assert.equal(time.nextWeekCapacity?.dailyOverview[0]?.busyMinutes, 180);
  assert.equal(time.nextWeekCapacity?.totalHardEventMinutes, 180);
  const html = weekendView({ ...make([]), time });
  assert.match(html, /年度联调/u);
  assert.match(html, /3 小时/u);
  assert.doesNotMatch(html, /留白|可用/u);
  const same = plan.buildSnapshot(new Date(2026, 11, 21, 8).getTime(), source, diagnostics);
  assert.equal(same.todaySlots[0]?.busyMinutes, 180);
  assert.equal(same.todaySlots[0]?.hardEvents.length, 3);
});

test("two tasks in one project remain two real choices, but a linked week move is not a third copy", () => {
  const { snap, works } = projects();
  const plan = new TimeEngine();
  const ref = works[0]!.workRef;
  const week = plan.addWeekMove({ title: "对照旧线", workRef: ref }, now);
  const am = plan.placeDayItem({ date: TODAY, title: week.title, slotId: "morning", workRef: ref, weekMoveId: week.id }, now);
  const pm = plan.placeDayItem({ date: TODAY, title: "交付附图", slotId: "afternoon", workRef: ref }, now);
  snap.time = plan.buildSnapshot(now);
  const rows = buildMorningChoices(snap).filter(c => c.target?.workKey === workKey(ref));
  assert.deepEqual(rows.map(c => c.title), ["对照旧线", "交付附图"]);
  assert.deepEqual(rows.map(c => c.dayItemId), [am.item.id, pm.item.id]);
  assert.equal(rows[0]?.weekMoveId, week.id);
});

test("controlled capture prefixes are readable while literal markup in the user's sentence stays intact", () => {
  const text = "**[承诺]** 给厂方回电话，核对 **例外** & <附图>";
  const snap = make([inbox(text, "raw")]);
  for (const html of [morningView(snap, undefined, config), shutdownView(snap)]) {
    assert.ok(html.includes("[承诺] 给厂方回电话"));
    assert.ok(!html.includes("**[承诺]**"));
    assert.ok(html.includes("**例外** &amp; &lt;附图&gt;"));
  }
  assert.equal(snap.inbox[0]?.text, text);
});

test("dusk keeps later promises in a visible separate group, with one copy and its source, not in tomorrow's constraints", () => {
  const future = inbox("明年 1 月 3 日答应叶班长交复核图", "later");
  for (const others of [[], [
    inbox("答应厂方今天确认", "today"),
    inbox("答应阿舟明天回电，确认潮时", "near"),
    inbox("答应阿青回电", "unknown"),
    inbox("答应老邓明天送回图纸", "review", "2026-12-10"),
  ]]) {
    const snap = make([future, ...others]);
    const html = shutdownView(snap);
    const later = html.indexOf("之后的约定");
    const decision = html.indexOf("data-shutdown-form");
    assert.ok(later > 0 && decision > later, "a separate overview group outside tomorrow's decision");
    assert.doesNotMatch(html.slice(0, later), /1 月 3 日|叶班长/u);
    assert.doesNotMatch(html.slice(decision), /1 月 3 日|叶班长|之后的约定/u);
    assert.doesNotMatch(html.slice(0, decision), /<details/u);
    assert.match(html.slice(later), /之后的约定.*<span>1<.*data-closure-id="promise:later".*叶班长.*2027年1月3日/su);
    assert.equal(html.match(/叶班长/gu)?.length, 1);
    const selected = shutdownView(snap, "promise:later");
    assert.match(selected, /data-inspect-day="promise:later".*2027 年 1 月 3 日（周日）.*12月16日记.*叶班长/su);
    for (const item of others) assert.ok(html.slice(0, later).includes(item.text), item.id);
  }
  assert.doesNotMatch(shutdownView(make([])), /之后的约定/u);
});

test("every crossing-year planning action says which year it changes", () => {
  const dec31 = new Date(2026, 11, 31, 18).getTime();
  const plan = new TimeEngine();
  plan.addWeekMove({ title: "照看港口" }, dec31);
  const snap = new StageEngine().buildSnapshot([], [{
    ...inbox("发件前擦去旧地址", "sweep", "2026-12-31"),
    createdAt: dec31, updatedAt: dec31, pocketHint: "sweep",
  }], dec31, undefined, undefined, plan.buildSnapshot(dec31));
  const panel = { innerHTML: "", dataset: {} } as unknown as HTMLElement;
  renderWeekPlan(panel, snap, "");
  assert.match(panel.innerHTML, /data-week-to-tomorrow="[^"]+">2027 年 1 月 1 日（周五）上午/u);
  const options = { dayViewMode: "today" as const, finishingFocusInline: false,
    pendingFriction: { title: "看灯", slotId: "morning" as const, date: "2026-12-31", message: "" },
    recentlyPlacedIds: new Set<string>(), canOpenOriginal: true, sweepReadyNow: true };
  renderDayPlan(panel, snap, "", options);
  assert.match(panel.innerHTML, /顺延到 2027 年 1 月 1 日（周五）上午/u);
  assert.match(panel.innerHTML, /data-sweep-tomorrow="sweep">留到 2027 年 1 月 1 日（周五）/u);
  renderDayPlan(panel, snap, "", { ...options, dayViewMode: "tomorrow", pendingFriction: null });
  assert.match(panel.innerHTML, /class="tcs-paper-date">2027 年 1 月 1 日（周五）/u);
});
