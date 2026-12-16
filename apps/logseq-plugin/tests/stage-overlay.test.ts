import test from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { workKey, type CatalogSnapshot } from "@task-copilot/contracts";
import { StageEngine, TimeEngine, mountSharedStageView, parseTimeRegistry, stageRenderSignature, type StageSnapshot } from "@task-copilot/stage-runtime";
import { GlobalStageOverlay } from "../src/features/stage/overlay.ts";
import { QuietFocusCapsule, formatFocusStatusLine, elapsedFocusMinutes } from "../src/features/stage/focus-capsule.ts";
import {
  captureEditingAnchorFromDoc,
  jumpToBlockWithBeacon,
  parseControlledStopBlock,
} from "../src/features/stage/focus-anchor.ts";

function installDom() {
  const win = new Window({ url: "http://localhost/" });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevCSS = globalThis.CSS;
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    HTMLElement: win.HTMLElement,
    CSS: { escape: (s: string) => s.replace(/["\\]/g, "\\$&") },
  });
  return () => {
    Object.assign(globalThis, {
      window: prevWindow,
      document: prevDocument,
      HTMLElement: prevHTMLElement,
      CSS: prevCSS,
    });
    void win.close();
  };
}

function makeCatalog(): CatalogSnapshot {
  const now = Date.now();
  return {
    schemaVersion: 1,
    graphId: "graph:/lsq-test",
    graphName: "Test Graph",
    refreshedAt: now,
    works: [
      {
        workRef: { kind: "logseq", graphId: "graph:/lsq-test", rootUuid: "blk-obs-1", sourceKind: "block" },
        title: "核心告警降噪升级",
        objectType: "MiniProject",
        location: "监控平台 / 告警治理",
        updatedAt: now - 3_600_000,
      },
      {
        workRef: { kind: "logseq", graphId: "graph:/lsq-test", rootUuid: "blk-net-1", sourceKind: "block" },
        title: "跨区网络割接预案",
        objectType: "Project",
        location: "基础设施 / 网络",
        updatedAt: now - 86_400_000,
      },
    ],
  };
}

test("Logseq GlobalStageOverlay keeps cold offline state read-only, anchors zoom-out, and promotes Plan A TODO explicitly", async () => {
  const restore = installDom();
  const catalog = makeCatalog();
  const obsKey = workKey(catalog.works[0]!.workRef);
  const opened: string[] = [];
  const promoted: string[] = [];
  const notices: string[] = [];

  try {
    // 1. Offline: absence of a response is not an empty season to populate.
    const offlineOverlay = new GlobalStageOverlay({
      remote: {
        stageState: () => Promise.reject(new Error("COMPANION_OFFLINE")),
        stageAction: () => Promise.reject(new Error("COMPANION_OFFLINE")),
        stageAnchor: () => Promise.reject(new Error("COMPANION_OFFLINE")),
      },
      readLocalCatalog: async () => catalog,
      openProject: async (p) => { opened.push(p.title); },
      promoteTodo: async (item) => { promoted.push(item.title); },
      openExternalUrl: async () => undefined,
      notify: (m) => { notices.push(m); },
    });

    await offlineOverlay.open(obsKey);
    assert.equal(offlineOverlay.isOpen, true);
    assert.match(document.body.textContent ?? "", /伴随服务未连接/);
    assert.doesNotMatch(document.body.textContent ?? "", /尚未建立季节领域星图|0 条|固定日程 空|约 \d+h 可用/);
    assert.doesNotMatch(document.body.textContent ?? "", /[\p{Extended_Pictographic}\u2190-\u21ff]/u, "Stage overlay UI must stay zero-emoji");
    assert.equal(document.querySelector("[data-tcs-empty-coldstart]"), null);
    assert.ok(document.querySelector("[data-retry-connection]"));
    await assert.rejects(offlineOverlay.dispatchAction({ type: "trigger-cold-start" }), /未保存/);
    assert.equal(promoted.length, 0);
    offlineOverlay.dispose();
    assert.equal(offlineOverlay.isOpen, false);

    // 2. Online remote anchored mode + L2/L3 promoteTodo & openProject
    const engine = new StageEngine();
    const draft = engine.proposeAreas({ agent: "codex", catalog: [catalog] });
    engine.resolveProposals([{ proposalId: draft.id, action: "accept" }]);
    const sprouted = engine.sproutBranches({
      agent: "codex",
      projectWorkKey: obsKey,
      branches: [{ title: "灰度验证 Top 3 规则", reason: "低风险验证" }],
    });
    engine.resolveProposals([{ proposalId: sprouted[0]!.id, action: "accept" }]);

    const onlineOverlay = new GlobalStageOverlay({
      remote: {
        stageState: async () => engine.buildSnapshot([catalog], [], Date.now()),
        stageAction: async (action) => {
          const r = engine.applyUserAction(action, { catalog: [catalog], inbox: [] });
          return { snapshot: engine.buildSnapshot([catalog], [], Date.now()), archivedInboxIds: r.archivedInboxIds };
        },
        stageAnchor: async (key) => {
          engine.anchorFromWorkKey(key, "logseq");
          return engine.buildSnapshot([catalog], [], Date.now());
        },
      },
      readLocalCatalog: async () => catalog,
      openProject: async (p) => { opened.push(p.title); },
      promoteTodo: async (item) => { promoted.push(item.title); },
      openExternalUrl: async () => undefined,
      notify: (m) => { notices.push(m); },
    });

    await onlineOverlay.open(obsKey);
    // Should land anchored on L1 of the owning Area!
    assert.equal(engine.getViewport().zoomLevel, 1);

    // Drill into L2 project
    const projCard = document.querySelector<HTMLElement>("[data-project-open]");
    assert.ok(projCard);
    projCard.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(engine.getViewport().zoomLevel, 2);

    // Open L3 on the committed Plan A advancement and click "写入 Logseq TODO"
    const l3Trigger = document.querySelector<HTMLElement>("[data-l3-open]");
    assert.ok(l3Trigger);
    l3Trigger.click();
    await new Promise((r) => setTimeout(r, 20));
    const promoteBtn = document.querySelector<HTMLButtonElement>("[data-promote-adv]");
    assert.ok(promoteBtn);
    promoteBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(promoted, ["灰度验证 Top 3 规则"]);
    assert.ok(notices.some((n) => n.includes("已写入 Logseq TODO")));

    // Click "回到 Logseq 原文现场" closes overlay and navigates
    const openWorkBtn = document.querySelector<HTMLButtonElement>("[data-l3-open-work]");
    assert.ok(openWorkBtn);
    openWorkBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(opened, ["核心告警降噪升级"]);
    assert.equal(onlineOverlay.isOpen, false);

    onlineOverlay.dispose();
  } finally {
    restore();
  }
});

test("Stage 3-tab switcher (Season/Week/Today), gentle friction, and Logseq QuietFocusCapsule work cleanly with zero emoji", async () => {
  const restore = installDom();
  const catalog = makeCatalog();
  const engine = new StageEngine();
  const timeEngine = new TimeEngine();
  const navigated: string[] = [];
  const notices: string[] = [];
  const lifecycleEvents: string[] = [];
  let openedStageCount = 0;

  const buildSnap = (now = Date.now()): StageSnapshot =>
    engine.buildSnapshot([catalog], [], now, undefined, undefined, timeEngine.buildSnapshot(now));

  try {
    const capsule = new QuietFocusCapsule({
      fetchSnapshot: async () => buildSnap(),
      dispatch: async (action) => {
        if (action.type === "time") timeEngine.applyAction(action.action, Date.now());
        else engine.applyUserAction(action, { catalog: [catalog], inbox: [], now: Date.now() });
        return buildSnap();
      },
      onOpenStage: () => { openedStageCount++; },
      onNavigateWork: async (session) => { navigated.push(session.title); },
      onEnterFocusMode: (session) => { lifecycleEvents.push(`enter:${session.title}`); },
      onZenModeChange: (enabled) => { lifecycleEvents.push(`zen:${enabled}`); },
      onExitFocusMode: (prev) => { lifecycleEvents.push(`exit:${prev?.title ?? ""}`); },
      notify: (m) => { notices.push(m); },
    });

    const overlay = new GlobalStageOverlay({
      remote: {
        stageState: async () => buildSnap(),
        stageAction: async (action) => {
          if (action.type === "time") timeEngine.applyAction(action.action, Date.now());
          else engine.applyUserAction(action, { catalog: [catalog], inbox: [], now: Date.now() });
          return { snapshot: buildSnap(), archivedInboxIds: [] };
        },
        stageAnchor: async (key) => {
          engine.anchorFromWorkKey(key, "logseq");
          return buildSnap();
        },
      },
      readLocalCatalog: async () => catalog,
      openProject: async () => undefined,
      openFocusWork: async (session) => { navigated.push(session.title); },
      onSnapshot: (snap) => capsule.syncFromSnapshot(snap),
      promoteTodo: async () => undefined,
      openExternalUrl: async () => undefined,
      notify: (m) => { notices.push(m); },
    });

    // 1. Open Stage and switch to "本周容器" then "今日容器"
    await overlay.open();
    const weekTab = document.querySelector<HTMLButtonElement>('[data-tcs-tab="week"]');
    assert.ok(weekTab);
    weekTab.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.match(document.body.textContent ?? "", /本周推进块/);
    assert.doesNotMatch(document.body.textContent ?? "", /[\p{Extended_Pictographic}\u2190-\u21ff]/u);

    const todayTab = document.querySelector<HTMLButtonElement>('[data-tcs-tab="today"]');
    assert.ok(todayTab);
    todayTab.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.match(document.body.textContent ?? "", /上午 · 深潜/);
    assert.match(document.body.textContent ?? "", /下午 · 推进/);
    assert.match(document.body.textContent ?? "", /晚上 · 轻放/);
    assert.match(document.body.textContent ?? "", /允许留白/);

    // 2. Place 1st morning item, then verify Gentle Friction appears when attempting a 2nd morning item
    timeEngine.placeDayItem({
      title: "完成核心告警降噪闭环",
      slotId: "morning",
      workRef: catalog.works[0]!.workRef,
    });
    await overlay.open();
    const morningForm = document.querySelector<HTMLFormElement>('[data-slot-add-form="morning"]')!;
    const morningInput = morningForm.querySelector<HTMLInputElement>('input[name="title"]')!;
    morningInput.value = "临时塞进来的第二件事";
    morningForm.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 20));
    assert.match(document.body.textContent ?? "", /替换当前/);
    assert.match(document.body.textContent ?? "", /顺延到 \d+ 月 \d+ 日（周.）上午/);

    // 3. Click "开始专注" -> closes overlay, navigates Logseq work, and shows QuietFocusCapsule!
    const startFocusBtn = document.querySelector<HTMLButtonElement>("[data-day-focus]")!;
    assert.ok(startFocusBtn);
    startFocusBtn.click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(overlay.isOpen, false);
    assert.ok(navigated.includes("完成核心告警降噪闭环"));

    const capsuleEl = document.querySelector<HTMLElement>(".tcs-lsq-focus-bar");
    assert.ok(capsuleEl, "QuietFocusCapsule should mount when focus is active");
    assert.doesNotMatch(capsuleEl.textContent ?? "", /[\p{Extended_Pictographic}\u2190-\u21ff]/u);
    assert.doesNotMatch(capsuleEl.textContent ?? "", /已进行 \d+m/, "Running focus ribbon hides constant ticking minutes");
    assert.ok(capsuleEl.querySelector("[data-fc-paragraph]"), "Running focus ribbon exposes 逐段聚焦 toggle slot");
    assert.ok(capsuleEl.querySelector("[data-fc-breathe]"), "Running focus ribbon exposes 抬头换气");
    assert.ok(capsuleEl.querySelector("[data-fc-pause]"), "Running focus ribbon exposes 暂停");
    assert.ok(capsuleEl.querySelector("[data-fc-zoom]"), "Running focus ribbon exposes 日程");

    // Verify titlebar clickability CSS (-webkit-app-region: no-drag), no transform containing-block bug, and Zen mode
    const capsuleStyleText = document.getElementById("tcs-lsq-focus-style")?.textContent ?? "";
    assert.match(capsuleStyleText, /-webkit-app-region:\s*no-drag/);
    assert.match(capsuleStyleText, /pointer-events:\s*auto/);
    assert.doesNotMatch(capsuleStyleText, /translateX\(-50%\)/, "Parent bar must not use transform: translateX(-50%)");
    assert.match(capsuleStyleText, /right:\s*28px;\s*bottom:\s*68px;/, "10-Second Slip must dock cleanly at bottom-right");
    assert.equal(document.body.classList.contains("tc-focus-zen"), true, "Zen class should activate on running focus");
    assert.ok(lifecycleEvents.includes("enter:完成核心告警降噪闭环"));

    // Open 抬头换气 10-Second Slip -> quietly shows elapsed focus minutes and returns to anchor
    capsuleEl.querySelector<HTMLButtonElement>("[data-fc-breathe]")!.click();
    await new Promise((r) => setTimeout(r, 20));
    const breatheSlip = document.querySelector<HTMLElement>(".tcs-lsq-focus-slip");
    assert.ok(breatheSlip, "抬头换气 slip should open at bottom-right");
    assert.match(breatheSlip.textContent ?? "", /已专注 \d+ 分钟/);
    breatheSlip.querySelector<HTMLButtonElement>("[data-fc-return]")!.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(document.querySelector(".tcs-lsq-focus-slip"), null);

    // Open 暂停 · 留一句停点 slip -> Enter/submit pauses session with stopNote and lifts Zen dimming
    capsuleEl.querySelector<HTMLButtonElement>("[data-fc-pause]")!.click();
    await new Promise((r) => setTimeout(r, 20));
    const stopInput = document.querySelector<HTMLInputElement>("[data-fc-stop-input]")!;
    assert.ok(stopInput);
    stopInput.value = "已写完核心验证，明日继续收尾";
    const pauseForm = document.querySelector<HTMLFormElement>("[data-fc-pause-form]")!;
    pauseForm.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(document.body.classList.contains("tc-focus-zen"), false, "Pause lifts Zen dimming cleanly");
    assert.equal(timeEngine.buildSnapshot().activeFocus?.status, "paused");
    assert.equal(timeEngine.buildSnapshot().activeFocus?.stopNote, "已写完核心验证，明日继续收尾");

    // Resume restores Zen dimming cleanly
    capsuleEl.querySelector<HTMLButtonElement>("[data-fc-resume]")!.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(document.body.classList.contains("tc-focus-zen"), true);

    // Verify exact 28m count-up formatting helpers
    const sampleSession = {
      id: "f-1",
      title: "架构梳理",
      slotId: "morning" as const,
      roleLabel: "主线",
      date: "2026-11-21",
      status: "running" as const,
      startedAt: 0,
      resumedAt: 1000,
      accumulatedSeconds: 28 * 60,
    };
    assert.equal(elapsedFocusMinutes(sampleSession, 1000), 28);
    assert.equal(formatFocusStatusLine(sampleSession, 1000), "上午 · 主线：架构梳理 · 已进行 28m");

    // 4. 日程 button on capsule opens Stage
    capsuleEl.querySelector<HTMLButtonElement>("[data-fc-zoom]")!.click();
    assert.equal(openedStageCount, 1);

    // 5. Pause via 先走 -> click 结束专注 removes capsule, lifts Zen class, restores scene, and keeps stopNote
    capsuleEl.querySelector<HTMLButtonElement>("[data-fc-pause]")!.click();
    await new Promise((r) => setTimeout(r, 20));
    document.querySelector<HTMLButtonElement>("[data-fc-leave]")!.click();
    await new Promise((r) => setTimeout(r, 20));
    capsuleEl.querySelector<HTMLButtonElement>("[data-fc-finish]")!.click();
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(document.querySelector(".tcs-lsq-focus-bar"), null);
    assert.equal(document.body.classList.contains("tc-focus-zen"), false);
    assert.ok(lifecycleEvents.includes("exit:完成核心告警降噪闭环"));
    assert.equal(timeEngine.buildSnapshot().recentFocusRecords[0]!.stopNote, "已写完核心验证，明日继续收尾");

    capsule.dispose();
    overlay.dispose();
  } finally {
    restore();
  }
});

