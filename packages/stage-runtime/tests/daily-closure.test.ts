import assert from "node:assert/strict";
import test from "node:test";
import type { CatalogSnapshot } from "@task-copilot/contracts";
import { StageEngine } from "../src/engine.ts";
import { TimeEngine } from "../src/time-engine.ts";
import { reflectToday } from "../src/reflection.ts";
import type { StageInboxFlowLedgerEntry, StageInboxRawItem } from "../src/types.ts";
import { morningSelection, morningView } from "../src/views/morning-view.ts";
import { shutdownView } from "../src/views/shutdown-view.ts";

const now = new Date(2026, 11, 16, 13).getTime();
const today = "2026-12-16";
const tomorrow = "2026-12-17";
const options = { alternatives: false, opensOriginal: true, journal: true, timerOpensSource: true };
const source = { status: "ok" as const, eventCount: 3, checkedAt: now, throughDate: tomorrow,
  footprintCalendarEnabled: false, footprintCalendarName: "日程" };
const ref = { kind: "logseq" as const, sourceKind: "page" as const, graphId: "g", rootUuid: "A" };
const plan = (date: string, slotId: "morning" | "afternoon" | "evening", title: string) => ({ date, slotId, title });
const event = (id: string, date: string, start: string, end: string) => ({
  ...plan(date, start < "12" ? "morning" : "afternoon", id), id, calendarName: "北港", durationMinutes: 60,
  startTime: start, endTime: end, startAt: date + "T" + start, endAt: date + "T" + end,
});
const capture = (id: string, text: string, voice = false): StageInboxRawItem => ({
  id, text, status: "new", sourceType: voice ? "ios-shortcut" : "manual", createdAt: now, updatedAt: now,
});
function left(html: string) {
  const panes = html.split("data-closure-focus");
  assert.equal(panes.length, 2);
  return panes[0]!;
}

test("all three periods, ended meetings, remaining work and earlier days are distinct, selectable and not folded", () => {
  const time = new TimeEngine();
  const { item: morning } = time.placeDayItem(plan(today, "morning", "清点灯具"), now);
  const { item: noon } = time.placeDayItem(plan(today, "afternoon", "校验船图"), now);
  time.placeDayItem(plan(today, "evening", "约见船长"), now);
  const { item: yesterday } = time.placeDayItem(plan("2026-12-15", "evening", "取钥匙"), now);
  time.placeDayItem(plan("2026-12-09", "morning", "换灯芯"), now);
  time.toggleDayItemDone(morning.id, now);
  const snap = new StageEngine().buildSnapshot([], [], now, undefined, undefined, time.buildSnapshot(now, [
    event("吃午饭", today, "12:00", "13:00"), event("早班交接", today, "08:00", "09:00"),
    event("联调", today, "16:00", "17:00"), { ...event("私人留白", today, "17:00", "18:00"), isShield: true },
  ], source));
  const overview = left(morningView(snap, undefined, options));
  assert.match(overview, /3 件安排 · 已完成 1 · 待办 2.*日程 3.*昨日遗留 1.*更早 1/su);
  assert.match(overview, /上午.*早班交接.*清点灯具.*已完成.*下午.*吃午饭.*联调.*校验船图.*晚.*约见船长/su);
  assert.match(overview, /昨日遗留.*取钥匙.*更早的安排.*换灯芯/su);
  assert.doesNotMatch(overview, /私人留白|<details|<select|换一件|其余承诺/u);
  assert.equal(morningSelection(snap)?.id, noon.id);
  const meeting = "event:早班交接:" + today + "T08:00";
  const inspection = morningView(snap, undefined, options, meeting).split("data-closure-focus")[1]!;
  assert.match(inspection, /北港.*08:00–09:00.*早班交接/su);
  assert.doesNotMatch(inspection, /data-continue-work|data-start-attention/u);
  for (const id of [meeting, "missing", "done:" + morning.id, "carry:" + yesterday.id]) {
    assert.equal(morningSelection(snap, id), undefined);
  }
  const carry = morningView(snap, undefined, options, "carry:" + yesterday.id);
  assert.ok(carry.includes('data-carryover="' + yesterday.id + '|to-today"'));
  assert.match(carry, /放入 12 月 16 日（周三）晚/u);
});

