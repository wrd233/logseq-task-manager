import { mkdir, readFile, stat } from "node:fs/promises";
import { digest, readFlowFile, rejectFlow, type FlowFileChange, type StoredFlow } from "./stage-inbox-flow.ts";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  callProviderTurn,
  isProfileConfigured,
  type FetchLike,
} from "@task-copilot/reading-runtime";
import {
  classifyInboxItem,
  dateKeyFromMs,
  type StageInboxAiHint,
  type StageInboxPocket,
  type StageInboxViewItem,
} from "@task-copilot/stage-runtime";
import { loadReadingConfig, loadReadingEnv } from "./reading-hub.ts";
import { fileRevision } from "./stage-source-reads.ts";
import { atomicJson } from "./workspace-files.ts";

export interface JournalInboxSignalRecord {
  blockUuid: string;
  journalDate: string;
  pageName: string;
  text: string;
  links?: string[];
  updatedAt: number;
}

export interface JournalSignalsFile {
  schemaVersion: 1;
  graphId: string;
  graphName: string;
  graphPath?: string;
  updatedAt: number;
  signals: JournalInboxSignalRecord[];
}

export interface PendingJournalCapture {
  captureId: string;
  kind?: "capture" | "evening-note";
  requestId?: string;
  graphId?: string;
  text: string;
  formattedLine: string;
  sourceAgent: string;
  contextTitle?: string;
  contextWorkKey?: string;
  pocketHint?: StageInboxPocket;
  journalDate: string;
  createdAt: number;
}

interface PendingJournalFile {
  schemaVersion: 1;
  captures: PendingJournalCapture[];
  updatedAt: number;
}

const journalSignalsPath = (stateDir: string): string => join(stateDir, "stage-journal-signals.json");
const pendingJournalPath = (stateDir: string): string => join(stateDir, "stage-pending-journal.json");

export async function readJournalSignals(stateDir: string): Promise<JournalSignalsFile | null> {
  try {
    const raw = JSON.parse(await readFile(journalSignalsPath(stateDir), "utf8")) as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || raw.schemaVersion !== 1 || !Array.isArray(raw.signals)) {
      return null;
    }
    const signals: JournalInboxSignalRecord[] = [];
    for (const item of raw.signals) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.blockUuid !== "string" || !rec.blockUuid || typeof rec.text !== "string" || !rec.text.trim()) {
        continue;
      }
      signals.push({
        blockUuid: rec.blockUuid.slice(0, 128),
        journalDate: typeof rec.journalDate === "string" ? rec.journalDate.slice(0, 16) : "",
        pageName: typeof rec.pageName === "string" ? rec.pageName.slice(0, 128) : "",
        text: rec.text.replace(/\s+/gu, " ").trim().slice(0, 400),
        ...(Array.isArray(rec.links)
          ? { links: rec.links.filter((l): l is string => typeof l === "string" && l.length > 0).slice(0, 12) }
          : {}),
        updatedAt: typeof rec.updatedAt === "number" && Number.isFinite(rec.updatedAt) ? rec.updatedAt : Date.now(),
      });
    }
    return {
      schemaVersion: 1,
      graphId: typeof raw.graphId === "string" ? raw.graphId : "",
      graphName: typeof raw.graphName === "string" ? raw.graphName : "",
      ...(typeof raw.graphPath === "string" && raw.graphPath.startsWith("/") ? { graphPath: raw.graphPath } : {}),
      updatedAt: typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now(),
      signals,
    };
  } catch {
    return null;
  }
}

export async function writeJournalSignals(stateDir: string, data: JournalSignalsFile): Promise<void> {
  await atomicJson(journalSignalsPath(stateDir), data);
}

/** Only elide a repeated publish if our last successful write is still there. */
export class JournalSignalWriter {
  private revision: string | null = null;

  constructor(private readonly state: string) {}

  async isCurrent(): Promise<boolean> {
    return this.revision !== null && this.revision === await fileRevision(journalSignalsPath(this.state));
  }

  async write(signals: JournalSignalsFile): Promise<void> {
    this.revision = null;
    await writeJournalSignals(this.state, signals);
    this.revision = await fileRevision(journalSignalsPath(this.state));
  }
}

