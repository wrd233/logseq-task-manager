import assert from "node:assert/strict";
import test from "node:test";
import { TimeEngine } from "../src/time-engine.ts";
import { StageEngine } from "../src/engine.ts";
import { buildMorningChoices } from "../src/attention-facts.ts";
import type { DaySlotItem } from "../src/time-types.ts";

const dusk = new Date(2026, 11, 31, 18).getTime();
const date = "2027-01-01";
const morning = new Date(2027, 0, 1, 7).getTime();
const slotId = "morning";
const steps = ["校准雾灯", "对发货单", "回电"];
const choose = (items: DaySlotItem[]) => ({
  type: "place-day-item" as const, date, slotId: "morning" as const, title: "核对航标",
  ...(items[0] ? { overflowMode: "replace" as const, replaceItemId: items[0].id } : {}),
  expectedMorning: items.map(i => ({ id: i.id, updatedAt: i.updatedAt, title: i.title, weekMoveId: i.weekMoveId ?? null })),
});

test("the evening replacement stays first across a reload; the former first moves exactly once; undo is atomic", () => {
  const time = new TimeEngine();
  const rows = steps.map(title => time.placeDayItem({ date, slotId, title }, dusk).item);
  const before = time.getRegistry();
  assert.equal(time.applyAction(choose(rows), dusk).mutatedRegistry, true);
  const persisted = time.getRegistry();
  const next = new TimeEngine(persisted).buildSnapshot(morning);
  assert.deepEqual(next.todaySlots[0]?.items.map(i => i.title), ["核对航标", "对发货单", "回电"]);
  assert.deepEqual(next.tomorrowSlots[0]?.items.map(i => i.title), ["校准雾灯"]);
  const snap = new StageEngine().buildSnapshot([], [], morning, undefined, undefined, next);
  assert.equal(buildMorningChoices(snap)[0]?.title, "核对航标");
  assert.equal(time.undoLastCommit(), true);
  assert.deepEqual(time.getRegistry(), before);
});

test("an old view cannot stack a fourth, displace a different first, or accept a rewritten title under the same id", () => {
  for (const edit of ["add", "move", "rename", "reorder", "week", "shield"]) {
    const time = new TimeEngine();
    const rows = steps.map(title => time.placeDayItem({ date, slotId, title }, dusk).item);
    const request = choose(rows);
    const registry = time.getRegistry();
    const first = registry.dayItems[0]!;
    if (edit === "add") registry.dayItems.push({ ...first, id: "changed" });
    if (edit === "move") first.slotId = "afternoon";
    if (edit === "rename") first.title = "换了内容";
    if (edit === "reorder") registry.dayItems.reverse();
    if (edit === "week") first.weekMoveId = "other";
    if (edit === "shield") first.calendarShield = { date, startTime: "09:00", endTime: "10:00",
      calendarName: "共用", eventId: "shield", createdAt: dusk };
    const concurrent = new TimeEngine(registry);
    const before = concurrent.getRegistry();
    assert.equal(concurrent.applyAction(request, dusk).mutatedRegistry, false, edit);
    assert.deepEqual(concurrent.getRegistry(), before, edit);
    assert.equal(concurrent.canUndo(), false, edit);
  }
  const formerlyEmpty = new TimeEngine();
  formerlyEmpty.placeDayItem({ slotId, date, title: "别人刚排了" }, dusk);
  assert.equal(formerlyEmpty.applyAction(choose([]), dusk).mutatedRegistry, false);
});

test("linked work remains one open week choice, and a missing link never drops the displaced work", () => {
  for (const removeLink of [false, true]) {
    const time = new TimeEngine();
    const week = time.addWeekMove({ title: "审图" }, dusk);
    const earlier = time.placeDayItem({ date, slotId, title: week.title, weekMoveId: week.id }, dusk).item;
    if (removeLink) time.removeWeekMove(week.id, dusk);
    const outcome = time.applyAction(choose([earlier]), dusk);
    assert.equal(outcome.mutatedRegistry, !removeLink);
    const snap = time.buildSnapshot(morning);
    assert.deepEqual(snap.todaySlots[0]?.items.map(i => i.title), [removeLink ? "审图" : "核对航标"]);
    assert.equal(snap.tomorrowSlots[0]?.items.length, 0);
    if (!removeLink) assert.deepEqual(snap.weekMoves, [week]);
  }
});

test("after undoing an inbox transfer the general undo cannot resurrect its target", () => {
  const time = new TimeEngine();
  time.addWeekMove({ title: "例会" }, dusk);
  assert.equal(time.canUndo(), true);
  time.clearUndo();
  assert.equal(time.undoLastCommit(), false);
  assert.equal(time.getRegistry().weekMoves[0]?.title, "例会");
});

