import test from "node:test";
import assert from "node:assert/strict";
import { workKey, type CatalogSnapshot, type WorkRef } from "@task-copilot/contracts";
import { StageEngine, parseStageRegistry } from "../src/engine.ts";
import { TimeEngine, parseTimeRegistry } from "../src/time-engine.ts";
import { buildWorkbenchRestartDeck, buildWorkRestartDeck } from "../src/restart-deck.ts";
import { captureText, sculpt } from "../src/keyword-sculpt.ts";
import { proposalReview } from "../src/proposal-review.ts";
import { areaScope } from "../src/return-sheet.ts";
import { resolveWork, withWorkRef, workDestination, workDestinationLabel } from "../src/work-target.ts";
import type { CompletedFocusRecord } from "../src/time-types.ts";
import type { StageInboxRawItem, StageSnapshot } from "../src/types.ts";

const now = new Date("2027-01-03T09:00:00").getTime();
const past = now - 4 * 86_400_000;
const graphId = "隔离|测试";
const page = (i: number): WorkRef => ({ kind: "logseq", graphId, rootUuid: "page-" + i, sourceKind: "page" });
const key = (i: number) => workKey(page(i));
const catalog: CatalogSnapshot = {
  schemaVersion: 1, graphId, graphName: "隔离", refreshedAt: now,
  works: Array.from({ length: 155 }, (_, i) => ({
    workRef: page(i), title: i === 5 ? "跨年照片" : i === 6 ? "修书架的门" : "资料 " + i,
    objectType: "Project", location: "仅供回归", updatedAt: i < 29 ? now - 36_000 : past - 8_000,
  })),
};

const context = { catalog: [catalog], inbox: [], now };
function makeStage(main = false) {
  return new StageEngine(parseStageRegistry({
    schemaVersion: 1, updatedAt: past, areas: [
      { id: "harbor", name: "港口运维", workKeys: [0, 1, 2, 3].map(key), focusRole: main ? "main" : "side", createdAt: past },
      { id: "home", name: "家", workKeys: [4, 5, 6].map(key), focusRole: "side", createdAt: past },
    ],
  }), now);
}

const record: CompletedFocusRecord = {
  id: "past", title: "跨年照片", slotId: "morning", date: "2026-12-30", weekKey: "2026-12-28",
  startedAt: past - 60_000, endedAt: past, durationMinutes: 1, stopNote: "先找十二月的底片。",
};

function gap(focus: CompletedFocusRecord, inbox: StageInboxRawItem[] = []): StageSnapshot {
  const time = new TimeEngine(undefined, now);
  time.addWeekMove({ title: "修书架的门", projectWorkKey: key(6), workRef: page(6), lastBlockUuid: "cursor-6" }, now);
  const clock = time.buildSnapshot(now);
  clock.workbenchGapDays = 4;
  clock.lastWorkbenchActiveAt = past;
  clock.recentFocusRecords = [focus];
  return makeStage().buildSnapshot([catalog], inbox, now, undefined, undefined, clock);
}

test("Project the Logseq capture marker without interpreting body markup or changing its source", () => {
  const raw = "**[承诺]** 给厂方回电话，\n确认 <窗口> **自行加粗**";
  assert.equal(captureText(raw), "[承诺] 给厂方回电话，\n确认 <窗口> **自行加粗**");
  assert.match(sculpt(captureText(raw)), /&lt;窗口&gt;/);
  assert.equal(captureText("**[[资料]]** 页"), "**[[资料]]** 页");
  assert.equal(raw.startsWith("**[承诺]**"), true);
});

test("L: a free title, no main and 155 works do not invent an original or silently select a weekly candidate", () => {
  const snap = gap(record);
  const deck = snap.restartDeck!;
  assert.equal(snap.catalogCount, 155);
  assert.equal(deck.slides.length, 1);
  assert.equal(deck.primaryActionLabel, "没留位置");
  for (const k of ["areaId", "focusRole", "projectWorkKey", "workRef", "pageTitle", "lastBlockUuid", "exitAreaId"] as const) {
    assert.equal(deck[k], undefined, k);
  }
  assert.equal(deck.slides[0]?.directLinkLabel, undefined);
  assert.doesNotMatch(deck.slides[0]!.lines.join(" "), /当前主线|港口运维|修书架的门|直达|最小切口/);
  assert.equal(deck.changes?.length, 29);
  assert.equal(new Set(deck.changes?.map((c) => c.id)).size, 29);
  assert.equal(resolveWork(snap, { title: "跨年照片", lastBlockUuid: "cursor-5" }), undefined);
});

