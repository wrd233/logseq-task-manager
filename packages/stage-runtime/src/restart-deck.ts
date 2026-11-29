import { sameWorkRef, type WorkRef } from "@task-copilot/contracts";
import type { StageAreaNode, StageFocusRole, StageProjectNode, StageSnapshot } from "./types.ts";

export const WORKBENCH_GAP_RESTART_DAYS = 3;
export const WORK_RESUME_RESTART_DAYS = 7;

export type RestartDeckKind = "workbench-gap" | "work-resume";
export type RestartTone = "focus" | "risk";

export interface RestartLine {
  source: "user" | "record";
  meta?: string;
  fragments: Array<{ text: string; tone?: RestartTone }>;
}

export interface RestartSlide {
  index: number; // 1-based
  total: number; // 2 or 3
  kicker: string;
  heading: string;
  lines: string[]; // strictly <= 3 lines
  emphasis?: RestartLine[];
  directLinkLabel?: string;
}

export interface RestartDeck {
  id: string;
  kind: RestartDeckKind;
  title: string;
  gapDays: number;
  hasObjectiveChanges: boolean;
  areaId?: string | null;
  projectWorkKey?: string | null;
  workRef?: WorkRef | null;
  pageTitle?: string;
  lastBlockUuid?: string;
  focusRole?: StageFocusRole;
  suggestedActionTitle: string;
  primaryActionLabel: string;
  canSettleCarryover: boolean;
  exitAreaId?: string | null;
  exitAreaName?: string | null;
  slides: RestartSlide[];
}

interface RawRestartLine {
  text: string;
  source: "user" | "record";
  meta?: string;
  focus?: string;
  risk?: string;
}

