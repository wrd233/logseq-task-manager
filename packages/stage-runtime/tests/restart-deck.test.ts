import test from "node:test";
import assert from "node:assert/strict";
import { workKey, type CatalogSnapshot } from "@task-copilot/contracts";
import {
  StageEngine,
  TimeEngine,
  buildWorkRestartDeck,
  buildWorkbenchRestartDeck,
  parseTimeRegistry,
  type StageInboxRawItem,
} from "../src/index.ts";

const DAY_MS = 86_400_000;
const BASE_NOW = new Date("2026-11-21T10:00:00").getTime();

function makeCatalog(obsAgeDays: number, netAgeDays = 1): CatalogSnapshot {
  return {
    schemaVersion: 1,
    graphId: "graph:/main",
    graphName: "主力图谱",
    refreshedAt: BASE_NOW,
    works: [
      {
        workRef: { kind: "logseq", graphId: "graph:/main", rootUuid: "blk-obs-1", sourceKind: "block" },
        title: "核心告警降噪升级",
        objectType: "Project",
        location: "监控平台 / 告警治理",
        updatedAt: BASE_NOW - obsAgeDays * DAY_MS,
      },
      {
        workRef: { kind: "logseq", graphId: "graph:/main", rootUuid: "blk-net-1", sourceKind: "block" },
        title: "跨区网络割接预案",
        objectType: "MiniProject",
        location: "基础设施 / 网络",
        updatedAt: BASE_NOW - netAgeDays * DAY_MS,
      },
    ],
  };
}

test("A dormant project keeps its own stopping point and any relevant voice notes on one sheet", () => {
  const catalog = makeCatalog(10, 12);
  const obsKey = workKey(catalog.works[0]!.workRef);
  const engine = new StageEngine();
  const draft = engine.proposeAreas({
    agent: "codex",
    catalog: [catalog],
    areas: [
      {
        name: "监控平台",
        workKeys: [obsKey],
        focusRole: "main",
        quarterGoal: "把告警噪音压低一半",
      },
    ],
  });
  engine.resolveProposals([{ proposalId: draft.id, action: "accept" }], BASE_NOW - 10 * DAY_MS);

  const timeEngine = new TimeEngine(undefined, BASE_NOW - 10 * DAY_MS);
  // Record a focus session 10 days ago with a stop note
  timeEngine.startFocus(
    { title: "核心告警降噪升级", areaId: engine.getRegistry().areas[0]!.id, projectWorkKey: obsKey, slotId: "morning" },
    BASE_NOW - 10 * DAY_MS,
  );
  timeEngine.finishFocus(
    { stopNote: "已完成阈值压测，下一步写回滚清单" },
    BASE_NOW - 10 * DAY_MS + 25 * 60_000,
  );

  // Case A: zero objective changes; no invented second step.
  const snapQuiet = engine.buildSnapshot([catalog], [], BASE_NOW, undefined, undefined, timeEngine.buildSnapshot(BASE_NOW));
  const areaQuiet = snapQuiet.areas[0]!;
  const projQuiet = areaQuiet.projects[0]!;
  const deckQuiet = buildWorkRestartDeck({ project: projQuiet, area: areaQuiet, snapshot: snapQuiet, now: BASE_NOW });

  assert.ok(deckQuiet);
  assert.equal(deckQuiet.kind, "work-resume");
  assert.equal(deckQuiet.hasObjectiveChanges, false);
  assert.equal(deckQuiet.slides.length, 1);
  assert.equal(deckQuiet.slides[0]!.total, 1);
  assert.equal(deckQuiet.slides[0]!.directLinkLabel, "回原段");
  assert.ok(deckQuiet.slides[0]!.lines.some((l) => l.includes("已完成阈值压测")));
  assert.equal(deckQuiet.primaryActionLabel, "回原段");
  assert.equal(deckQuiet.exitAreaId, undefined);
  assert.equal(deckQuiet.suggestedActionTitle, projQuiet.title);
  assert.deepEqual(deckQuiet.workRef, projQuiet.workRef);
  for (const slide of deckQuiet.slides) {
    assert.ok(slide.lines.length <= 3, `Slide ${slide.index} must have <= 3 lines`);
    assert.doesNotMatch(`${slide.kicker} ${slide.heading} ${slide.lines.join(" ")}`, /\p{Extended_Pictographic}/u);
  }

  // Case B: iPhone voice appears directly, not as an example or a second slide.
  const voiceInbox: StageInboxRawItem[] = [
    {
      id: "icloud-voice-1",
      text: "核心告警降噪升级记得把夜班值守路由一起收敛",
      status: "open",
      createdAt: BASE_NOW - 2 * DAY_MS,
      updatedAt: BASE_NOW - 2 * DAY_MS,
      sourceType: "ios-shortcut",
      sourceLabel: "iPhone 随口记",
    },
  ];
  const snapWithVoice = engine.buildSnapshot(
    [catalog],
    voiceInbox,
    BASE_NOW,
    undefined,
    undefined,
    timeEngine.buildSnapshot(BASE_NOW),
  );
  const deckWithVoice = buildWorkRestartDeck({
    project: snapWithVoice.areas[0]!.projects[0]!,
    area: snapWithVoice.areas[0]!,
    snapshot: snapWithVoice,
    now: BASE_NOW,
  });

  assert.ok(deckWithVoice);
  assert.equal(deckWithVoice.hasObjectiveChanges, true);
  assert.equal(deckWithVoice.slides.length, 1);
  assert.deepEqual(deckWithVoice.changes?.map((c) => [c.kind, c.id, c.title]),
    [["note", "icloud-voice-1", voiceInbox[0]!.text]]);
  for (const slide of deckWithVoice.slides) {
    assert.ok(slide.lines.length <= 3);
    assert.doesNotMatch(`${slide.kicker} ${slide.heading} ${slide.lines.join(" ")}`, /\p{Extended_Pictographic}/u);
  }
});