test("Stage overlay supports direct zero-copy DSH jump across Area/Project/Nested Child and cross-area secondary projection", async () => {
  const restore = installDom();
  const now = Date.now();
  const gId = "graph:/para-dsh";
  const catalog: CatalogSnapshot = {
    schemaVersion: 1,
    graphId: gId,
    graphName: "MainGraph",
    refreshedAt: now,
    works: [
      {
        workRef: { kind: "logseq", graphId: gId, rootUuid: "pg-area-ops", sourceKind: "page" },
        title: "Area/运维能力",
        objectType: "Area",
        location: "MainGraph / Area/运维能力",
        updatedAt: now - 1000,
        lifecycleState: "active",
      },
      {
        workRef: { kind: "logseq", graphId: gId, rootUuid: "pg-area-ai", sourceKind: "page" },
        title: "Area/AI 自动化能力",
        objectType: "Area",
        location: "MainGraph / Area/AI 自动化能力",
        updatedAt: now - 2000,
        lifecycleState: "active",
      },
      {
        workRef: { kind: "logseq", graphId: gId, rootUuid: "pg-agent", sourceKind: "page" },
        title: "任务-运维智能体开发",
        objectType: "Project",
        location: "MainGraph / 任务-运维智能体开发",
        directory: "/tmp/work-agent",
        updatedAt: now - 500,
        parentAreas: ["Area/运维能力", "Area/AI 自动化能力"],
        lifecycleState: "active",
      },
      {
        workRef: { kind: "logseq", graphId: gId, rootUuid: "blk-sub-1", sourceKind: "block" },
        title: "Dify + Zabbix 同步联调",
        objectType: "事务",
        location: "MainGraph / 任务-运维智能体开发 / **[推进结构]** / **[阶段]** 联调验证",
        updatedAt: now - 100,
        parentAreas: ["Area/运维能力"],
      },
    ],
  };

  const engine = new StageEngine();
  const draft = engine.proposeAreas({ agent: "user", catalog: [catalog] }, now);
  engine.resolveProposals([{ proposalId: draft.id, action: "accept" }], now);

  const dshOpened: string[] = [];
  const discussed: string[] = [];

  try {
    const overlay = new GlobalStageOverlay({
      remote: {
        stageState: async () => engine.buildSnapshot([catalog], [], now),
        stageAction: async (action) => {
          const r = engine.applyUserAction(action, { catalog: [catalog], inbox: [], now });
          return { snapshot: engine.buildSnapshot([catalog], [], now), archivedInboxIds: r.archivedInboxIds };
        },
        stageAnchor: async () => engine.buildSnapshot([catalog], [], now),
      },
      readLocalCatalog: async () => catalog,
      openProject: async () => undefined,
      openInDsh: async (target) => { dshOpened.push(target.title); },
      openTargetInLogseq: async () => undefined,
      discussInDsh: async (summary) => { discussed.push(summary); },
      promoteTodo: async () => undefined,
      openExternalUrl: async () => undefined,
      notify: () => undefined,
    });

    await overlay.open();

    // Top bar discuss button dispatches directly to DSH without clipboard copy
    const discussBtn = document.querySelector<HTMLButtonElement>("[data-tcs-discuss]")!;
    assert.match(discussBtn.textContent ?? "", /在 DSH 讨论/);
    discussBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(discussed.length, 1);

    // Drill into Area 运维能力 (L1) -> open Area directly in DSH & click secondary chip to jump to AI 自动化能力
    const opsCard = Array.from(document.querySelectorAll<HTMLElement>("[data-area-open]")).find((el) =>
      (el.textContent ?? "").includes("运维能力"),
    )!;
    opsCard.click();
    await new Promise((r) => setTimeout(r, 20));
    document.querySelector<HTMLButtonElement>("[data-open-dsh-area]")!.click();
    document.querySelector<HTMLButtonElement>("[data-open-dsh-proj]")!.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(dshOpened, ["Area/运维能力", "任务-运维智能体开发"]);

    // Click secondary Area pill -> lands in AI 自动化能力 L1 with cross-area projection card
    document.querySelector<HTMLButtonElement>("[data-sec-area-open]")!.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.match(document.body.textContent ?? "", /跨领域关联/);
    assert.match(document.body.textContent ?? "", /主归：运维能力/);

    // Click cross-area card -> enters same Project L2 with nested child branch and clean subtitle!
    document.querySelector<HTMLElement>(".tcs-cross-card")!.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.match(document.body.textContent ?? "", /原生嵌套子对象（1）/);
    assert.match(document.body.textContent ?? "", /Dify \+ Zabbix 同步联调/);
    assert.match(document.body.textContent ?? "", /联调验证/);
    assert.doesNotMatch(document.body.textContent ?? "", /MainGraph \/ 任务-运维智能体开发 \/ \*\*\[推进结构\]\*\*/);

    // Click nested child "在 DSH 打开" directly opens child work in DSH!
    document.querySelector<HTMLButtonElement>("[data-open-dsh-child]")!.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(dshOpened.at(-1), "Dify + Zabbix 同步联调");

    overlay.dispose();
  } finally {
    restore();
  }
});