test("a row follows its own stop and continuation even with identical titles and projects", () => {
  const time = new TimeEngine();
  const rows = ["东门", "西门"].map((gate, i) => {
    const { item } = time.placeDayItem({ ...plan(today, "morning", "重校"), workRef: ref }, now);
    time.startFocus({ dayItemId: item.id }, now - (4 - i * 2) * 60000);
    time.finishFocus({ stopNote: gate, lastBlockUuid: "block" + i }, now - (3 - i * 2) * 60000);
    return item.id;
  });
  const snap = new StageEngine().buildSnapshot([], [], now, undefined, undefined, time.buildSnapshot(now));
  for (const [i, id] of rows.entries()) {
    const html = morningView(snap, undefined, options, id);
    assert.equal(left(html).match(/aria-pressed="true" tabindex="0"/gu)?.length, 1);
    assert.ok(html.includes('data-morning-choice="' + id + '"'));
    assert.ok(html.includes('data-choice-next="' + rows[1 - i] + '"'));
    assert.ok(html.includes(i ? "西门" : "东门"));
    assert.ok(!html.includes(i ? "东门" : "西门"));
    assert.match(html, /回原段.*继续并计时.*只写日记/su);
    assert.equal(morningSelection(snap, id)?.target?.lastBlockUuid, "block" + i);
  }
});

test("a completed or archived project with a remembered stop is not reissued as the first action", () => {
  const time = new TimeEngine();
  const { item } = time.placeDayItem({ ...plan(today, "morning", "提交验收单"), workRef: ref }, now);
  time.startFocus({ dayItemId: item.id }, now - 100000);
  time.finishFocus({ markDayItemDone: true, stopNote: "留底" }, now - 1000);
  const archived = { ...ref, rootUuid: "B" };
  time.startFocus({ workRef: archived, title: "旧工程" }, now - 800);
  time.finishFocus({ stopNote: "不再处理" }, now);
  const catalog: CatalogSnapshot = { graphId: "g", graphName: "港", schemaVersion: 1, refreshedAt: now, works: [{
    title: "旧工程", objectType: "Project", workRef: archived, updatedAt: now, lifecycleState: " 已归档 ", location: "",
  }] };
  const snap = new StageEngine().buildSnapshot([catalog], [], now, undefined, undefined, time.buildSnapshot(now));
  assert.equal(morningSelection(snap), undefined);
  assert.doesNotMatch(morningView(snap, undefined, options), /data-start-attention|旧工程|data-morning-choice/u);
  const completed = morningView(snap, undefined, options, "done:" + item.id);
  assert.match(completed, /已完成.*提交验收单.*留底/su);
});