test("a restart transfer must match the viewed day, week, open load and exact carryover set", () => {
  const plan = new TimeEngine();
  const week = plan.addWeekMove({ title: "灯浮图" }, dusk);
  plan.placeDayItem({ title: week.title, weekMoveId: week.id, date: "2026-12-29", slotId }, dusk);
  const other = plan.placeDayItem({ title: "新图", date: "2026-12-28", slotId }, dusk).item;
  const registry = plan.getRegistry();
  const last = registry.dayItems.find(i => i.id === other.id)!;
  last.lastBlockUuid = "quay";
  last.lastStopNote = "等航测表";
  const time = new TimeEngine(registry);
  const snap = time.buildSnapshot(dusk);
  const before = time.getRegistry();
  const request = { type: "ack-workbench-restart" as const, settleCarryoverToWeek: true,
    expectedToday: snap.today, expectedWeekKey: snap.weekKey, expectedWeekOpenCount: 1,
    expectedCarryoverIds: snap.carryoverItems.map(i => i.id) };
  for (const stale of [{ expectedToday: "2026-12-30" }, { expectedWeekKey: "2027-01-04" },
    { expectedWeekOpenCount: 2 }, { expectedCarryoverIds: [last.id] },
    { expectedCarryoverIds: [last.id, last.id] }]) {
    assert.equal(time.applyAction({ ...request, ...stale }, dusk).mutatedRegistry, false);
    assert.deepEqual(time.getRegistry(), before);
    assert.equal(time.canUndo(), false);
  }
  assert.equal(time.applyAction(request, morning).mutatedRegistry, false);
  assert.equal(time.applyAction(request, dusk).mutatedRegistry, true);
  const moved = time.buildSnapshot(dusk);
  assert.equal(moved.carryoverItems.length, 0);
  assert.equal(moved.weekMoves.length, 2);
  assert.equal(moved.weekMoves[1]?.lastBlockUuid, "quay");
  assert.equal(moved.weekMoves[1]?.lastStopNote, "等航测表");
  assert.equal(time.undoLastCommit(), true);
  assert.deepEqual(time.getRegistry(), before);
});

test("a capture carried to a day, back to disk and then into a week retains its exact inbox identity", async () => {
  const { parseTimeRegistry } = await import("../src/time-engine.ts");
  const plan = new TimeEngine();
  const item = plan.placeDayItem({ date: "2026-12-28", title: "重名", slotId, sourceInboxId: "journal-3" }, dusk).item;
  const reloaded = new TimeEngine(parseTimeRegistry(JSON.parse(JSON.stringify(plan.getRegistry())), dusk));
  assert.equal(reloaded.getRegistry().dayItems[0]?.sourceInboxId, "journal-3");
  assert.ok(reloaded.triageCarryover({ itemId: item.id, decision: "to-week" }, dusk));
  assert.equal(reloaded.getRegistry().weekMoves[0]?.sourceInboxId, "journal-3");
});

test("an explicit replacement from a full plan cannot affect another date or another slot", () => {
  const plan = new TimeEngine();
  const prior = plan.placeDayItem({ title: "原话", date, slotId }, dusk).item;
  const before = plan.getRegistry();
  const request = { type: "place-day-item" as const, replaceItemId: prior.id,
    title: "替换", date, slotId: "morning" as const, overflowMode: "replace" as const };
  for (const change of [{ date: "2027-01-02" }, { slotId: "afternoon" as const }, { replaceItemId: "unknown" }]) {
    assert.equal(plan.applyAction({ ...request, ...change }, dusk).mutatedRegistry, false);
    assert.deepEqual(plan.getRegistry(), before);
  }
  assert.equal(plan.applyAction(request, dusk).mutatedRegistry, true);
});

test("taking a next-week choice back never erases linked work that was scheduled in parallel", () => {
  const plan = new TimeEngine();
  const row = plan.addWeekMove({ title: "再看海图", weekKey: "2027-01-04" }, dusk);
  const remove = { type: "remove-week-move" as const, moveId: row.id,
    expectedUnscheduled: { weekKey: row.weekKey, title: row.title, updatedAt: row.updatedAt } };
  const other = plan.fork();
  other.placeDayItem({ title: row.title, weekMoveId: row.id, date: "2027-01-06", slotId }, dusk);
  assert.equal(other.applyAction(remove, dusk).mutatedRegistry, false);
  assert.equal(other.getRegistry().weekMoves.length, 1);
  assert.equal(plan.applyAction(remove, dusk).mutatedRegistry, true);
  assert.equal(plan.getRegistry().weekMoves.length, 0);
});

