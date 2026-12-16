import assert from "node:assert/strict";
import test from "node:test";
import { StageEngine } from "../src/engine.ts";
import { TimeEngine } from "../src/time-engine.ts";
import { calendarIssue, destinationLabel } from "../src/time-model.ts";
import { resolveWork } from "../src/work-target.ts";
import { buildMorningChoices, commitments, nextConstraint } from "../src/attention-facts.ts";
import { escapeText, sculpt } from "../src/keyword-sculpt.ts";
import { CADENCES, nextCadenceIndex, openingCadence } from "../src/cadence-dock.ts";

const now = new Date(2026, 11, 14, 10).getTime();
const time = new TimeEngine();
const build = () => new StageEngine().buildSnapshot([], [], now, undefined, undefined, time.buildSnapshot(now));

test("date destinations and unavailable calendars never invent free time or roll impossible dates", () => {
  assert.equal(destinationLabel("2026-12-16", "morning"), "12 月 16 日（周三）上午");
  assert.equal(destinationLabel("2026-02-29"), "日期未确定");
  assert.equal(calendarIssue(), "日历未连接");
  assert.equal(time.buildSnapshot(now).weekCapacity.summary, "日历未连接");
  const diag = { status: "ok" as const, footprintCalendarEnabled: false, footprintCalendarName: "日历", checkedAt: now, eventCount: 0 };
  assert.equal(calendarIssue({ ...diag, availability: "denied" }), "日历未授权");
  assert.equal(calendarIssue({ ...diag, availability: "error" }), "日历暂时无法读取");
  assert.equal(time.buildSnapshot(now, [], diag).nextWeekCapacity, undefined);
  assert.equal(time.buildSnapshot(now, [], { ...diag, throughDate: "2026-12-24" }).nextWeekCapacity, undefined);
  const known = time.buildSnapshot(now, [], { ...diag, throughDate: "2026-12-25" });
  assert.equal(known.nextWeekCapacity?.dailyOverview[4]?.date, "2026-12-25");
  assert.equal(nextConstraint(known, "today", now).label, "今天没有后续日程");
  assert.equal(nextConstraint(time.buildSnapshot(now), "today", now).label, "日历未连接");
});

test("a failed speculative mutation cannot leak into the next write or erase undo", () => {
  const committed = new TimeEngine();
  const original = committed.addWeekMove({ title: "原文" }, now);
  const attempt = committed.fork();
  attempt.addWeekMove({ title: "未落盘" }, now);
  assert.deepEqual(committed.getRegistry().weekMoves, [original]);
  assert.equal(committed.undoLastCommit(), true);
  assert.equal(committed.getRegistry().weekMoves.length, 0);
  assert.equal(attempt.getRegistry().weekMoves.length, 2);
});

test("never navigate by an equal title, foreign graph or a bare project key", () => {
  const snap = build();
  const ref = { kind: "logseq" as const, sourceKind: "block" as const, graphId: "B", rootUuid: "same" };
  assert.equal(resolveWork(snap, { title: "同名计划", projectWorkKey: "not-in-catalog" }), undefined);
  assert.equal(resolveWork(snap, { title: "同名计划", projectWorkKey: "wrong", workRef: ref }), undefined);
  assert.equal(resolveWork({ ...snap, reflection: { ...snap.reflection!, graphId: "A" } }, { title: "同名计划", workRef: ref }), undefined);
});

test("a week away, seven old plans and 50 captures do not compete with one real next step", () => {
  const plan = new TimeEngine();
  for (let i = 0; i < 7; i++) {
    plan.placeDayItem({ title: "旧安排 " + i, slotId: "morning", date: "2026-12-07" }, now - 7 * 86400000);
  }
  const graphId = "A";
  const workRef = { kind: "logseq" as const, graphId, sourceKind: "page" as const, rootUuid: "paper" };
  const week = plan.addWeekMove({ title: "第一件事", weekKey: "2026-12-14", workRef }, now - 3 * 86400000);
  const captures = Array.from({ length: 50 }, (_, i) => ({
    id: String(i), text: i === 1 ? "答应小王 12 月 18 日交付判据" : i === 47 ? "答应老严明天回电" : "顺手回消息 " + i,
    status: "new", createdAt: now, updatedAt: now,
  }));
  const snap = new StageEngine().buildSnapshot([], captures, now, undefined, undefined, plan.buildSnapshot(now));
  assert.equal(snap.time?.workbenchGapDays, 3);
  assert.equal(snap.time?.carryoverItems.length, 7);
  assert.equal(snap.inbox.length, 50);
  const promises = commitments(snap);
  assert.deepEqual(promises.map((p) => [p.item.id, p.date]), [["47", "2026-12-15"], ["1", "2026-12-18"]]);
  const choices = buildMorningChoices(snap);
  assert.equal(choices[0]?.weekMoveId, week.id);
  assert.equal(choices.length, 1);
});

test("long copy retains every character, escapes markup, budgets three distinct and non-overlapping marks", () => {
  const text = "已把接入拆成两项；还差一处回滚测试；卡在计量截止。请接着写到[[交付方案]]的第四段。<script>&";
  const html = sculpt(text);
  assert.equal((html.match(/class="kw-/gu) ?? []).length, 3);
  assert.equal((html.match(/kw-blocker/gu) ?? []).length, 1);
  assert.match(html, /kw-focus/u);
  assert.match(html, /kw-anchor/u);
  assert.equal(html.replace(/<[^>]+>/gu, ""), escapeText(text));
  assert.equal(sculpt("把笔带走。"), "把笔带走。");
  assert.equal(sculpt("a".repeat(100)), "a".repeat(100));
  assert.doesNotMatch(sculpt('<img onerror="alert(1)">'), /<img/u);
});

test("stable dock order, wraparound, Home / End, leave unrelated keys alone", () => {
  assert.deepEqual(CADENCES.map((c) => c.id), ["morning", "shutdown", "reflect", "weekend", "quarter"]);
  assert.equal(nextCadenceIndex(0, "ArrowLeft"), 4);
  assert.equal(nextCadenceIndex(4, "ArrowRight"), 0);
  assert.equal(nextCadenceIndex(1, "Home"), 0);
  assert.equal(nextCadenceIndex(1, "End"), 4);
  assert.equal(nextCadenceIndex(1, "Enter"), null);
});

test("clock only picks an unanchored entry, never opens the personal Journal or replaces active focus", () => {
  const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
  assert.equal(openingCadence(at(16, 17, 29), false), "morning");
  assert.equal(openingCadence(at(16, 17, 30), false), "shutdown");
  assert.equal(openingCadence(at(16, 18), true), "morning");
  assert.equal(openingCadence(at(19, 9), false), "weekend");
  assert.equal(openingCadence(at(19, 22), false), "morning");
});