function clampText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/gu, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1))}…`;
}

function trimPhrase(segment: string): string {
  const clean = segment.trim();
  if (clean.length <= 16) return clean;
  const cut = clean.slice(0, 16);
  const boundary =
    /[A-Za-z0-9]$/u.test(cut) && /^[A-Za-z0-9]/u.test(clean.slice(16))
      ? cut.replace(/\s*[A-Za-z0-9]+$/u, "").trim()
      : cut.trim();
  return boundary.length >= 2 ? boundary : cut.trim();
}

function extractPhrase(text: string, preferAction = false): string {
  const clean = clampText(text, 90);
  if (preferAction) {
    const cue = /(?:回来(?:直接)?|下一步|还差|卡在|先补|先修|先做|待补|需要)\s*([^，。；！？\n]{2,16})/u.exec(clean)?.[1];
    if (cue) return trimPhrase(cue);
  }
  const clauses = clean
    .split(/[，。；：、！？/—]+/u)
    .map((part) => part.trim())
    .filter((part) => part.length >= 2);
  if (clauses.length > 1) {
    return trimPhrase((preferAction ? clauses.at(-1) : clauses[0]) ?? clean);
  }
  return trimPhrase(clean);
}

function buildEmphasisLine(line: RawRestartLine, availableBudget: number): RestartLine {
  const candidates = [
    line.focus ? { text: line.focus, tone: "focus" as const } : null,
    line.risk ? { text: line.risk, tone: "risk" as const } : null,
  ]
    .flatMap((mark) => {
      if (!mark || !mark.text) return [];
      const pos = line.text.indexOf(mark.text);
      return pos < 0 ? [] : [{ ...mark, pos }];
    })
    .sort((a, b) => a.pos - b.pos);

  const fragments: RestartLine["fragments"] = [];
  let cursor = 0;
  let used = 0;
  for (const mark of candidates) {
    if (used >= availableBudget || mark.pos < cursor) continue;
    if (mark.pos > cursor) {
      fragments.push({ text: line.text.slice(cursor, mark.pos) });
    }
    fragments.push({ text: mark.text, tone: mark.tone });
    cursor = mark.pos + mark.text.length;
    used += 1;
  }
  if (cursor < line.text.length) {
    fragments.push({ text: line.text.slice(cursor) });
  }
  return {
    source: line.source,
    ...(line.meta ? { meta: line.meta } : {}),
    fragments: fragments.length > 0 ? fragments : [{ text: line.text }],
  };
}

function findLatestStopForProject(
  snapshot: StageSnapshot,
  project: StageProjectNode,
): { stopNote?: string; lastBlockUuid?: string } {
  const time = snapshot.time;
  if (!time) return {};

  for (const rec of time.recentFocusRecords) {
    if (rec.projectWorkKey === project.workKey || sameWorkRef(rec.workRef, project.workRef)) {
      if (rec.stopNote?.trim() || rec.lastBlockUuid) {
        return {
          ...(rec.stopNote?.trim() ? { stopNote: rec.stopNote.trim() } : {}),
          ...(rec.lastBlockUuid ? { lastBlockUuid: rec.lastBlockUuid } : {}),
        };
      }
    }
  }
  for (const slot of [...time.todaySlots, ...(time.tomorrowSlots ?? [])]) {
    for (const item of slot.items) {
      if (item.projectWorkKey === project.workKey || sameWorkRef(item.workRef ?? undefined, project.workRef)) {
        if (item.lastStopNote?.trim() || item.lastBlockUuid) {
          return {
            ...(item.lastStopNote?.trim() ? { stopNote: item.lastStopNote.trim() } : {}),
            ...(item.lastBlockUuid ? { lastBlockUuid: item.lastBlockUuid } : {}),
          };
        }
      }
    }
  }
  for (const move of time.weekMoves) {
    if (move.projectWorkKey === project.workKey) {
      if (move.lastStopNote?.trim() || move.lastBlockUuid) {
        return {
          ...(move.lastStopNote?.trim() ? { stopNote: move.lastStopNote.trim() } : {}),
          ...(move.lastBlockUuid ? { lastBlockUuid: move.lastBlockUuid } : {}),
        };
      }
    }
  }
  return {};
}

function finalizeSlides(
  rawSlides: Array<{ kicker: string; heading: string; lines: RawRestartLine[]; directLinkLabel?: string }>,
): RestartSlide[] {
  const total = rawSlides.length;
  return rawSlides.map((slide, idx) => {
    const valid = slide.lines.filter((line) => line.text.trim().length > 0).slice(0, 3);
    // Strict hard cap: at most 3 colored keyword fragments per slide
    let remaining = 3;
    const emphasis = valid.map((line) => {
      const built = buildEmphasisLine(line, remaining);
      remaining -= built.fragments.filter((f) => f.tone !== undefined).length;
      return built;
    });
    return {
      index: idx + 1,
      total,
      kicker: slide.kicker,
      heading: slide.heading,
      lines: valid.map((l) => l.text),
      emphasis,
      ...(slide.directLinkLabel ? { directLinkLabel: slide.directLinkLabel } : {}),
    };
  });
}

/**
 * Builds a 2–3 slide pure-paper restart deck for a single project/work untouched for >= 7 days.
 * Automatically compresses to 2 slides when zero objective changes happened since leaving.
 * Enforces <= 3 colored keywords per slide and 2px solid (user) vs 1px dashed (record) source lines.
 */
export function buildWorkRestartDeck(input: {
  project: StageProjectNode;
  area: StageAreaNode;
  snapshot: StageSnapshot;
  now?: number;
  force?: boolean;
}): RestartDeck | null {
  const { project, area, snapshot, force = false } = input;
  if (!force && project.recencyDays < WORK_RESUME_RESTART_DAYS) {
    return null;
  }

  const sinceMs = project.updatedAt;
  const { stopNote, lastBlockUuid } = findLatestStopForProject(snapshot, project);
  const activeAdvs = project.advancements.filter((a) => a.state === "active");
  const firstAdv = activeAdvs[0];

  // Slide 1: Last intent & stop point (<= 3 lines)
  const areaTitle = clampText(area.name, 28);
  const slide1Lines: RawRestartLine[] = [
    {
      text: `所属「${areaTitle}」 · 距上次推进已 ${project.recencyDays} 天`,
      source: "record",
      focus: areaTitle,
    },
    stopNote
      ? {
          text: `上次停点：${clampText(stopNote, 68)}`,
          source: "user",
          meta: "你留的停点",
          risk: extractPhrase(stopNote, true),
        }
      : firstAdv
        ? {
            text: `上次推进项：${clampText(firstAdv.title, 64)}`,
            source: "record",
            focus: extractPhrase(firstAdv.title),
          }
        : {
            text: "上次未留停点便条，可先打开原块快速扫一眼结尾。",
            source: "record",
          },
  ];
  if (project.location || project.graphName) {
    slide1Lines.push({
      text: `原块锚点：${clampText(project.location || project.graphName, 64)}`,
      source: "record",
    });
  }

  // Slide 2: Objective changes since leaving (AUTO-OMITTED if 0 changes!)
  const changeLines: RawRestartLine[] = [];

  const matchedInbox = snapshot.inbox.filter(
    (item) =>
      !item.cooled &&
      (item.matchProjectWorkKeys.includes(project.workKey) ||
        (item.matchAreaIds.includes(area.id) && Math.max(item.createdAt, item.updatedAt) > sinceMs)),
  );
  if (matchedInbox.length > 0) {
    const voiceCount = matchedInbox.filter((i) => i.sourceType === "ios-shortcut").length;
    const snippet = clampText(matchedInbox[0]!.text, 34);
    const prefix =
      voiceCount > 0
        ? `新增 ${matchedInbox.length} 条相关碎片（含 ${voiceCount} 条手机语音）`
        : `新增 ${matchedInbox.length} 条相关 Inbox 线索`;
    changeLines.push({
      text: `${prefix}：「${snippet}」`,
      source: "user",
      meta: voiceCount > 0 ? "随口记原话" : "随手记录",
      focus: extractPhrase(snippet),
    });
  }

  const newerAdvs = project.advancements.filter((a) => a.updatedAt > sinceMs);
  const projectGhosts = snapshot.ghostProposals.filter((g) => g.projectWorkKey === project.workKey);
  if (newerAdvs.length > 0 || projectGhosts.length > 0) {
    const count = newerAdvs.length + projectGhosts.length;
    const sample = clampText(newerAdvs[0]?.title ?? projectGhosts[0]?.title ?? "", 40);
    changeLines.push({
      text: `期间出现 ${count} 项状态或分支更新：${sample}`,
      source: "record",
      focus: extractPhrase(sample),
    });
  }

  const siblingUpdates = area.projects.filter((p) => p.workKey !== project.workKey && p.updatedAt > sinceMs);
  if (siblingUpdates.length > 0 && changeLines.length < 3) {
    const sibTitle = clampText(siblingUpdates[0]!.title, 28);
    changeLines.push({
      text: `同领域有 ${siblingUpdates.length} 项关联工作发生更新（如「${sibTitle}」）`,
      source: "record",
      focus: sibTitle,
    });
  }

  const hasObjectiveChanges = changeLines.length > 0;

  // Final Slide: 10–15 min minimal next step + legitimate exit
  const minimalStepLine: RawRestartLine = firstAdv
    ? {
        text: `先花 10–15 分钟推进「${clampText(firstAdv.title, 44)}」，只完成可验证的第一步。`,
        source: "record",
        focus: clampText(firstAdv.title, 16),
      }
    : stopNote
      ? {
          text: "先花 10–15 分钟顺着停点续写 3 行现状，把卡点明确下来。",
          source: "record",
          focus: "顺着停点续写 3 行",
        }
      : {
          text: "先花 10–15 分钟打开原块，补写 1 句「下一步最小动作」即可。",
          source: "record",
          focus: "下一步最小动作",
        };

  const rawSlides: Array<{ kicker: string; heading: string; lines: RawRestartLine[]; directLinkLabel?: string }> = [
    {
      kicker: "久别重启 · 上次停点",
      heading: clampText(project.title, 56),
      lines: slide1Lines,
      directLinkLabel: "直达 Logseq 原块",
    },
  ];

  if (hasObjectiveChanges) {
    rawSlides.push({
      kicker: "久别重启 · 期间变化",
      heading: "离开期间的客观动静",
      lines: changeLines.slice(0, 3),
    });
  }

  rawSlides.push({
    kicker: "久别重启 · 最小切口",
    heading: "此刻 10–15 分钟最小启动",
    lines: [
      minimalStepLine,
      {
        text: "如果这件事已经不再重要，直接移入搁置或维护，不必背负心理包袱。",
        source: "record",
      },
    ],
  });

  return {
    id: `restart-work-${project.workKey}`,
    kind: "work-resume",
    title: project.title,
    gapDays: project.recencyDays,
    hasObjectiveChanges,
    areaId: area.id,
    projectWorkKey: project.workKey,
    workRef: project.workRef,
    ...(project.workRef.kind === "logseq" && project.workRef.sourceKind === "page" ? { pageTitle: project.title } : {}),
    ...(lastBlockUuid ? { lastBlockUuid } : {}),
    focusRole: area.focusRole,
    suggestedActionTitle: firstAdv ? `${project.title}：${firstAdv.title}` : project.title,
    primaryActionLabel: "进入现场，开始专注",
    canSettleCarryover: false,
    exitAreaId: area.id,
    exitAreaName: area.name,
    slides: finalizeSlides(rawSlides),
  };
}

/**
 * Builds a 2–3 slide pure-paper restart deck when returning to the workbench after >= 3 days away.
 * Automatically compresses to 2 slides when zero external changes occurred during the gap.
 */
export function buildWorkbenchRestartDeck(input: {
  snapshot: StageSnapshot;
  now?: number;
  force?: boolean;
}): RestartDeck | null {
  const { snapshot, force = false } = input;
  const time = snapshot.time;
  if (!time) return null;
  if (!force && (time.workbenchGapDays < WORKBENCH_GAP_RESTART_DAYS || time.restartDismissedToday)) {
    return null;
  }

  const gapDays = Math.max(1, time.workbenchGapDays);
  const sinceMs = time.lastWorkbenchActiveAt ?? 0;

  const mainArea = snapshot.areas.find((a) => a.focusRole === "main") ?? snapshot.areas[0] ?? null;
  const lastFocus = time.recentFocusRecords[0] ?? null;
  const firstOpenMove = time.weekMoves.find((m) => m.state === "open") ?? null;

  let targetProject: StageProjectNode | null = null;
  let targetArea: StageAreaNode | null = mainArea;
  const candidateWorkKey = lastFocus?.projectWorkKey ?? firstOpenMove?.projectWorkKey ?? null;
  if (candidateWorkKey) {
    for (const a of snapshot.areas) {
      const hit = a.projects.find((p) => p.workKey === candidateWorkKey);
      if (hit) {
        targetProject = hit;
        targetArea = a;
        break;
      }
    }
  }
  if (!targetProject && mainArea?.projects[0]) {
    targetProject = mainArea.projects[0];
    targetArea = mainArea;
  }

  const workRef = lastFocus?.workRef ?? firstOpenMove?.workRef ?? targetProject?.workRef ?? null;
  const lastBlockUuid = lastFocus?.lastBlockUuid ?? firstOpenMove?.lastBlockUuid;

  // Slide 1: Last focus & stop note (<= 3 lines)
  const mainName = mainArea ? clampText(mainArea.name, 26) : "";
  const slide1Lines: RawRestartLine[] = [
    {
      text: `距上次打开工作台已 ${gapDays} 天${mainName ? ` · 当前主线「${mainName}」` : ""}`,
      source: "record",
      ...(mainName ? { focus: mainName } : {}),
    },
  ];
  if (lastFocus?.stopNote) {
    const note = clampText(lastFocus.stopNote, 52);
    slide1Lines.push({
      text: `上次停点（${clampText(lastFocus.title, 24)}）：${note}`,
      source: "user",
      meta: "你留的停点",
      risk: extractPhrase(note, true),
    });
  } else if (lastFocus) {
    slide1Lines.push({
      text: `上次专注：${clampText(lastFocus.title, 48)}（${lastFocus.date}）`,
      source: "record",
      focus: extractPhrase(lastFocus.title),
    });
  } else if (firstOpenMove) {
    slide1Lines.push({
      text: `本周待推进：${clampText(firstOpenMove.title, 54)}`,
      source: "record",
      focus: extractPhrase(firstOpenMove.title),
    });
  } else {
    slide1Lines.push({
      text: "无需补旧账，先安静确认今天唯一值得动手的一件事。",
      source: "record",
    });
  }
  if (mainArea?.quarterGoal) {
    const goal = clampText(mainArea.quarterGoal, 60);
    slide1Lines.push({
      text: `本季目标：${goal}`,
      source: "user",
      meta: "本季目标",
      focus: extractPhrase(goal),
    });
  }

  // Slide 2: Objective changes during the gap (AUTO-OMITTED if 0 changes!)
  const changeLines: RawRestartLine[] = [];

  const newInbox = snapshot.inbox.filter(
    (item) => !item.cooled && sinceMs > 0 && Math.max(item.createdAt, item.updatedAt) > sinceMs,
  );
  if (newInbox.length > 0) {
    const voiceCount = newInbox.filter((i) => i.sourceType === "ios-shortcut").length;
    changeLines.push({
      text:
        voiceCount > 0
          ? `期间新增 ${newInbox.length} 条碎片（含 ${voiceCount} 条 iPhone 随口记），暂存于右侧浮带`
          : `期间新增 ${newInbox.length} 条 Inbox 线索，暂存于右侧浮带`,
      source: voiceCount > 0 ? "user" : "record",
      ...(voiceCount > 0 ? { meta: "随口记" } : {}),
      focus: voiceCount > 0 ? `${voiceCount} 条 iPhone 随口记` : `${newInbox.length} 条 Inbox 线索`,
    });
  }

  const updatedProjects: StageProjectNode[] = [];
  if (sinceMs > 0) {
    for (const area of snapshot.areas) {
      for (const proj of area.projects) {
        if (proj.updatedAt > sinceMs) updatedProjects.push(proj);
      }
    }
  }
  if (updatedProjects.length > 0) {
    const sampleTitle = clampText(updatedProjects[0]!.title, 28);
    changeLines.push({
      text: `期间有 ${updatedProjects.length} 项笔记或目录更新（如「${sampleTitle}」）`,
      source: "record",
      focus: sampleTitle,
    });
  }

  if (time.carryoverItems.length > 0 && changeLines.length < 3) {
    changeLines.push({
      text: `有 ${time.carryoverItems.length} 项旧日程停在昨日遗留托盘，未挤爆今天`,
      source: "record",
      risk: `${time.carryoverItems.length} 项旧日程`,
    });
  }

  const hasObjectiveChanges = changeLines.length > 0;

  // Final Slide: 10–15 min gentle restart
  const suggestedTitle =
    firstOpenMove?.title ??
    targetProject?.title ??
    (mainArea ? `重启「${mainArea.name}」主线` : "梳理今天唯一主线切口");

  const rawSlides: Array<{ kicker: string; heading: string; lines: RawRestartLine[]; directLinkLabel?: string }> = [
    {
      kicker: "久别重逢 · 上次现场",
      heading: "回来就好，先接回上次停点",
      lines: slide1Lines,
      ...(targetProject ? { directLinkLabel: "直达 Logseq 原块" } : {}),
    },
  ];

  if (hasObjectiveChanges) {
    rawSlides.push({
      kicker: "久别重逢 · 期间变化",
      heading: "这几天的客观变动",
      lines: changeLines.slice(0, 3),
    });
  }

  rawSlides.push({
    kicker: "久别重逢 · 重新起步",
    heading: "此刻 10–15 分钟最小切口",
    lines: [
      {
        text: `建议先花 10–15 分钟进入「${clampText(suggestedTitle, 44)}」，只推进第一步。`,
        source: "record",
        focus: clampText(suggestedTitle, 16),
      },
      {
        text:
          time.carryoverItems.length > 0
            ? "旧遗留不必今天全清，可一键退回本周或直接温和搁置。"
            : "若原本的主线方向已变，也可以直接移入搁置或维护。",
        source: "record",
      },
    ],
  });

  return {
    id: `restart-workbench-${time.today}`,
    kind: "workbench-gap",
    title: "工作台久别重逢",
    gapDays,
    hasObjectiveChanges,
    areaId: targetArea?.id ?? null,
    projectWorkKey: targetProject?.workKey ?? null,
    workRef,
    ...(targetProject && sameWorkRef(workRef ?? undefined, targetProject.workRef) ? { pageTitle: targetProject.title } : {}),
    ...(lastBlockUuid ? { lastBlockUuid } : {}),
    ...(targetArea ? { focusRole: targetArea.focusRole } : {}),
    suggestedActionTitle: suggestedTitle,
    primaryActionLabel: "进入现场，开始专注",
    canSettleCarryover: time.carryoverItems.length > 0,
    exitAreaId: mainArea?.id ?? null,
    exitAreaName: mainArea?.name ?? null,
    slides: finalizeSlides(rawSlides),
  };
}