test("A gap with new facts offers one sheet; empty gaps stay quiet and carryover is reversible", () => {
  const catalog = makeCatalog(1, 2);
  const obsKey = workKey(catalog.works[0]!.workRef);
  const engine = new StageEngine();
  const draft = engine.proposeAreas({
    agent: "codex",
    catalog: [catalog],
    areas: [{ name: "监控平台", workKeys: [obsKey], focusRole: "main", quarterGoal: "Q4 告警收敛" }],
  });
  engine.resolveProposals([{ proposalId: draft.id, action: "accept" }], BASE_NOW - 6 * DAY_MS);

  // 1. Fresh empty TimeEngine must NOT trigger workbench-gap restart
  const freshTime = new TimeEngine(undefined, BASE_NOW);
  const freshSnap = engine.buildSnapshot([catalog], [], BASE_NOW, undefined, undefined, freshTime.buildSnapshot(BASE_NOW));
  assert.equal(freshSnap.time?.workbenchGapDays, 0);
  assert.equal(freshSnap.restartDeck, undefined);

  // 2. Legacy time registry from 5 days ago (without lastWorkbenchActiveAt field) preserves gap across syncCarryover!
  const fiveDaysAgo = BASE_NOW - 5 * DAY_MS;
  const legacyReg = parseTimeRegistry(
    {
      schemaVersion: 1,
      weekMoves: [],
      dayItems: [
        {
          id: "old-item-1",
          date: "2026-11-16",
          slotId: "morning",
          title: "补齐告警分级文档",
          state: "open",
          actualMinutes: 0,
          carryoverCount: 0,
          createdAt: fiveDaysAgo,
          updatedAt: fiveDaysAgo,
        },
      ],
      activeFocus: null,
      focusHistory: [
        {
          id: "f-old",
          title: "核心告警降噪升级",
          slotId: "morning",
          date: "2026-11-16",
          weekKey: "2026-11-16",
          projectWorkKey: obsKey,
          startedAt: fiveDaysAgo - 20 * 60_000,
          endedAt: fiveDaysAgo,
          durationMinutes: 20,
          stopNote: "留了一个待核对指标表",
        },
      ],
      footprintCalendarEnabled: false,
      footprintCalendarName: "Task Copilot 足迹",
      updatedAt: fiveDaysAgo,
    },
    fiveDaysAgo,
  );
  const gappedTime = new TimeEngine(legacyReg, BASE_NOW);
  const gappedSnap = engine.buildSnapshot([catalog], [], BASE_NOW, undefined, undefined, gappedTime.buildSnapshot(BASE_NOW));

  assert.equal(gappedSnap.time?.workbenchGapDays, 5);
  assert.ok(gappedSnap.restartDeck, "Should emit workbench-gap restartDeck on >= 3d gap");
  assert.equal(gappedSnap.restartDeck!.kind, "workbench-gap");
  assert.equal(gappedSnap.restartDeck!.slides.length, 1);
  assert.equal(gappedSnap.restartDeck!.canSettleCarryover, true);
  assert.ok(gappedSnap.restartDeck!.slides[0]!.lines.some((l) => l.includes("留了一个待核对指标表")));
  const preview = gappedSnap.restartDeck!.carryover!;
  assert.match(preview.label, /1 件放回本周，待做 0 件变 1 件/u);
  assert.deepEqual(preview.expectedCarryoverIds, ["old-item-1"]);
  assert.equal(gappedSnap.restartDeck!.projectWorkKey, obsKey);
  assert.equal(gappedSnap.restartDeck!.exitAreaId, undefined);
  assert.equal(gappedSnap.restartDeck!.changes?.length, 2);

  // 3. No objective facts: do not even offer an empty "changes" button.
  const quietCatalog = makeCatalog(10, 12);
  const quietTime = new TimeEngine(
    parseTimeRegistry(
      {
        schemaVersion: 1,
        weekMoves: [],
        dayItems: [],
        activeFocus: null,
        focusHistory: [],
        footprintCalendarEnabled: false,
        footprintCalendarName: "Task Copilot 足迹",
        lastWorkbenchActiveAt: BASE_NOW - 4 * DAY_MS,
        updatedAt: BASE_NOW - 4 * DAY_MS,
      },
      BASE_NOW,
    ),
    BASE_NOW,
  );
  const quietWbSnap = engine.buildSnapshot([quietCatalog], [], BASE_NOW, undefined, undefined, quietTime.buildSnapshot(BASE_NOW));
  const quietWbDeck = buildWorkbenchRestartDeck({ snapshot: quietWbSnap, now: BASE_NOW });
  assert.equal(quietWbDeck, null);
  assert.equal(quietWbSnap.restartDeck, undefined);

  // 4. Acknowledge with settleCarryoverToWeek clears carryover to week and suppresses deck for today
  const result = gappedTime.applyAction({ type: "ack-workbench-restart", settleCarryoverToWeek: true, ...preview }, BASE_NOW);
  assert.equal(result.mutatedRegistry, true);
  const afterAck = engine.buildSnapshot([catalog], [], BASE_NOW, undefined, undefined, gappedTime.buildSnapshot(BASE_NOW));
  assert.equal(afterAck.time?.carryoverItems.length, 0);
  assert.equal(afterAck.time?.weekMoves.length, 1);
  assert.equal(afterAck.time?.weekMoves[0]!.title, "补齐告警分级文档");
  assert.equal(afterAck.time?.restartDismissedToday, true);
  assert.equal(afterAck.restartDeck, undefined);

  // 1-step Undo restores carryover cleanly
  assert.equal(gappedTime.undoLastCommit(), true);
  assert.equal(gappedTime.buildSnapshot(BASE_NOW).carryoverItems.length, 1);
});