test("Restart Flip-Card Deck supports 2-slide/3-slide compression, Space/Arrow/Esc keyboard nav, start focus, and legitimate exit", async () => {
  const restore = installDom();
  const DAY_MS = 86_400_000;
  const now = Date.now();
  const staleCatalog: CatalogSnapshot = {
    schemaVersion: 1,
    graphId: "graph:/lsq-test",
    graphName: "Test Graph",
    refreshedAt: now,
    works: [
      {
        workRef: { kind: "logseq", graphId: "graph:/lsq-test", rootUuid: "blk-stale-1", sourceKind: "block" },
        title: "沉睡九天的架构重整",
        objectType: "Project",
        location: "系统演进 / 架构",
        updatedAt: now - 9 * DAY_MS,
      },
    ],
  };
  const staleKey = workKey(staleCatalog.works[0]!.workRef);
  const engine = new StageEngine();
  const draft = engine.proposeAreas({
    agent: "codex",
    catalog: [staleCatalog],
    areas: [{ name: "系统演进", workKeys: [staleKey], focusRole: "main", quarterGoal: "完成架构解耦" }],
  });
  engine.resolveProposals([{ proposalId: draft.id, action: "accept" }], now - 9 * DAY_MS);

  // Workbench untouched for 5 days with zero external changes -> 2-slide compressed workbench-gap deck!
  const timeEngine = new TimeEngine(
    parseTimeRegistry(
      {
        schemaVersion: 1,
        weekMoves: [],
        dayItems: [],
        activeFocus: null,
        focusHistory: [],
        footprintCalendarEnabled: false,
        footprintCalendarName: "Task Copilot 足迹",
        lastWorkbenchActiveAt: now - 5 * DAY_MS,
        updatedAt: now - 5 * DAY_MS,
      },
      now,
    ),
    now,
  );

  const navigated: string[] = [];
  const buildSnap = (): StageSnapshot =>
    engine.buildSnapshot([staleCatalog], [], now, undefined, undefined, timeEngine.buildSnapshot(now));

  try {
    const overlay = new GlobalStageOverlay({
      remote: {
        stageState: async () => buildSnap(),
        stageAction: async (action) => {
          if (action.type === "time") timeEngine.applyAction(action.action, now);
          else engine.applyUserAction(action, { catalog: [staleCatalog], inbox: [], now });
          return { snapshot: buildSnap(), archivedInboxIds: [] };
        },
        stageAnchor: async (key) => {
          engine.anchorFromWorkKey(key, "logseq", now);
          return buildSnap();
        },
      },
      readLocalCatalog: async () => staleCatalog,
      openProject: async () => undefined,
      openFocusWork: async (session) => { navigated.push(session.title); },
      promoteTodo: async () => undefined,
      openExternalUrl: async () => undefined,
      notify: () => undefined,
    });

    // 1. A gap offers (but must not force) a two-slide deck.
    await overlay.open();
    assert.equal(document.querySelector(".tcs-restart-card"), null);
    assert.equal(timeEngine.buildSnapshot(now).activeFocus, null);
    const changes = document.querySelector<HTMLButtonElement>("[data-open-changes]");
    assert.ok(changes, "The changes remain available on demand");
    changes.click();
    const card1 = document.querySelector<HTMLElement>(".tcs-restart-card");
    assert.ok(card1, "Workbench >3d gap should open Restart Flip-Card");
    assert.equal(card1.dataset.restartKind, "workbench-gap");
    assert.equal(document.querySelector("[data-restart-counter]")?.textContent, "1 / 2");
    assert.doesNotMatch(card1.textContent ?? "", /[\p{Extended_Pictographic}\u2190-\u21ff]/u);

    // Space advances to slide 2 / 2
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }));
    assert.equal(document.querySelector("[data-restart-counter]")?.textContent, "2 / 2");
    assert.match(document.querySelector(".tcs-restart-card")?.textContent ?? "", /进入现场，开始专注/);

    // ArrowLeft steps back to 1 / 2
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    assert.equal(document.querySelector("[data-restart-counter]")?.textContent, "1 / 2");

    // Esc skips restart deck WITHOUT closing the Stage overlay!
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(document.querySelector(".tcs-restart-card"), null);
    assert.equal(overlay.isOpen, true, "Esc should only dismiss the restart deck, not close the whole Stage");
    assert.equal(timeEngine.buildSnapshot(now).restartDismissedToday, true);

    // 2. Stale project details are also opt-in, not a mandatory prelude to writing.
    const areaId = engine.getRegistry().areas[0]!.id;
    engine.setViewport({ zoomLevel: 2, areaId, projectWorkKey: staleKey });
    await overlay.open();
    assert.equal(document.querySelector(".tcs-restart-card"), null);
    assert.equal(timeEngine.buildSnapshot(now).activeFocus, null);
    const inspect = document.querySelector<HTMLButtonElement>("[data-l2-restart]");
    assert.ok(inspect);
    inspect.click();
    const workCard = document.querySelector<HTMLElement>(".tcs-restart-card");
    assert.ok(workCard, "Stale >7d project should open work-resume flip-card");
    assert.equal(workCard.dataset.restartKind, "work-resume");
    assert.equal(document.querySelector("[data-restart-counter]")?.textContent, "1 / 2");
    assert.match(workCard.textContent ?? "", /沉睡九天的架构重整/);

    // ArrowRight to final slide -> test "进入现场，开始专注"
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    const startBtn = document.querySelector<HTMLButtonElement>("[data-restart-start]");
    assert.ok(startBtn);
    startBtn.click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(overlay.isOpen, false, "Starting focus from restart card closes overlay");
    assert.ok(navigated.includes("沉睡九天的架构重整"));
    assert.equal(timeEngine.buildSnapshot(now).activeFocus?.title, "沉睡九天的架构重整");

    // 3. Re-open L2 and click explicit "久别重启" button -> test legitimate exit "不再重要 · 移入搁置"
    await overlay.open();
    const reopenRestart = document.querySelector<HTMLButtonElement>("[data-l2-restart]");
    assert.ok(reopenRestart, "L2 stale project should offer manual 久别重启 trigger");
    reopenRestart.click();
    window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    const parkExitBtn = document.querySelector<HTMLButtonElement>('[data-restart-exit="parked"]');
    assert.ok(parkExitBtn);
    parkExitBtn.click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(engine.getRegistry().areas[0]!.focusRole, "parked");

    overlay.dispose();
  } finally {
    restore();
  }
});