test("G: focus, next weekly move and first area are independent; a page alone is not a paragraph", () => {
  const focus = { ...record, projectWorkKey: key(5), workRef: page(5) };
  for (const anchor of [undefined, "cursor-5"]) {
    const deck = gap({ ...focus, ...(anchor ? { lastBlockUuid: anchor } : {}) }).restartDeck!;
    assert.deepEqual([deck.areaId, deck.projectWorkKey, deck.pageTitle, deck.suggestedActionTitle, deck.lastBlockUuid],
      ["home", key(5), "跨年照片", "跨年照片", anchor]);
    assert.deepEqual(deck.workRef, page(5));
    assert.equal(deck.primaryActionLabel, anchor ? "回原段" : "打开项目页");
    assert.equal(deck.exitAreaId, undefined);
    assert.doesNotMatch(JSON.stringify(deck.slides), /修书架的门|港口运维|cursor-6/);
  }
});

test("Malformed cross-graph or contradictory identities cannot donate a cursor to another card", () => {
  const bad = gap({ ...record, projectWorkKey: key(5), workRef: page(6), lastBlockUuid: "cursor-6" });
  assert.equal(bad.restartDeck?.primaryActionLabel, "没留位置");
  const home = bad.areas.find((a) => a.id === "home")!;
  const deck = buildWorkRestartDeck({ project: home.projects.find((p) => p.workKey === key(5))!,
    area: home, snapshot: bad, force: true })!;
  assert.equal(deck.lastBlockUuid, undefined);
  assert.equal(deck.primaryActionLabel, "打开项目页");
  assert.equal(deck.slides[0]?.lines.some((l) => l.includes("底片")), false);
  assert.equal(workDestinationLabel(resolveWork(bad, { title: record.title,
    workRef: { kind: "logseq", graphId: "其他图谱", sourceKind: "block", rootUuid: "cursor-6" } })), "没留位置");
  assert.equal(workDestination({ title: "同名", workRef: { kind: "kernel", objectId: "hidden" } }), "missing");
  assert.throws(() => withWorkRef(bad, { type: "time", action: { type: "start-focus",
    weekMoveId: bad.time!.weekMoves[0]!.id, title: record.title, projectWorkKey: key(5), workRef: page(5) } }), /不同的项目/);
});

test("The two urgent promises keep their original dates, including the new year, and the rest stay inspectable", () => {
  const words = ["答应明年 1 月 3 日交付图纸", "约好明年 1 月 4 日发给他报价", "答应明年 2 月 1 日回复"];
  const snap = gap(record, words.map((text, i) => ({
    id: "p" + i, text, createdAt: past + 20_000, updatedAt: past + 20_000,
    status: "open", sourceLabel: "随口记", journalDate: "2026-12-30", pocketHint: "commit",
  })));
  assert.deepEqual(snap.restartDeck?.promises?.map((p) => [p.id, p.date, p.recorded]), [
    ["p0", "2027-01-03", "2026-12-30"], ["p1", "2027-01-04", "2026-12-30"],
  ]);
  assert.deepEqual(snap.restartDeck?.changes?.filter((c) => c.kind === "note").map((c) => c.id), ["p2"]);
});

test("Parking persists the former main role; waking cannot silently demote a new main or clobber a stale scope", () => {
  const stage = makeStage(true);
  const snap = stage.buildSnapshot([catalog], [], now);
  const preview = areaScope(snap, "harbor", "parked")!;
  assert.equal(preview.expected.count, 4);
  assert.equal(stage.applyUserAction({ type: "update-area-meta", areaId: "harbor",
    expectedArea: preview.expected, focusRole: "parked" }, context).mutatedRegistry, true);
  const parsed = parseStageRegistry(JSON.parse(JSON.stringify(stage.getRegistry())));
  const restarted = new StageEngine(parsed, now);
  const parked = restarted.buildSnapshot([catalog], [], now);
  assert.equal(parked.dormantAreas[0]!.roleBeforeParking, "main");
  assert.equal(areaScope(parked, "harbor")?.role, "main");
  assert.ok(restarted.toggleParkArea("harbor", false, undefined, now));
  assert.equal(restarted.getRegistry().areas[0]!.focusRole, "main");

  const conflict = new StageEngine(parsed, now);
  conflict.updateAreaMeta({ areaId: "home", focusRole: "main" }, now);
  const before = conflict.getRegistry();
  assert.throws(() => conflict.toggleParkArea("harbor", false, undefined, now), /主线/);
  assert.throws(() => conflict.applyUserAction({ type: "update-area-meta",
    areaId: "harbor", focusRole: "main", expectedArea: areaScope(parked, "harbor")!.expected }, context), /重新查看/);
  assert.deepEqual(conflict.getRegistry(), before);
  const choice = areaScope(conflict.buildSnapshot([catalog], [], now), "harbor")!;
  assert.equal(choice.otherMain, "家");
  conflict.applyUserAction({ type: "update-area-meta", areaId: "harbor", focusRole: "side", expectedArea: choice.expected }, context);
  assert.deepEqual(conflict.getRegistry().areas.map((a) => a.focusRole), ["side", "main"]);
  assert.equal(conflict.undoLastCommit(), true);
  assert.deepEqual(conflict.getRegistry().areas, before.areas);
});