test("Restart deck enforces <= 3 colored keywords per slide, human-vs-record source lines, and lastBlockUuid carry-through", () => {
  const catalog = makeCatalog(12, 14);
  const obsKey = workKey(catalog.works[0]!.workRef);
  const engine = new StageEngine();
  const draft = engine.proposeAreas({
    agent: "codex",
    catalog: [catalog],
    areas: [{ name: "监控平台", workKeys: [obsKey], focusRole: "main", quarterGoal: "把告警噪音压低一半" }],
  });
  engine.resolveProposals([{ proposalId: draft.id, action: "accept" }], BASE_NOW - 12 * DAY_MS);

  const timeEngine = new TimeEngine(undefined, BASE_NOW - 12 * DAY_MS);
  timeEngine.startFocus(
    {
      title: "核心告警降噪升级",
      areaId: engine.getRegistry().areas[0]!.id,
      projectWorkKey: obsKey,
      workRef: catalog.works[0]!.workRef,
      slotId: "morning",
    },
    BASE_NOW - 12 * DAY_MS,
  );
  timeEngine.finishFocus(
    { stopNote: "卡在夜班阈值配置，下一步补空字段回滚", lastBlockUuid: "blk-stop-line-99" },
    BASE_NOW - 12 * DAY_MS + 20 * 60_000,
  );

  const voiceInbox: StageInboxRawItem[] = [
    {
      id: "v-1",
      text: "核心告警降噪升级记得先补夜班路由",
      status: "open",
      createdAt: BASE_NOW - DAY_MS,
      updatedAt: BASE_NOW - DAY_MS,
      sourceType: "ios-shortcut",
      sourceLabel: "iPhone 随口记",
    },
  ];
  const snap = engine.buildSnapshot([catalog], voiceInbox, BASE_NOW, undefined, undefined, timeEngine.buildSnapshot(BASE_NOW));
  const deck = buildWorkRestartDeck({
    project: snap.areas[0]!.projects[0]!,
    area: snap.areas[0]!,
    snapshot: snap,
    now: BASE_NOW,
  });

  assert.ok(deck);
  assert.equal(deck.lastBlockUuid, "blk-stop-line-99");
  assert.equal(deck.slides.length, 1);
  for (const slide of deck.slides) {
    assert.ok(slide.emphasis && slide.emphasis.length > 0);
    const coloredCount = slide.emphasis.reduce(
      (sum, line) => sum + line.fragments.filter((f) => f.tone !== undefined).length,
      0,
    );
    assert.ok(coloredCount <= 3, `Slide ${slide.index} must have <= 3 colored keywords, got ${coloredCount}`);
  }
  // User stop note uses source="user" (2px solid), record lines use source="record" (1px dashed)
  const stopLine = deck.slides[0]!.emphasis!.find((l) => l.fragments.map((f) => f.text).join("").includes("卡在夜班阈值配置"));
  assert.equal(stopLine?.source, "user");
  assert.equal(stopLine?.meta, "你留的停点");
  assert.ok(stopLine?.fragments.some((f) => f.tone === "risk"), "Stop blocker should be accented in warm amber (risk)");
  assert.equal(deck.slides[0]!.emphasis![0]!.source, "record");
});