test("Slice 1 paper schedule syncs host dark theme, stabilizes render signature, and supports Tomorrow planning", async () => {
  const restore = installDom();
  const catalog = makeCatalog();
  const engine = new StageEngine();
  const timeEngine = new TimeEngine();
  document.documentElement.dataset.wbTheme = "dark";

  const buildSnap = (checkedAt = 1000): StageSnapshot =>
    engine.buildSnapshot(
      [catalog],
      [],
      checkedAt + 500,
      undefined,
      undefined,
      timeEngine.buildSnapshot(Date.now(), [], {
        status: "ok",
        eventCount: 0,
        footprintCalendarName: "Task Copilot 足迹",
        footprintCalendarEnabled: false,
        checkedAt,
      }),
    );

  try {
    // 1. stageRenderSignature ignores volatile generatedAt / checkedAt timestamps
    const s1 = buildSnap(1000);
    const s2 = buildSnap(9000);
    assert.equal(stageRenderSignature(s1), stageRenderSignature(s2));

    const overlay = new GlobalStageOverlay({
      remote: {
        stageState: async () => buildSnap(),
        stageAction: async (action) => {
          if (action.type === "time") timeEngine.applyAction(action.action, Date.now());
          else engine.applyUserAction(action, { catalog: [catalog], inbox: [], now: Date.now() });
          return { snapshot: buildSnap(), archivedInboxIds: [] };
        },
        stageAnchor: async () => buildSnap(),
      },
      readLocalCatalog: async () => catalog,
      openProject: async () => undefined,
      promoteTodo: async () => undefined,
      openExternalUrl: async () => undefined,
      notify: () => undefined,
    });

    await overlay.open();
    const rootEl = document.querySelector<HTMLElement>(".tcs-root")!;
    assert.equal(rootEl.dataset.theme, "dark", "Stage root should honor host data-wb-theme=dark");

    // Toggle surface manually to light paper
    document.querySelector<HTMLButtonElement>("[data-tcs-surface-toggle]")!.click();
    assert.equal(rootEl.dataset.theme, "light");

    // Switch to Week -> add week move -> switch to Today -> switch to Tomorrow planning
    document.querySelector<HTMLButtonElement>('[data-tcs-tab="week"]')!.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(rootEl.dataset.activeTab, "week");
    assert.ok(document.querySelector(".tcs-week-strip"), "Week view renders 7-day hairline strip");
    assert.ok(document.querySelector(".tcs-cap-dots"), "Week view renders capacity dots");

    timeEngine.addWeekMove({ title: "准备周五联调压测" });
    document.querySelector<HTMLButtonElement>('[data-tcs-tab="today"]')!.click();
    await new Promise((r) => setTimeout(r, 20));

    // Switch to 明日 · 前晚构思
    document.querySelector<HTMLButtonElement>('[data-day-mode="tomorrow"]')!.click();
    assert.match(document.body.textContent ?? "", /本周推进块 · 可排入明日/);
    assert.doesNotMatch(document.body.textContent ?? "", /[\p{Extended_Pictographic}\u2190-\u21ff]/u);

    // Place week move into tomorrow morning slot
    const placeTmrBtn = document.querySelector<HTMLButtonElement>('[data-week-to-tomorrow$="|morning"]')!;
    assert.ok(placeTmrBtn);
    placeTmrBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(timeEngine.buildSnapshot().tomorrowSlots[0]!.items[0]?.title, "准备周五联调压测");

    // Move tomorrow item to today
    const moveTodayBtn = document.querySelector<HTMLButtonElement>("[data-day-move-today]")!;
    assert.ok(moveTodayBtn);
    moveTodayBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(timeEngine.buildSnapshot().todaySlots[0]!.items[0]?.title, "准备周五联调压测");

    // Background polling must defer repaint while user is focused in an inline input and flush on blur
    overlay.dispose();
    const mountHost = document.createElement("div");
    document.body.appendChild(mountHost);
    const mounted = mountSharedStageView(mountHost, {
      source: "logseq",
      dispatch: async () => buildSnap(),
      onOpenWork: async () => undefined,
      onPromoteTodo: async () => undefined,
      onOpenStandalone: () => undefined,
    });
    engine.applyUserAction({ type: "set-viewport", source: "logseq", viewport: { activeTab: "today" } }, { catalog: [catalog], inbox: [], now: Date.now() });
    mounted.update(buildSnap(11000));
    const morningInput = mountHost.querySelector<HTMLInputElement>('[data-slot-add-form="morning"] input[name="title"]')!;
    assert.ok(morningInput);
    morningInput.focus();
    morningInput.value = "正在输入未提交草稿";

    // Mutate snapshot in background and deliver via update() (same path as 2.4s poll)
    timeEngine.placeDayItem({ slotId: "afternoon", title: "后台轮询新增日程" });
    engine.touchVersion();
    mounted.update(buildSnap(14000));
    assert.equal(document.activeElement, morningInput, "Focus must stay on inline input during background poll");
    assert.equal(morningInput.value, "正在输入未提交草稿");
    assert.ok(mountHost.contains(morningInput), "Inline input DOM node must not be replaced while focused");
    assert.doesNotMatch(mountHost.textContent ?? "", /后台轮询新增日程/, "Background snapshot must be deferred until focusout");

    // Leaving input flushes the queued snapshot immediately
    morningInput.blur();
    morningInput.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 20));
    assert.match(mountHost.textContent ?? "", /后台轮询新增日程/, "Deferred background snapshot must flush on focusout");

    mounted.dispose();
    mountHost.remove();
  } finally {
    delete document.documentElement.dataset.wbTheme;
    restore();
  }
});