test("a full inventory retains every external promise, separates reminders and counts a voice promise only once per list", () => {
  const items = Array.from({ length: 15 }, (_, i) => capture("c" + i, "答应厂方交回第" + i + "张图"));
  items.push(capture("late", "答应周工下周一交接", true), capture("deal", "跟叶班长说过下周值班"),
    capture("side", "明天去河边看灯"), capture("word", "随口记：别忘拿伞", true));
  const snap = new StageEngine().buildSnapshot([], items, now, undefined, undefined, new TimeEngine().buildSnapshot(now));
  for (const overview of [left(morningView(snap, undefined, options)), left(shutdownView(snap))]) {
    assert.match(overview, /承诺 17/u);
    assert.equal(overview.match(/data-closure-id="promise:/gu)?.length, 17);
    for (const item of items) assert.ok(overview.includes(item.text.replace("随口记：", "")), item.id);
    assert.equal(overview.match(/答应周工下周一交接/gu)?.length, 1);
    assert.doesNotMatch(overview, /<details|其余承诺|换一件/u);
    assert.doesNotMatch(overview, /data-closure-id="promise:side"/u);
  }
  assert.match(left(shutdownView(snap)), /随口记 2/u);
  assert.doesNotMatch(left(shutdownView(snap)), /data-closure-id="capture:late"/u);
});

test("dusk separates active work, timed sessions and swept items, not edited timestamps or undone entries", () => {
  const time = new TimeEngine();
  const { item } = time.placeDayItem(plan(today, "morning", "等潮位表"), now);
  const { item: done } = time.placeDayItem(plan(today, "afternoon", "送图"), now);
  time.toggleDayItemDone(done.id, now);
  const focus = Array.from({ length: 12 }, (_, i) => {
    time.startFocus({ dayItemId: item.id }, now - (24 - i * 2) * 60000);
    return time.finishFocus({ stopNote: "读到水位" + i }, now - (23 - i * 2) * 60000)!;
  });
  const swept: StageInboxFlowLedgerEntry = {
    id: "fact", text: "送回钥匙", at: now, sourceType: "manual", sourceLabel: "手写",
    inboxId: "abc", fromPocket: "sweep", destination: "sweep-done", destinationLabel: "已划掉",
  };
  const snap = new StageEngine().buildSnapshot([], [], now, undefined, undefined, time.buildSnapshot(now), {
    flowLedger: [swept, { ...swept, id: "back", text: "已撤回", undone: true },
      { ...swept, id: "old", text: "上个月的纸", at: now - 30 * 86400000 }],
    reflection: reflectToday({ date: today, focus }),
  });
  const html = shutdownView(snap, "day:" + item.id);
  const overview = left(html);
  assert.match(overview, /已完成 2 · 未完 1.*专注 12 次/su);
  assert.match(overview, /送图.*送回钥匙.*明天归入先前安排.*等潮位表.*已投入 12 分钟/su);
  assert.equal(overview.match(/data-closure-id="focus:/gu)?.length, 12);
  assert.doesNotMatch(html, /已撤回|上个月的纸|有推进/u);
  assert.ok(html.includes('data-day-toggle="' + item.id + '"'));
  assert.match(shutdownView(snap, "focus:" + focus[0]!.id), /读到水位0/u);
});

test("all morning conflicts and remaining rows are open by default; afternoon events do not masquerade as morning conflicts", () => {
  const time = new TimeEngine();
  for (const name of ["访港", "收证", "归还门卡"]) time.placeDayItem(plan(tomorrow, "morning", name), now);
  const snap = new StageEngine().buildSnapshot([], [], now, undefined, undefined, time.buildSnapshot(now, [
    event("分拣", tomorrow, "08:00", "09:00"), event("闲谈", tomorrow, "09:30", "10:30"),
    event("午后", tomorrow, "15:00", "16:00"),
  ], source));
  const html = shutdownView(snap);
  assert.match(html, /08:00–09:00.*分拣.*09:30–10:30.*闲谈.*访港.*data-morning-rest open.*收证.*归还门卡.*data-change-first/su);
  assert.doesNotMatch(html, /午后|再加一件/u);
});

test("unread diagnostics never mean zero commitments, zero appointments, or permission to mutate a stale plan", () => {
  const time = new TimeEngine();
  time.placeDayItem(plan("2026-12-15", "morning", "核对余数"), now);
  const snap = new StageEngine().buildSnapshot([], [], now, undefined, {
    icloud: { status: "permission-denied", source: "icloud", directory: "", itemCount: 0, checkedAt: now },
  }, time.buildSnapshot(now));
  for (const html of [morningView(snap, undefined, options), shutdownView(snap)]) {
    assert.match(html, /日历未连接/u);
    assert.match(html, /随口记尚未读全/u);
    assert.doesNotMatch(html, /日程 0|承诺 0|随口记 0|可用/u);
  }
  snap.connection = { status: "offline", lastSyncedAt: now - 60000 };
  const carry = "carry:" + snap.time!.carryoverItems[0]!.id;
  assert.doesNotMatch(morningView(snap, undefined, options, carry), /data-carryover|data-start-attention/u);
  assert.match(shutdownView(snap), /data-read-only="true"/u);
  snap.connection = { status: "offline" };
  assert.doesNotMatch(morningView(snap, undefined, options), /0 件|已完成|承诺 0/u);
  assert.doesNotMatch(shutdownView(snap), /0 件|已完成|随口记 0/u);
});

test("an open day on a finished project or closed weekly action stays visible, not a new first action", () => {
  const time = new TimeEngine();
  const past = time.addWeekMove({ title: "旧周项" }, now);
  time.placeDayItem({ ...plan(today, "morning", "仍在日历"), weekMoveId: past.id }, now);
  time.toggleWeekMoveState(past.id, "done", now);
  const { item } = time.placeDayItem({ ...plan(today, "morning", "已结项的验收单"), workRef: ref }, now);
  const { item: valid } = time.placeDayItem(plan(today, "afternoon", "开船前核对"), now);
  const catalog: CatalogSnapshot = { graphId: "g", graphName: "港", schemaVersion: 1, refreshedAt: now, works: [{
    title: "验收", objectType: "Project", workRef: ref, updatedAt: now, lifecycleState: "done", location: "",
  }] };
  const snap = new StageEngine().buildSnapshot([catalog], [], now, undefined, undefined, time.buildSnapshot(now));
  const original = structuredClone(snap);
  assert.equal(morningSelection(snap)?.id, valid.id);
  assert.equal(morningSelection(snap, item.id), undefined);
  const html = morningView(snap, undefined, options, "check:" + item.id);
  assert.match(left(html), /仍在日历.*周计划已完成.*已结项的验收单.*项目已完成/su);
  assert.match(html, /今天上午仍有安排 · 项目已完成/u);
  assert.doesNotMatch(html, /data-carryover|data-start-attention|data-continue-work/u);
  assert.deepEqual(snap, original);
});