test("Reviews isolate one area, explain the displaced main and reject changes made after preview", () => {
  const stage = makeStage(true);
  const role = stage.proposeAreaRole({ agent: "isolated", areaId: "home", focusRole: "main",
    demoteCurrentMainTo: "maintenance", reason: "主线候选" }, now)!;
  const branch = stage.sproutBranches({ agent: "isolated", areaId: "harbor", projectWorkKey: key(0),
    branches: [{ title: "核表", reason: "口径改变" }] }, now)[0]!;
  const data = () => stage.buildSnapshot([catalog], [], now);
  assert.equal(proposalReview(data(), "area", [role.id, branch.id]), null);
  stage.setViewport({ zoomLevel: 2, areaId: "home", projectWorkKey: key(5) });
  assert.equal(proposalReview(data(), "area", [role.id]), null);
  stage.setViewport({ zoomLevel: 1, areaId: "home", projectWorkKey: null });
  const preview = proposalReview(data(), "area", [role.id])!;
  assert.match(preview.rows.join(" "), /3 个项目.*港口运维.*4 个项目.*维护/);
  stage.touchVersion();
  assert.throws(() => stage.applyUserAction(preview.action, context), /已变/);
  const fresh = proposalReview(data(), "area", [role.id])!;
  assert.equal(stage.applyUserAction(fresh.action, context).mutatedRegistry, true);
  assert.deepEqual(stage.getRegistry().areas.map(a => a.focusRole), ["maintenance", "main"]);
  assert.equal(stage.undoLastCommit(), true);
  assert.deepEqual(stage.getRegistry().areas.map(a => a.focusRole), ["main", "side"]);
});

test("Time proposal review lists each slot and rejects a missing, duplicate or withdrawn row", () => {
  const clock = new TimeEngine(undefined, now).buildSnapshot(now);
  const proposal = { agent: "isolated", reason: "约定", createdAt: now };
  clock.ghostProposals = [
    { ...proposal, id: "week", kind: "week-add-move", title: "归还望远镜", weekKey: clock.weekKey },
    { ...proposal, id: "day", kind: "day-place-item", title: "带上底片", date: clock.tomorrowDate, slotId: "morning" },
    { ...proposal, id: "rescue", kind: "day-rescue", title: "观鸟", date: clock.today, dayItemId: "removed" },
  ];
  const snap = makeStage().buildSnapshot([catalog], [], now, undefined, undefined, clock);
  const preview = proposalReview(snap, "week", ["week", "day"])!;
  assert.equal(preview.rows.length, 2);
  assert.match(preview.rows[0]!, /这一周.*望远镜/);
  assert.match(preview.rows[1]!, /上午.*底片/);
  for (const ids of [["rescue"], ["missing"], ["day", "day"], ["week", "rescue"]]) {
    assert.equal(proposalReview(snap, "week", ids), null);
  }
});

test("A stale receipt can never undo the next writer, even with the same millisecond and the same visible role", () => {
  const stage = makeStage(true);
  const data = () => stage.buildSnapshot([catalog], [], now);
  const change = { type: "update-area-meta", areaId: "home", focusRole: "maintenance" } as const;
  stage.applyUserAction({ ...change, undoOrigin: "A" }, context);
  const first = data();
  assert.equal(first.undoOrigin, "A");
  assert.ok(first.undoToken);
  stage.applyUserAction({ ...change, undoOrigin: "B" }, context);
  const second = data();
  assert.equal(second.undoOrigin, "B");
  assert.ok(second.undoToken);
  assert.notEqual(first.undoToken, second.undoToken);
  const before = stage.getRegistry();
  assert.throws(() => stage.applyUserAction({ type: "undo", expectedUndoToken: first.undoToken! }, context), /其他改动/);
  assert.deepEqual(stage.getRegistry(), before);
  assert.equal(data().undoToken, second.undoToken);
  const own = { type: "undo", expectedUndoToken: second.undoToken } as const;
  assert.equal(stage.applyUserAction(own, context).mutatedRegistry, true);
  assert.throws(() => stage.applyUserAction(own, context), /其他改动/);
  stage.applyUserAction({ ...change, undoOrigin: "A" }, context);
  const recent = data().undoToken!;
  stage.annotate({ targetId: "home", insight: "别删这条" }, now);
  assert.throws(() => stage.applyUserAction({ type: "undo", expectedUndoToken: recent }, context), /其他改动/);
  assert.equal(stage.getRegistry().areas[1]!.annotation, "别删这条");
});