test("one missing weekday stays unknown; last week's actual focus is not lost behind ten recent entries", () => {
  const plan = new TimeEngine();
  const previous = new Date(2026, 11, 23, 9).getTime();
  plan.startFocus({ title: "取样" }, previous);
  plan.finishFocus({ stopNote: "海图已校对" }, previous + 20 * 60_000);
  for (let n = 0; n < 10; n++) {
    plan.startFocus({ title: "本周" + n }, dusk + n * 120_000);
    plan.finishFocus({}, dusk + n * 120_000 + 60_000);
  }
  const snap = plan.buildSnapshot(dusk, [], { status: "ok", throughDate: "2027-01-07", eventCount: 0,
    footprintCalendarName: "日历", footprintCalendarEnabled: false, checkedAt: dusk });
  assert.equal(snap.nextWeekCapacity, undefined);
  assert.equal(snap.nextWeekKnownDays?.length, 4);
  assert.equal(snap.previousWeekFocus?.minutes, 20);
  assert.equal(snap.previousWeekFocus?.latest.stopNote, "海图已校对");
});

test("an older return-sheet undo cannot overwrite another window's week placement or replay", () => {
  const plan = new TimeEngine();
  for (let i = 1; i <= 7; i++) {
    plan.placeDayItem({ title: "上次的事 " + i, date: "2026-12-28", slotId }, dusk);
  }
  assert.ok(plan.ackWorkbenchRestart({ settleCarryoverToWeek: true, undoOrigin: "A" }, dusk));
  assert.equal(plan.buildSnapshot(dusk).undoOrigin, "A");
  const tokenA = plan.buildSnapshot(dusk).undoToken;
  assert.ok(tokenA);
  const afterA = plan.getRegistry();
  const b = plan.addWeekMove({ title: "下周看图", weekKey: "2027-01-04" }, dusk);
  const tokenB = plan.buildSnapshot(dusk).undoToken;
  assert.ok(tokenB);
  assert.equal(plan.buildSnapshot(dusk).undoOrigin, undefined, "unrelated edits cannot inherit an earlier origin");
  assert.notEqual(tokenA, tokenB, "independent writes in the same millisecond");
  const afterB = plan.getRegistry();

  assert.equal(plan.applyAction({ type: "undo-time", expectedUndoToken: tokenA }, dusk).mutatedRegistry, false);
  assert.deepEqual(plan.getRegistry(), afterB);
  assert.equal(plan.buildSnapshot(dusk).undoToken, tokenB);
  const fork = plan.fork();
  assert.equal(fork.applyAction({ type: "undo-time", expectedUndoToken: tokenB }, dusk).mutatedRegistry, true);
  assert.deepEqual(fork.getRegistry(), afterA);
  assert.equal(fork.buildSnapshot(dusk).undoToken, undefined);
  assert.ok(plan.getRegistry().weekMoves.some(m => m.id === b.id), "a tentative undo leaves the committed engine untouched");
  assert.equal(fork.applyAction({ type: "undo-time", expectedUndoToken: tokenB }, dusk).mutatedRegistry, false);
  const [proposal] = fork.proposeTimePlan({
    agent: "test", proposals: [{ kind: "week-add-move", title: "新提议", reason: "本周待确认" }],
  }, dusk);
  assert.ok(fork.applyAction({
    type: "resolve-time-proposals", decisions: [{ action: "accept", proposalId: proposal!.id }], undoOrigin: "B",
  }, dusk).mutatedRegistry);
  assert.equal(fork.buildSnapshot(dusk).undoOrigin, "B");
  assert.equal(fork.applyAction({ type: "undo-time", expectedUndoToken: tokenB }, dusk).mutatedRegistry, false);
  assert.equal(fork.applyAction({ type: "undo-time" }, dusk).mutatedRegistry, true, "existing caller contract still works");
});

test("a restorable full snapshot cannot erase later timer or calendar changes", () => {
  const plan = new TimeEngine();
  const item = plan.placeDayItem({ title: "核对灯标", date, slotId }, dusk).item;
  const tokenA = plan.buildSnapshot(dusk).undoToken;
  assert.ok(tokenA);
  plan.startFocus({ dayItemId: item.id }, dusk);
  assert.equal(plan.applyAction({ type: "undo-time", expectedUndoToken: tokenA }, dusk).mutatedRegistry, false);
  assert.equal(plan.getActiveFocus()?.title, "核对灯标");
  const next = plan.placeDayItem({ title: "看灯图", date, slotId }, dusk).item;
  const tokenB = plan.buildSnapshot(dusk).undoToken;
  assert.ok(tokenB);
  plan.setCalendarShield(next.id, { date, startTime: "09:00", endTime: "10:00", calendarName: "测试", eventId: "shield", createdAt: dusk }, dusk);
  assert.equal(plan.applyAction({ type: "undo-time", expectedUndoToken: tokenB }, dusk).mutatedRegistry, false);
  assert.equal(plan.getRegistry().dayItems.find(i => i.id === next.id)?.calendarShield?.eventId, "shield");
});