test("Phase 2 focus slip supports sweep check-off, controlled stop callback, dashed draft, and block beacon re-anchoring", async () => {
  const restore = installDom();
  const now = Date.now();
  const gId = "graph:/phase2";
  const catalog: CatalogSnapshot = {
    schemaVersion: 1,
    graphId: gId,
    graphName: "Phase2",
    refreshedAt: now,
    works: [
      {
        workRef: { kind: "logseq", graphId: gId, rootUuid: "blk-work-9", sourceKind: "block" },
        title: "排查回调超时与重连",
        objectType: "Project",
        location: "Phase2 / 排查回调超时与重连",
        updatedAt: now - 1000,
        lifecycleState: "active",
      },
    ],
  };

  const engine = new StageEngine();
  const timeEngine = new TimeEngine();
  let inboxItems = [
    {
      id: "sw-1",
      text: "回一下测试群权限消息",
      status: "open" as const,
      createdAt: now - 60_000,
      updatedAt: now - 60_000,
      sourceType: "ios-shortcut" as const,
      sourceLabel: "iPhone 随口记",
    },
  ];
  const buildSnap = () =>
    engine.buildSnapshot([catalog], inboxItems, now, undefined, undefined, timeEngine.buildSnapshot(now));

  const savedStops: Array<{ note: string; anchor?: string }> = [];
  const returnedAnchors: string[] = [];
  const editedUuids: string[] = [];

  try {
    // 1. Test parseControlledStopBlock + captureEditingAnchorFromDoc + jumpToBlockWithBeacon (with IME guard)
    const parsedStop = parseControlledStopBlock({
      uuid: "stop-blk-1",
      content: "上次停点 · 先补空字段回滚\ntc-stop-anchor:: blk-line-7",
    });
    assert.deepEqual(parsedStop, {
      uuid: "stop-blk-1",
      text: "先补空字段回滚",
      anchor: "blk-line-7",
    });

    const blockWrap = document.createElement("div");
    blockWrap.className = "ls-block";
    blockWrap.setAttribute("blockid", "blk-line-7");
    blockWrap.innerHTML = `<div class="editor-wrapper"><textarea>正在写回滚校验逻辑</textarea></div>`;
    document.body.appendChild(blockWrap);
    const editorTa = blockWrap.querySelector<HTMLTextAreaElement>("textarea")!;
    editorTa.focus();
    editorTa.setSelectionRange(4, 4);
    const captured = captureEditingAnchorFromDoc(document);
    assert.equal(captured?.uuid, "blk-line-7");
    assert.equal(captured?.start, 4);

    // IME composing blocks jump safely
    const blockedByIme = await jumpToBlockWithBeacon(
      document,
      { uuid: "blk-line-7", start: 4 },
      async (a) => { editedUuids.push(a.uuid); },
      { isComposing: () => true, maxWaitMs: 60, stepMs: 10 },
    );
    assert.equal(blockedByIme, false);
    assert.equal(editedUuids.length, 0);

    // Late-mounted block found within <= 600ms poll triggers editBlock + .tc-beacon
    setTimeout(() => {
      const late = document.createElement("div");
      late.className = "ls-block";
      late.setAttribute("blockid", "blk-late-88");
      document.body.appendChild(late);
    }, 30);
    const jumped = await jumpToBlockWithBeacon(
      document,
      { uuid: "blk-late-88" },
      async (a) => { editedUuids.push(a.uuid); },
      { maxWaitMs: 400, stepMs: 15 },
    );
    assert.equal(jumped, true);
    assert.deepEqual(editedUuids, ["blk-late-88"]);
    assert.equal(
      document.querySelector('.ls-block[blockid="blk-late-88"]')?.classList.contains("tc-beacon"),
      true,
      "Target block should receive soft 1.5s .tc-beacon class",
    );

    // 2. Test QuietFocusCapsule idle = zero DOM, active = breathe sweep + pause stop + leave draft
    const capsule = new QuietFocusCapsule({
      fetchSnapshot: async () => buildSnap(),
      dispatch: async (action) => {
        if (action.type === "time") {
          timeEngine.applyAction(action.action, now);
          engine.touchVersion();
        } else if (action.type === "sweep-complete") {
          inboxItems = inboxItems.filter((i) => i.id !== action.inboxId);
          engine.touchVersion();
        }
        return buildSnap();
      },
      onOpenStage: () => undefined,
      onNavigateWork: async () => true,
      onCaptureAnchor: () => ({ uuid: "blk-line-7", start: 4 }),
      onReturnToAnchor: (anchor) => {
        if (anchor?.uuid) returnedAnchors.push(anchor.uuid);
      },
      onSaveStop: (_session, stopNote, anchor) => {
        savedStops.push({ note: stopNote, ...(anchor?.uuid ? { anchor: anchor.uuid } : {}) });
      },
      onReadAnchorDraft: async () => "正在写回滚校验逻辑",
      notify: () => undefined,
    });

    // No active focus -> zero DOM injected on ordinary Logseq pages
    capsule.syncFromSnapshot(buildSnap());
    assert.equal(document.querySelector(".tcs-lsq-focus-bar"), null);

    // Start focus -> open 抬头换气 -> 1-click 划掉 sweep -> 回到刚写的那行
    timeEngine.startFocus({ title: "排查回调超时与重连", slotId: "morning", workRef: catalog.works[0]!.workRef }, now);
    engine.touchVersion();
    capsule.syncFromSnapshot(buildSnap());

    document.querySelector<HTMLButtonElement>("[data-fc-breathe]")!.click();
    await new Promise((r) => setTimeout(r, 20));
    const breath = document.querySelector<HTMLElement>(".tcs-lsq-focus-slip")!;
    assert.doesNotMatch(breath.textContent ?? "", /今日小尾巴|回一下测试群权限消息/);
    assert.equal(breath.querySelector("[data-fc-sweep-done]"), null, "rest first, not an automatic feed");
    breath.querySelector<HTMLButtonElement>("[data-fc-peek]")!.click();
    const sweepBtn = document.querySelector<HTMLButtonElement>('[data-fc-sweep-done="sw-1"]')!;
    assert.ok(sweepBtn, "explicit 看一件 should expose the single check-off action");
    assert.equal(document.querySelectorAll("[data-fc-sweep-done]").length, 1);
    sweepBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(inboxItems.length, 0);

    document.querySelector<HTMLButtonElement>("[data-fc-return]")!.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(returnedAnchors, ["blk-line-7"]);

    // Click 暂停 -> click 先走 -> pauses immediately and loads 1px dashed draft for 补记停点
    document.querySelector<HTMLButtonElement>("[data-fc-pause]")!.click();
    await new Promise((r) => setTimeout(r, 20));
    document.querySelector<HTMLButtonElement>("[data-fc-leave]")!.click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(timeEngine.buildSnapshot(now).activeFocus?.status, "paused");

    // Reopen 补记停点 -> click dashed draft -> submit saves stopNote to TimeHub + controlled stop block
    document.querySelector<HTMLButtonElement>("[data-fc-pause]")!.click();
    await new Promise((r) => setTimeout(r, 20));
    const draftBtn = document.querySelector<HTMLButtonElement>("[data-fc-use-draft]")!;
    assert.ok(draftBtn, "After 先走, dashed draft button should be offered");
    draftBtn.click();
    const pauseForm = document.querySelector<HTMLFormElement>("[data-fc-pause-form]")!;
    pauseForm.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(savedStops, [{ note: "正在写回滚校验逻辑", anchor: "blk-line-7" }]);

    capsule.dispose();
  } finally {
    restore();
  }
});