export async function readPendingJournalCaptures(stateDir: string): Promise<PendingJournalCapture[]> {
  try {
    const raw = JSON.parse(await readFile(pendingJournalPath(stateDir), "utf8")) as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || raw.schemaVersion !== 1 || !Array.isArray(raw.captures)) {
      return [];
    }
    const out: PendingJournalCapture[] = [];
    for (const item of raw.captures) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      if (
        typeof rec.captureId !== "string" ||
        !rec.captureId ||
        typeof rec.text !== "string" ||
        !rec.text.trim() ||
        typeof rec.formattedLine !== "string" ||
        typeof rec.journalDate !== "string"
      ) {
        continue;
      }
      const pocketHint =
        rec.pocketHint === "sweep" || rec.pocketHint === "commit" || rec.pocketHint === "spark"
          ? rec.pocketHint
          : undefined;
      const kind = rec.kind === "evening-note" ? "evening-note" : undefined;
      const textLimit = kind === "evening-note" ? 32_000 : 400;
      const lineLimit = kind === "evening-note" ? 32_000 : 500;
      out.push({
        captureId: rec.captureId,
        ...(kind ? { kind } : {}),
        ...(typeof rec.requestId === "string" && rec.requestId ? { requestId: rec.requestId.slice(0, 128) } : {}),
        ...(typeof rec.graphId === "string" && rec.graphId ? { graphId: rec.graphId.slice(0, 128) } : {}),
        text: rec.text.slice(0, textLimit),
        formattedLine: rec.formattedLine.slice(0, lineLimit),
        sourceAgent: typeof rec.sourceAgent === "string" && rec.sourceAgent ? rec.sourceAgent.slice(0, 64) : "agent",
        ...(typeof rec.contextTitle === "string" && rec.contextTitle ? { contextTitle: rec.contextTitle.slice(0, 120) } : {}),
        ...(typeof rec.contextWorkKey === "string" && rec.contextWorkKey ? { contextWorkKey: rec.contextWorkKey.slice(0, 512) } : {}),
        ...(pocketHint ? { pocketHint } : {}),
        journalDate: rec.journalDate.slice(0, 16),
        createdAt: typeof rec.createdAt === "number" && Number.isFinite(rec.createdAt) ? rec.createdAt : Date.now(),
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function writePendingJournalCaptures(stateDir: string, captures: readonly PendingJournalCapture[]): Promise<void> {
  const payload: PendingJournalFile = {
    schemaVersion: 1,
    captures: [...captures],
    updatedAt: Date.now(),
  };
  await atomicJson(pendingJournalPath(stateDir), payload);
}

export function formatJournalCaptureLine(input: {
  text: string;
  sourceAgent: string;
  contextTitle?: string;
  pocketHint?: StageInboxPocket;
  prefixHint?: "想法" | "注" | "急" | "承诺";
}): string {
  const clean = input.text.replace(/\s+/gu, " ").trim().slice(0, 360);
  const hasLeadingMarker =
    /^(?:TODO|LATER|NOW|DOING)\b/u.test(clean) || /^\*\*\[[^\]]+\]\*\*/u.test(clean) || /^\[[^\]]+\]/u.test(clean);

  let prefix = "";
  if (!hasLeadingMarker) {
    if (input.prefixHint) {
      prefix = `**[${input.prefixHint}]** `;
    } else {
      const cls = classifyInboxItem({
        id: "preview",
        text: clean,
        sourceType: "agent-capture",
        ...(input.pocketHint ? { pocketHint: input.pocketHint } : {}),
      });
      const tag = cls.pocket === "commit" ? "承诺" : cls.pocket === "sweep" ? "急" : "想法";
      prefix = `**[${tag}]** `;
    }
  }

  const originTag = input.contextTitle
    ? `（来自 ${input.sourceAgent} · ${input.contextTitle.slice(0, 48)}）`
    : `（来自 ${input.sourceAgent}）`;
  return `${prefix}${clean} ${originTag}`.trim();
}

export function isoWeekKeyFromMs(ms: number): string {
  const d = new Date(ms);
  // ISO 8601 week calculation in local date
  const target = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((target.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${target.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

async function isReadableDir(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    return info.isDirectory();
  } catch {
    return false;
  }
}

export async function resolveStageReviewsDirectory(options: {
  stateDirectory: string;
  graphPath?: string | undefined;
  configuredDir?: string | undefined;
}): Promise<string> {
  const configured = options.configuredDir?.trim() || process.env.TASK_COPILOT_STAGE_WORKSPACE_DIR?.trim();
  const home = homedir();
  if (configured) {
    const expanded =
      configured === "~"
        ? home
        : configured.startsWith("~/") || configured.startsWith("~\\")
          ? join(home, configured.slice(2))
          : resolve(configured);
    await mkdir(expanded, { recursive: true });
    return expanded;
  }

  if (options.graphPath && options.graphPath.startsWith("/") && (await isReadableDir(options.graphPath))) {
    const pagesDir = join(options.graphPath, "pages");
    if (await isReadableDir(pagesDir)) {
      const reviewsDir = join(pagesDir, "stage-reviews");
      await mkdir(reviewsDir, { recursive: true });
      return reviewsDir;
    }
  }

  const fallback = join(resolve(options.stateDirectory), "stage-workspace");
  await mkdir(fallback, { recursive: true });
  return fallback;
}

// A native Logseq block ID, private to this source and review week. Even when
// an old ledger is pruned or two unrelated cards have identical text, the
// actual Markdown still distinguishes the two. Never match by title.
function reviewBlockId(week: string, source: string): string {
  const hash = digest(JSON.stringify(["task-copilot-review", week, source]));
  return [hash.slice(0, 8), hash.slice(8, 12), "8" + hash.slice(13, 16), "a" + hash.slice(17, 20), hash.slice(20, 32)].join("-");
}

export async function prepareWeeklyReview(options: {
  directory: string;
  inboxId: string;
  aliases: readonly string[];
  summary: string;
  sourceLabel: string;
  areaName?: string | undefined;
  projectTitle?: string | undefined;
  now: number;
}) {
  const week = isoWeekKeyFromMs(options.now);
  const path = join(options.directory, "复盘___" + week + ".md");
  const before = await readFlowFile(path);
  const id = reviewBlockId(week, options.inboxId);
  if (options.aliases.some(alias => before?.includes(reviewBlockId(week, alias)))) {
    rejectFlow("本周复盘里已有这一条，没再写一份。");
  }
  const line = (text: string) => text.replace(/\s+/gu, " ").trim();
  const links: string[] = [];
  if (options.areaName) links.push("[[Area/" + line(options.areaName).replace(/[[\]]/gu, "") + "]]");
  if (options.projectTitle) links.push("[[" + line(options.projectTitle).replace(/[[\]]/gu, "") + "]]");
  const text = [line(options.summary).slice(0, 280), ...links].join(" ");
  const row = "  - " + text + "（来源：" + line(options.sourceLabel) + "，" + dateKeyFromMs(options.now) + "）";
  const eol = before?.includes("\r\n") ? "\r\n" : "\n";
  const block = row + eol + "    id:: " + id + eol;
  const insertedLineBreak = Boolean(before && !before.endsWith("\n"));
  const content = before || "type:: 周复盘\nweek:: " + week + "\n\n- ## 本周随想沉淀\n";
  const file: FlowFileChange = { path, before, after: content + (insertedLineBreak ? eol : "") + block };
  return { file, id, title: "复盘/" + week, proof: { digest: digest(block), insertedLineBreak } };
}

export async function undoWeeklyReview(directory: string, entry: StoredFlow): Promise<FlowFileChange | string> {
  const week = isoWeekKeyFromMs(entry.at);
  const path = join(directory, "复盘___" + week + ".md");
  const id = reviewBlockId(week, entry.inboxId);
  // Recompute the path; an old row, switched graph or changed setting is
  // never authority to write to an arbitrary saved absolute path.
  if (!entry.proof || !entry.targetId) return "旧记录没有标明复盘原段。";
  if (entry.reviewFilePath !== path || entry.targetId !== id) return "复盘位置已变化。";
  const before = await readFlowFile(path);
  if (!before?.includes(id)) return "没找到复盘原段。";
  if (before.split(id).length !== 2) return "无法确认是哪一段复盘。";
  const marker = before.indexOf("\n    id:: " + id);
  if (marker < 0) return "复盘位置已变化。";
  const start = before.lastIndexOf("\n", marker - 1) + 1;
  const end = before.indexOf("\n", marker + 1) + 1;
  const block = before.slice(start, end);
  if (!end || !block.startsWith("  - ") || digest(block) !== entry.proof.digest) return "这段复盘已改过。";
  const rest = before.slice(end);
  // A child, continuation or extra property belongs to the user, even if
  // the first line is untouched. Only remove the block before a peer or EOF.
  if (!/^(?:[ \t]*\r?\n)*(?: {0,2}(?:- |\* |#)|\s*$)/u.test(rest)) return "这段复盘下有补充。";
  let prefix = before.slice(0, start);
  if (!rest && entry.proof.insertedLineBreak) prefix = prefix.replace(/\r?\n$/u, "");
  return { path, before, after: prefix + rest };
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/iu.exec(trimmed);
  const candidate = fence ? fence[1]!.trim() : trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function refineInboxItemsWithFastModel(options: {
  stateDirectory: string;
  items: readonly StageInboxViewItem[];
  env?: Record<string, string | undefined>;
  fetchImpl?: FetchLike;
  now?: number;
}): Promise<{ hints: Record<string, StageInboxAiHint>; model: string; count: number } | { error: string }> {
  const now = options.now ?? Date.now();
  const targets = options.items.filter((i) => !i.cooled).slice(0, 15);
  if (targets.length === 0) {
    return { error: "当前没有需要 AI 轻梳理的活跃条目。" };
  }

  const env = await loadReadingEnv(options.stateDirectory, options.env ?? process.env);
  const { config } = await loadReadingConfig(options.stateDirectory, env, { dshAvailable: false });
  const preferredId = config.routes.fast ?? config.routes.deep ?? config.routes.local;
  const preferredProfile = preferredId ? config.profiles[preferredId] : undefined;
  const profile =
    (preferredProfile && preferredProfile.kind !== "dsh" && isProfileConfigured(preferredProfile, env, false).configured
      ? preferredProfile
      : undefined) ??
    Object.values(config.profiles).find((p) => p.kind !== "dsh" && isProfileConfigured(p, env, false).configured);

  if (!profile || profile.kind === "dsh" || !isProfileConfigured(profile, env, false).configured) {
    return { error: "尚未配置可用的直连轻模型（如 deepseek-flash），请先配置 providers.json。" };
  }

  const promptItems = targets.map((item) => ({
    id: item.id,
    source: item.sourceLabel,
    currentPocket: item.pocket,
    text: item.text.slice(0, 260),
    threadId: item.threadId ?? null,
  }));

  const system = [
    "你是个人随想收件箱的轻量整理助手。严禁使用任何 emoji，严禁编造未提供的事实。",
    "三个口袋定义：",
    "- sweep（今日小尾巴）：<=15分钟短闭环杂事、临时中断、当天需回消息/开权限/审批。",
    "- commit（别忘 / 已答应）：外部协作承诺、明确跨日截止时间（明天/下周等），绝对不可丢失。",
    "- spark（随手想法）：灵感、探索性思考、项目补充笔记。",
    "注意：行首标记如 [注] 只是召回信号，内容语义（如明天截止/和某人说过）优先级高于 [注]。",
    "只返回严格 JSON，格式：",
    '{"items":[{"id":"...","suggestedPocket":"sweep|commit|spark","summary":"<=20字极简概括","splitCandidates":["仅当原句包含2个及以上明显不同意图时拆分，否则省略"],"threadTitle":"若属连续思考簇给<=10字簇标题","reason":"<=24字简短理由"}]}',
  ].join("\n");

  try {
    const turn = await callProviderTurn(
      profile,
      env,
      {
        system,
        messages: [{ role: "user", content: JSON.stringify({ items: promptItems }) }],
        maxTokens: 1200,
        signal: AbortSignal.timeout(25_000),
      },
      options.fetchImpl ?? fetch,
    );

    const parsed = extractJsonObject(turn.text);
    const rawList = Array.isArray(parsed?.items) ? parsed.items : [];
    const validIds = new Set(targets.map((t) => t.id));
    const hints: Record<string, StageInboxAiHint> = {};

    for (const raw of rawList) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const rec = raw as Record<string, unknown>;
      const id = typeof rec.id === "string" ? rec.id : "";
      if (!id || !validIds.has(id)) continue;
      const suggestedPocket =
        rec.suggestedPocket === "sweep" || rec.suggestedPocket === "commit" || rec.suggestedPocket === "spark"
          ? rec.suggestedPocket
          : undefined;
      const summary = typeof rec.summary === "string" && rec.summary.trim() ? rec.summary.trim().slice(0, 48) : undefined;
      const reason = typeof rec.reason === "string" && rec.reason.trim() ? rec.reason.trim().slice(0, 80) : undefined;
      const threadTitle =
        typeof rec.threadTitle === "string" && rec.threadTitle.trim() ? rec.threadTitle.trim().slice(0, 24) : undefined;
      const splitCandidates = Array.isArray(rec.splitCandidates)
        ? rec.splitCandidates
            .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
            .map((s) => s.trim().slice(0, 120))
            .slice(0, 4)
        : undefined;

      hints[id] = {
        ...(suggestedPocket ? { suggestedPocket } : {}),
        ...(summary ? { summary } : {}),
        ...(reason ? { reason } : {}),
        ...(threadTitle ? { threadTitle } : {}),
        ...(splitCandidates && splitCandidates.length >= 2 ? { splitCandidates } : {}),
        model: profile.model ?? "fast-model",
        updatedAt: now,
      };
    }

    return {
      hints,
      model: profile.model ?? "fast-model",
      count: Object.keys(hints).length,
    };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message.slice(0, 200) : "调用轻模型整理失败，已保持本地规则结果。",
    };
  }
}