test("An area drop is not a drop on the first project, and stale or duplicate targets do not mutate either side", () => {
  const stage = makeStage();
  const item = { id: "private-inbox", text: "潮汐核对", createdAt: now, updatedAt: now, status: "open" };
  const inbox = [item];
  const before = stage.getRegistry();
  const request = { type: "drop-inbox", inboxId: item.id, areaId: "harbor" } as const;
  assert.throws(() => stage.applyUserAction(request, context), /收件已移走/);
  assert.throws(() => stage.applyUserAction({ ...request, areaId: "missing" }, { ...context, inbox }), /领域已变化/);
  assert.throws(() => stage.applyUserAction({ ...request, projectWorkKey: key(4) }, { ...context, inbox }), /不在这个领域/);
  assert.deepEqual(stage.getRegistry(), before);
  assert.deepEqual(stage.applyUserAction(request, { ...context, inbox }).archivedInboxIds, [item.id]);
  const inserted = stage.getRegistry().advancements[0]!;
  assert.equal(inserted.areaId, "harbor");
  assert.equal(inserted.projectWorkKey, null);
  assert.throws(() => stage.applyUserAction({ ...request, projectWorkKey: key(0) }, { ...context, inbox }), /已有对应的待办/);
  assert.equal(stage.getRegistry().advancements.length, 1);
  assert.equal(stage.undoLastCommit(), true);
  assert.deepEqual(stage.getRegistry().advancements, before.advancements);
  stage.applyUserAction({ ...request, projectWorkKey: key(0) }, { ...context, inbox });
  assert.equal(stage.getRegistry().advancements[0]?.projectWorkKey, key(0));
});

test("A batch preview counts reused weekly rows once, rejects stale cardinality, and undoes the exact move", () => {
  const time = new TimeEngine(parseTimeRegistry({
    schemaVersion: 1, lastWorkbenchActiveAt: past, updatedAt: past, activeFocus: null, focusHistory: [],
    dayItems: [1, 2].map((n) => ({
      id: "day-" + n, slotId: "morning", title: "草图" + n, date: "2026-12-30", state: "open",
      ...(n === 1 ? { weekMoveId: "existing" } : { lastBlockUuid: "cursor-2", projectWorkKey: key(2), workRef: page(2) }),
      updatedAt: past, createdAt: past,
    })),
    weekMoves: [{ id: "existing", weekKey: "2026-12-28", title: "草图1", state: "open", createdAt: past, updatedAt: past }],
  }, now), now);
  const stage = makeStage();
  const show = () => buildWorkbenchRestartDeck({ snapshot: stage.buildSnapshot([catalog], [], now,
    undefined, undefined, time.buildSnapshot(now)), force: true })!;
  const preview = show().carryover!;
  assert.match(preview.label, /2 件放回本周，待做 1 件变 2 件/);
  const before = time.getRegistry();
  assert.equal(time.ackWorkbenchRestart({ ...preview, expectedCarryoverIds: ["day-1"], settleCarryoverToWeek: true }, now), false);
  assert.equal(time.ackWorkbenchRestart({ ...preview, expectedWeekOpenCount: 0, settleCarryoverToWeek: true }, now), false);
  assert.equal(time.ackWorkbenchRestart({ ...preview, settleCarryoverToWeek: true }, now + 86_400_000), false);
  assert.deepEqual(time.getRegistry(), before);
  assert.equal(time.ackWorkbenchRestart({ ...preview, settleCarryoverToWeek: true }, now), true);
  assert.equal(time.buildSnapshot(now).weekMoves.length, 2);
  assert.equal(time.buildSnapshot(now).weekMoves.find((m) => m.title === "草图2")?.lastBlockUuid, "cursor-2");
  assert.ok(time.undoLastCommit());
  assert.deepEqual(time.getRegistry().dayItems, before.dayItems);
  assert.deepEqual(time.getRegistry().weekMoves, before.weekMoves);
});