test("Phase 4 reflection room preserves 3-pocket state across 4-tab switches, keeps 100% user text, and renders pure-paper restart deck", async () => {
  const restore = installDom();
  const now = Date.now();
  const gId = "graph:/phase4";
  const catalog: CatalogSnapshot = {
    schemaVersion: 1,
    graphId: gId,
    graphName: "Phase4",
    refreshedAt: now,
    works: [
      {
        workRef: { kind: "logseq", graphId: gId, rootUuid: "blk-p4-1", sourceKind: "block" },
        title: "重构告警收敛策略",
        objectType: "Project",
        location: "Phase4 / 重构告警收敛策略",
        updatedAt: now - 10 * 86_400_000,
        lifecycleState: "active",
      },
    ],
  };

  const savedEveningNotes: string[] = [];
  const { dateKeyFromMs, reflectToday, growIdea } = await import("@task-copilot/stage-runtime");
  const date = dateKeyFromMs(now);
  const engine = new StageEngine();
  const time = new TimeEngine();
  let ideas: ReturnType<typeof growIdea> = [];
  let projectReads = 0;
  const snap = () => engine.buildSnapshot([catalog], [], now, undefined, undefined, time.buildSnapshot(now), {
    reflection: reflectToday({
      date, graphId: gId, ideas,
      journal: { graphId: gId, blocks: [{ blockUuid: "j-blk-1", text: "上午核对完灰度回滚边界", at: now }] },
    }),
  });
  const overlay = new GlobalStageOverlay({
    remote: {
      stageState: async () => snap(),
      stageAnchor: async () => snap(),
      stageAction: async (action) => {
        if (action.type === "append-idea-note") {
          ideas = growIdea(ideas, { date, id: action.entryId, text: action.text });
          engine.touchVersion();
        } else {
          engine.applyUserAction(action, { catalog: [catalog], inbox: [], now });
        }
        return { snapshot: snap(), archivedInboxIds: [] };
      },
    },
    readProjectFreeNotes: async (scope) => {
      assert.deepEqual(scope, { date, graphId: gId });
      projectReads++;
      return [{ blockUuid: "project-note", text: "备机先演练", at: now, title: "降噪" }];
    },
    readLocalCatalog: async () => catalog,
    openProject: async () => undefined,
    promoteTodo: async () => undefined,
    openExternalUrl: async () => undefined,
    readLocalTodayJournal: async () => ({
      graphId: gId,
      date,
      blocks: [{ blockUuid: "j-blk-1", text: "上午核对完灰度回滚边界", at: now - 3600_000 }],
    }),
    saveLocalEveningNote: async (input) => {
      savedEveningNotes.push(input.text);
    },
    notify: () => undefined,
  });

  try {
    await overlay.open();
    const inboxPane = document.querySelector<HTMLElement>("[data-tcs-inbox-pane]")!;
    const inboxToggle = document.querySelector<HTMLButtonElement>("[data-tcs-toggle-inbox]")!;
    assert.equal(inboxPane.classList.contains("is-collapsed"), true, "3-pocket starts collapsed");
    inboxToggle.click();
    assert.equal(inboxPane.classList.contains("is-collapsed"), false, "manually expanded");

    // 1. Switch into 回望室 -> temporarily collapses 3-pocket and hides season-only controls
    document.querySelector<HTMLButtonElement>('[data-tcs-tab="reflect"]')!.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(document.querySelector<HTMLElement>(".tcs-root")!.dataset.activeTab, "reflect");
    assert.equal(inboxPane.classList.contains("is-collapsed"), true, "3-pocket auto-collapses in 回望室");
    assert.equal(inboxToggle.style.display, "none");
    assert.equal(document.querySelector<HTMLElement>("[data-tcs-coldstart]")!.style.display, "none");
    assert.doesNotMatch(document.body.textContent ?? "", /[\p{Extended_Pictographic}\u2190-\u21ff]/u);

    // 2. Test 顺着写 companion highlight, 1-sentence question toggle, verbatim journal save, and growing ideas
    assert.equal(document.querySelector("[data-rf-trace]"), null);
    assert.equal(document.querySelector("[data-rf-idea]"), null);
    assert.equal(projectReads, 0);
    document.querySelector<HTMLButtonElement>("[data-rf-reveal]")!.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(projectReads, 1);
    assert.ok(document.querySelector('[data-rf-follow="project:project-note"]'));
    const followBtn = document.querySelector<HTMLButtonElement>('[data-rf-follow="journal:j-blk-1"]')!;
    assert.ok(followBtn);
    followBtn.click();
    const editor = document.querySelector<HTMLTextAreaElement>(".tcs-reflection-editor")!;
    assert.equal(document.activeElement, editor);
    assert.equal(document.querySelector<HTMLElement>("[data-rf-companion]")!.hidden, false);

    // Optional 1-sentence question cycles and dismisses cleanly without persisting
    document.querySelector<HTMLButtonElement>("[data-rf-ask]")!.click();
    const qBox = document.querySelector<HTMLElement>("[data-rf-question]")!;
    assert.equal(qBox.hidden, false);
    const q1 = qBox.querySelector("span")!.textContent;
    document.querySelector<HTMLButtonElement>("[data-rf-next]")!.click();
    assert.notEqual(qBox.querySelector("span")!.textContent, q1);
    document.querySelector<HTMLButtonElement>("[data-rf-hide]")!.click();
    assert.equal(qBox.hidden, true);

    // Save verbatim evening journal text
    editor.value = "今天把回滚边界彻底看透了，明天上午只推这一件事。";
    const noteForm = document.querySelector<HTMLFormElement>("[data-rf-note]")!;
    noteForm.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(savedEveningNotes, ["今天把回滚边界彻底看透了，明天上午只推这一件事。"]);
    assert.equal(editor.value, "");

    // Keep growing ideas available but never as a second form on the writing surface.
    assert.equal(document.querySelector<HTMLElement>(".tcs-reflection-traces")!.hidden, true);
    document.querySelector<HTMLButtonElement>("[data-rf-reveal]")!.click();
    document.querySelector<HTMLButtonElement>("[data-rf-show-ideas]")!.click();
    const ideaForm = document.querySelector<HTMLFormElement>('[data-rf-idea=""]')!;
    const ideaInput = ideaForm.querySelector<HTMLInputElement>('input[name="idea"]')!;
    ideaInput.value = "也许可以把慢查询归因和告警收敛放在同一张时间轴";
    ideaForm.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 30));
    assert.match(document.querySelector<HTMLElement>("[data-rf-ideas]")!.textContent ?? "", /慢查询归因/);

    // 3. Switch back to 今日容器 -> restores prior expanded 3-pocket state
    document.querySelector<HTMLButtonElement>('[data-tcs-tab="today"]')!.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(inboxPane.classList.contains("is-collapsed"), false, "Expanded 3-pocket state restored");

    // 4. Manually collapse 3-pocket -> switch to 回望室 -> switch back to 本周容器 -> stays collapsed!
    inboxToggle.click();
    assert.equal(inboxPane.classList.contains("is-collapsed"), true);
    document.querySelector<HTMLButtonElement>('[data-tcs-tab="reflect"]')!.click();
    await new Promise((r) => setTimeout(r, 20));
    document.querySelector<HTMLButtonElement>('[data-tcs-tab="week"]')!.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(inboxPane.classList.contains("is-collapsed"), true, "Manually collapsed 3-pocket state preserved");

  } finally {
    overlay.dispose();
    restore();
  }
});
