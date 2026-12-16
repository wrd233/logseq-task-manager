import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ServerResponse } from "node:http";
import { isDeepStrictEqual } from "node:util";
import { WorkspaceError } from "@task-copilot/contracts";
import {
  COOLED_INBOX_DAYS,
  DEFAULT_SWEEP_WINDOW_TIME,
  StageEngine,
  STAGE_VIEW_CSS,
  classifyInboxItem,
  compactGazeSummary,
  dateKeyFromMs,
  offsetDate,
  formatRecencyLabel,
  growIdea,
  parseStageRegistry,
  validDate,
  recencyDays,
  reflectToday,
  type GrowingIdea,
  type JournalTraceSource,
  type StageAreaDomain,
  type StageFocusRole,
  type StageInboxAiHint,
  type StageInboxDiagnostics,
  type StageInboxFlowDestination,
  type StageInboxFlowLedgerEntry,
  type StageInboxPocket,
  type StageInboxRawItem,
  type StageInboxSourceDiagnostic,
  type StageResolveDecision,
  type StageSnapshot,
  type StageUserAction,
  type StageViewportSource,
} from "@task-copilot/stage-runtime";
import {
  defaultIcloudInboxDirectory,
  readStageInboxState,
  scanIcloudInbox,
  watchIcloudInbox,
  writeStageInboxState,
  type IcloudInboxFsOps,
  type VoiceFileCache,
  type StageInboxCalibrationRecord,
  type StageInboxCarryoverRecord,
  type StageInboxStateFile,
} from "./icloud-inbox.ts";
import {
  prepareWeeklyReview,
  undoWeeklyReview,
  isoWeekKeyFromMs,
  formatJournalCaptureLine,
  readJournalSignals,
  readPendingJournalCaptures,
  refineInboxItemsWithFastModel,
  JournalSignalWriter,
  writePendingJournalCaptures,
  type JournalInboxSignalRecord,
  type JournalSignalsFile,
  type PendingJournalCapture,
} from "./stage-inbox-store.ts";
import { StageCatalogReader } from "./work-catalog.ts";
import { StageProjection } from "./stage-projection.ts";
import { readInOrder } from "./stage-source-reads.ts";
import { atomicJson } from "./workspace-files.ts";
import { TimeHub, type TimeHubOptions } from "./time-hub.ts";
import {
  commitInboxFlow, recoverInboxFlow, rejectFlow,
  type FlowFileChange, type InboxPlacement, type PlacementTarget, type StoredFlow,
} from "./stage-inbox-flow.ts";
import { resolveStageWorkspace, stageGraphLocation, type StageGraphLocation, type StageWorkspaceInfo } from "./stage-workspace.ts";

export interface StageHubOptions {
  stateDirectory: string;
  stageWorkspaceDirectory?: string;
  inboxDirectory?: string;
  icloudInboxDirectory?: string;
  icloudFsOps?: Partial<IcloudInboxFsOps>;
  watchIcloud?: boolean;
  timeHub?: TimeHub;
  appleCalendar?: TimeHubOptions["appleCalendar"];
  activateLogseq?: TimeHubOptions["activateLogseq"];
  fetchImpl?: typeof fetch;
}

type ViewportAction = Extract<StageUserAction, { type: "set-viewport" }>;
interface DiskInbox {
  personal: Awaited<ReturnType<typeof readPersonalInboxReadOnly>>;
  icloud: Awaited<ReturnType<typeof scanIcloudInbox>>;
}

interface Waiter {
  sinceVersion: number;
  resolve: (snapshot: StageSnapshot) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingCapturePollWaiter {
  graphId?: string;
  resolve: (captures: PendingJournalCapture[]) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface NoteDestination {
  requestId: string;
  graphId: string;
  date: string;
  digest: string;
}

interface ReflectionStateFile {
  schemaVersion: 1;
  ideas: GrowingIdea[];
  ackedEveningNoteIds: string[];
  noteDestinations?: NoteDestination[];
  updatedAt: number;
}

interface CaptureAckResult {
  blockUuid: string;
  pageName: string;
  journalDate: string;
}

const FLOW_LEDGER_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const FLOW_LEDGER_MAX_ENTRIES = 80;
const INBOX_DISK_CACHE_TTL_MS = 3_000;

const SOURCE_LABELS: Record<string, string> = {
  "ios-shortcut": "iPhone 随口记",
  "logseq-journal": "Logseq 日记",
  "agent-capture": "Agent 收录",
  manual: "手动捕获",
  flomo: "Flomo",
  logseq: "Logseq",
  dsh: "DSH 对话",
  browser: "网页摘录",
  other: "其他",
};

function defaultInboxDirectory(): string {
  const env = process.env;
  const home = homedir();
  const configured = env.PERSONAL_INBOX_HOME ?? join(env.DSH_HOME ?? join(home, ".dsh"), "personal-data", "inbox-v1");
  if (configured === "~") return home;
  if (configured.startsWith("~/") || configured.startsWith("~\\")) return join(home, configured.slice(2));
  return resolve(configured);
}

async function readPersonalInboxReadOnly(
  directory: string,
  consumedIds: ReadonlySet<string>,
  now = Date.now(),
): Promise<{ items: StageInboxRawItem[]; diagnostic: StageInboxSourceDiagnostic }> {
  let entries: string[];
  try {
    entries = await readdir(directory);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return {
      items: [],
      diagnostic: {
        source: "personal-inbox",
        directory,
        status: code === "ENOENT" ? "missing" : code === "EPERM" || code === "EACCES" ? "permission-denied" : "error",
        itemCount: 0,
        cooledCount: 0,
        ...(code ? { errorCode: code } : {}),
        checkedAt: now,
      },
    };
  }
  const items: StageInboxRawItem[] = [];
  let cooledCount = 0;
  const names = entries.filter(name => name.endsWith(".json") && !name.startsWith("."));
  let failures = 0;
  const rows = await readInOrder(names, async (name): Promise<StageInboxRawItem | undefined> => {
    try {
      const parsed = JSON.parse(await readFile(join(directory, name), "utf8")) as { item?: Record<string, unknown> };
      const item = parsed?.item;
      if (!item || typeof item.id !== "string") return;
      if (consumedIds.has(item.id)) return;
      const status = typeof item.status === "string" ? item.status : "open";
      if (status === "archived" || status === "resolved") return;
      const content =
        typeof item.editedContent === "string" && item.editedContent.trim()
          ? item.editedContent
          : typeof item.originalContent === "string"
            ? item.originalContent
            : "";
      if (!content.trim()) return;
      const createdAt = typeof item.createdAt === "string" ? Date.parse(item.createdAt) : now;
      const updatedAt = typeof item.updatedAt === "string" ? Date.parse(item.updatedAt) : createdAt;
      const effectiveCreated = Number.isFinite(createdAt) ? createdAt : now;
      const effectiveUpdated = Number.isFinite(updatedAt) ? updatedAt : effectiveCreated;
      const srcObj = item.source && typeof item.source === "object" ? (item.source as { type?: unknown }) : null;
      const srcType = typeof srcObj?.type === "string" ? srcObj.type : "manual";
      if (recencyDays(effectiveUpdated, now) >= COOLED_INBOX_DAYS) cooledCount++;
      return {
        id: item.id,
        text: content.replace(/\s+/gu, " ").trim().slice(0, 400),
        status,
        createdAt: effectiveCreated,
        updatedAt: effectiveUpdated,
        sourceType: srcType,
        sourceLabel: SOURCE_LABELS[srcType] ?? "Inbox",
      };
    } catch {
      failures++;
      return;
    }
  });
  for (const row of rows) if (row) items.push(row);

  items.sort((a, b) => b.updatedAt - a.updatedAt);
  return {
    items,
    diagnostic: {
      source: "personal-inbox",
      directory,
      status: failures ? "error" : "ok",
      ...(failures ? { message: `有 ${failures} 条本地收件暂时无法读取，其他条目仍可用。` } : {}),
      itemCount: items.length,
      cooledCount,
      checkedAt: now,
    },
  };
}

export class StageHub {
  private readonly stateDirectory: string;
  private readonly registryPath: string;
  private readonly inboxStatePath: string;
  private readonly reflectionStatePath: string;
  private readonly workspacePath: string;
  private readonly configuredWorkspaceDirectory: string | undefined;
  private readonly inboxDirectory: string;
  private readonly icloudInboxDirectory: string;
  private readonly icloudFsOps: Partial<IcloudInboxFsOps> | undefined;
  private readonly shouldWatchIcloud: boolean;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly timeHub: TimeHub;
  private readonly engine = new StageEngine();
  private readonly catalog: StageCatalogReader;
  private readonly projection = new StageProjection();
  private readonly sseClients = new Set<ServerResponse>();
  private readonly waiters = new Set<Waiter>();
  private inboxRecovery: Promise<void> | undefined;
  private consumedInboxIds = new Set<string>();
  private keptAdvancements = new Set<string>();
  private archivedInboxSignatures = new Set<string>();
  private readonly latestSignatureById = new Map<string, string>();
  private readonly trackOverrides = new Map<string, StageInboxPocket>();
  private tomorrowCarryover = new Map<string, StageInboxCarryoverRecord>();
  private readonly captureToBlockMap = new Map<string, string>();
  private readonly aiHints = new Map<string, StageInboxAiHint>();
  private flowLedger: StoredFlow[] = [];
  private inboxQueue: Promise<unknown> = Promise.resolve();
  private calibrationLog: StageInboxCalibrationRecord[] = [];
  private sweepWindowTime = DEFAULT_SWEEP_WINDOW_TIME;
  private journalSignals: JournalSignalsFile | null = null;
  private readonly journalWriter: JournalSignalWriter;
  private todayJournalByGraph = new Map<string, { date: string; blocks: JournalTraceSource[] }>();
  private reflectionIdeas: GrowingIdea[] = [];
  private ackedEveningNoteIds = new Set<string>();
  private readonly noteDestinations = new Map<string, NoteDestination>();
  private pendingCaptures: PendingJournalCapture[] = [];
  private readonly pendingPollWaiters = new Set<PendingCapturePollWaiter>();
  private readonly pendingCaptureAckWaiters = new Map<string, (ack: CaptureAckResult) => void>();
  private lastPluginHeartbeatAt = 0;
  private icloudWatcher: { close(): void } | null = null;
  private loaded: Promise<void> | undefined;
  private writeQueue: Promise<unknown> = Promise.resolve();
  private workspaceQueue: Promise<unknown> = Promise.resolve();
  private activeGraph: StageGraphLocation | undefined;
  private readingActiveGraph: Promise<StageGraphLocation> | undefined;
  private reportedGraph = false;
  private resolvedWorkspace: StageWorkspaceInfo | undefined;
  private appUrl: string | undefined;
  private voiceFiles: VoiceFileCache = new Map();
  private inboxDiskGeneration = 0;
  private inboxDiskCache: (DiskInbox & { at: number; generation: number }) | null = null;
  private inboxDiskInFlight: { generation: number; promise: Promise<DiskInbox> } | null = null;

  constructor(options: StageHubOptions) {
    this.stateDirectory = resolve(options.stateDirectory);
    this.catalog = new StageCatalogReader(this.stateDirectory);
    this.journalWriter = new JournalSignalWriter(this.stateDirectory);
    this.registryPath = join(this.stateDirectory, "stage-areas.json");
    this.inboxStatePath = join(this.stateDirectory, "stage-inbox-state.json");
    this.reflectionStatePath = join(this.stateDirectory, "stage-reflection.json");
    this.workspacePath = join(this.stateDirectory, "stage-workspace.json");
    this.configuredWorkspaceDirectory = options.stageWorkspaceDirectory;
    this.inboxDirectory = resolve(options.inboxDirectory ?? defaultInboxDirectory());
    this.icloudInboxDirectory = resolve(options.icloudInboxDirectory ?? defaultIcloudInboxDirectory());
    this.icloudFsOps = options.icloudFsOps;
    this.shouldWatchIcloud = options.watchIcloud ?? !options.icloudFsOps;
    this.fetchImpl = options.fetchImpl;
    this.timeHub =
      options.timeHub ??
      new TimeHub({
        stateDirectory: this.stateDirectory,
        ...(options.appleCalendar ? { appleCalendar: options.appleCalendar } : {}),
        ...(options.activateLogseq ? { activateLogseq: options.activateLogseq } : {}),
      });
    this.timeHub.beforeFirstRead(() => this.restoreTransfers());
    this.timeHub.onCalendarRefresh(() => this.notifySourceChange());
  }

  private restoreTransfers(): Promise<void> {
    this.inboxRecovery ??= recoverInboxFlow(this.inboxStatePath, async () => {
      const graph = await this.inboxGraph(await readJournalSignals(this.stateDirectory));
      return this.reviewDirectory(graph.graphPath);
    }).catch((error: unknown) => {
      this.inboxRecovery = undefined;
      throw error;
    });
    return this.inboxRecovery;
  }

  getTimeHub(): TimeHub {
    return this.timeHub;
  }

  private invalidateInboxDiskCache(): void {
    this.inboxDiskGeneration++;
    this.voiceFiles = new Map();
    this.inboxDiskCache = null;
    this.inboxDiskInFlight = null;
  }

  // Called after a durable publish, never when a request is merely received.
  // No full unsolicited snapshot for an idle hub with no observers.
  notifySourceChange(): void {
    this.engine.touchVersion();
    if (this.sseClients.size || this.waiters.size) {
      void this.broadcast().catch((error: unknown) => {
        // A failed projection cannot be served as a successful update. Pollers
        // still receive the authoritative error on their next request.
        const reason = error instanceof WorkspaceError ? error.code : "STAGE_DATA_UNREADABLE";
        process.emitWarning("暂时不能推送工作台更新，请刷新后核对。", { code: reason });
      });
    }
  }

  async notifyExternalChange(): Promise<StageSnapshot> {
    await this.ensureLoaded();
    this.invalidateInboxDiskCache();
    this.engine.touchVersion();
    return this.broadcast();
  }

  setAppUrl(url: string): void {
    this.appUrl = url;
  }

  getAppUrl(): string | undefined {
    return this.appUrl;
  }

  private readActiveGraph(): Promise<StageGraphLocation> {
    return this.activeGraph ? Promise.resolve(this.activeGraph) : this.readingActiveGraph ??= this.loadActiveGraph();
  }

  private async loadActiveGraph(): Promise<StageGraphLocation> {
    try {
      const saved = JSON.parse(await readFile(this.workspacePath, "utf8")) as Record<string, unknown>;
      this.activeGraph = stageGraphLocation(saved);
      this.reportedGraph = true;
      if (typeof saved.stageWorkspaceDir === "string" &&
          (saved.source === "configured" || saved.source === "graph" || saved.source === "fallback")) {
        this.resolvedWorkspace = { stageWorkspaceDir: saved.stageWorkspaceDir, source: saved.source };
      }
    } catch {
      this.activeGraph = {};
    }
    return this.activeGraph;
  }

  private async inboxGraph(legacySignals = this.journalSignals): Promise<StageGraphLocation> {
    const active = await this.readActiveGraph();
    // Older plugins may only report Journal signals. A graph report, even
    // "no active graph", supersedes the old spool.
    return this.reportedGraph || !legacySignals ? active : stageGraphLocation({
      graphId: legacySignals.graphId, graphName: legacySignals.graphName, graphPath: legacySignals.graphPath,
    });
  }

  private journalFor(graph: StageGraphLocation): JournalSignalsFile | null {
    const signals = this.journalSignals;
    return graph.graphId && signals?.graphId === graph.graphId &&
      (!graph.graphPath || !signals.graphPath || signals.graphPath === graph.graphPath) ? signals : null;
  }

  private async saveActiveGraph(graph: StageGraphLocation): Promise<void> {
    const old = await this.readActiveGraph();
    if (this.reportedGraph && JSON.stringify(graph) === JSON.stringify(old)) return;
    await atomicJson(this.workspacePath, graph);
    this.activeGraph = graph;
    this.reportedGraph = true;
    this.resolvedWorkspace = undefined;
    this.engine.touchVersion();
  }

  private withWorkspace<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.workspaceQueue.then(operation);
    this.workspaceQueue = pending.catch(() => undefined);
    return pending;
  }

  reportActiveGraph(graph: StageGraphLocation): Promise<void> {
    return this.withWorkspace(() => this.saveActiveGraph(graph));
  }

  workspace(graph?: StageGraphLocation): Promise<StageWorkspaceInfo> {
    return this.withWorkspace(async () => {
      if (graph) await this.saveActiveGraph(graph);
      const currentGraph = await this.readActiveGraph();
      const workspace = await resolveStageWorkspace(this.stateDirectory, currentGraph, this.configuredWorkspaceDirectory);
      if (workspace.stageWorkspaceDir !== this.resolvedWorkspace?.stageWorkspaceDir || workspace.source !== this.resolvedWorkspace?.source) {
        await atomicJson(this.workspacePath, { ...currentGraph, ...workspace });
        this.resolvedWorkspace = workspace;
      }
      return workspace;
    });
  }

  private ensureLoaded(): Promise<void> {
    // A concurrent stage/state must wait for the same read; a boolean exposed the empty constructor state.
    this.loaded ??= this.loadState().catch((error: unknown) => {
      this.loaded = undefined;
      throw error;
    });
    return this.loaded;
  }

  private async loadState(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.registryPath, "utf8")) as unknown;
      const parsed = parseStageRegistry(raw);
      const file = raw as Record<string, unknown> | null;
      if (file?.schemaVersion !== 1 || !Array.isArray(file.areas) || file.areas.length !== parsed.areas.length ||
          (file.advancements !== undefined &&
            (!Array.isArray(file.advancements) || file.advancements.length !== parsed.advancements.length))) {
        throw new Error("invalid stage areas");
      }
      this.engine.replaceRegistry(parsed);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new WorkspaceError("STAGE_DATA_UNREADABLE", "暂时无法读取季度安排，原文件未改动。请检查后重试。");
      }
    }
    await this.restoreTransfers();
    const [inboxState, journalSignals, pendingCaptures] = await Promise.all([
      readStageInboxState(this.inboxStatePath),
      readJournalSignals(this.stateDirectory),
      readPendingJournalCaptures(this.stateDirectory),
    ]);
    // Old area rows implied an archived card. An explicit "keep both"
    // applies only to those exact rows, even after the 7-day ledger expires.
    const kept = new Set(inboxState.keptAdvancementIds);
    for (const row of this.engine.getRegistry().advancements) {
      if (kept.has(row.id)) this.keptAdvancements.add(row.id);
      else if (row.sourceInboxId) this.consumedInboxIds.add(row.sourceInboxId);
    }
    for (const id of inboxState.archivedIds) this.consumedInboxIds.add(id);
    for (const sig of inboxState.archivedSignatures) this.archivedInboxSignatures.add(sig);
    for (const [k, v] of Object.entries(inboxState.trackOverrides ?? {})) this.trackOverrides.set(k, v);
    for (const [k, v] of Object.entries(inboxState.tomorrowCarryover ?? {})) this.tomorrowCarryover.set(k, v);
    for (const [k, v] of Object.entries(inboxState.captureToBlockMap ?? {})) this.captureToBlockMap.set(k, v);
    for (const [k, v] of Object.entries(inboxState.aiHints ?? {})) this.aiHints.set(k, v);
    this.flowLedger = inboxState.flowLedger ?? [];
    this.calibrationLog = inboxState.calibrationLog ?? [];
    this.sweepWindowTime = inboxState.sweepWindowTime ?? DEFAULT_SWEEP_WINDOW_TIME;
    this.journalSignals = journalSignals;
    this.pendingCaptures = pendingCaptures;
    try {
      const rfRaw = JSON.parse(await readFile(this.reflectionStatePath, "utf8")) as Partial<ReflectionStateFile>;
      if (rfRaw?.schemaVersion === 1) {
        if (Array.isArray(rfRaw.ideas)) {
          this.reflectionIdeas = rfRaw.ideas
            .filter(
              (item): item is GrowingIdea =>
                Boolean(item && typeof item.id === "string" && typeof item.title === "string" && Array.isArray(item.entries)),
            )
            .map((idea) => ({
              id: idea.id,
              title: idea.title,
              entries: idea.entries.filter(
                (e) => Boolean(e && typeof e.id === "string" && typeof e.date === "string" && typeof e.text === "string"),
              ),
            }));
        }
        // A legacy ID alone cannot prove that a write reached this graph and date.
        if (Array.isArray(rfRaw.noteDestinations)) {
          for (const target of rfRaw.noteDestinations.slice(-400)) {
            if (target && typeof target.requestId === "string" && typeof target.graphId === "string" &&
                validDate(target.date) && typeof target.digest === "string" && /^[0-9a-f]{64}$/u.test(target.digest)) {
              this.noteDestinations.set(target.requestId, target);
            }
          }
        }
        if (Array.isArray(rfRaw.ackedEveningNoteIds)) {
          for (const id of rfRaw.ackedEveningNoteIds) {
            if (typeof id === "string" && id) this.ackedEveningNoteIds.add(id);
          }
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new WorkspaceError("STAGE_DATA_UNREADABLE", "暂时无法读取回望记录，原文件未改动。请检查后重试。");
      }
    }

    if (this.shouldWatchIcloud && !this.icloudWatcher) {
      this.icloudWatcher = watchIcloudInbox(this.icloudInboxDirectory, () => {
        this.invalidateInboxDiskCache();
        this.notifySourceChange();
      });
    }
  }

  private persistRegistry(): Promise<void> {
    const snapshot = this.engine.getRegistry();
    const pending = this.writeQueue.then(() => atomicJson(this.registryPath, snapshot));
    this.writeQueue = pending.catch(() => undefined);
    return pending;
  }

  private reflectionState(ideas: GrowingIdea[]): ReflectionStateFile {
    return {
      schemaVersion: 1,
      ideas: structuredClone(ideas),
      ackedEveningNoteIds: [...this.ackedEveningNoteIds].slice(-400),
      ...(this.noteDestinations.size ? { noteDestinations: [...this.noteDestinations.values()].slice(-400) } : {}),
      updatedAt: Date.now(),
    };
  }

  private persistReflectionState(): Promise<void> {
    const pending = this.writeQueue.then(() =>
      atomicJson(this.reflectionStatePath, this.reflectionState(this.reflectionIdeas)));
    this.writeQueue = pending.catch(() => undefined);
    return pending;
  }

  private inboxState(): StageInboxStateFile {
    const cutoff = Date.now() - FLOW_LEDGER_RETENTION_MS;
    return {
      schemaVersion: 2,
      archivedIds: [...this.consumedInboxIds],
      ...(this.keptAdvancements.size ? { keptAdvancementIds: [...this.keptAdvancements] } : {}),
      archivedSignatures: [...this.archivedInboxSignatures],
      trackOverrides: Object.fromEntries(this.trackOverrides.entries()),
      tomorrowCarryover: Object.fromEntries(this.tomorrowCarryover.entries()),
      captureToBlockMap: Object.fromEntries(this.captureToBlockMap.entries()),
      flowLedger: this.flowLedger.filter(row => row.at >= cutoff).slice(0, FLOW_LEDGER_MAX_ENTRIES),
      calibrationLog: this.calibrationLog.slice(-200),
      aiHints: Object.fromEntries(this.aiHints.entries()),
      sweepWindowTime: this.sweepWindowTime,
      updatedAt: Date.now(),
    };
  }

  private persistInboxState(): Promise<void> {
    this.invalidateInboxDiskCache();
    // Do not enqueue a stale pre-transfer index while another save is pending.
    const pending = this.writeQueue.then(async () => {
      const state = this.inboxState();
      this.flowLedger = state.flowLedger ?? [];
      await writeStageInboxState(this.inboxStatePath, state);
    });
    this.writeQueue = pending.catch(() => undefined);
    return pending;
  }

  private persistPendingCaptures(): Promise<void> {
    const pending = this.writeQueue.then(() =>
      writePendingJournalCaptures(this.stateDirectory, this.pendingCaptures));
    this.writeQueue = pending.catch(() => undefined);
    return pending;
  }

  /** Publish only after atomic rename. A failed disk write cannot leak to a polling plugin. */
  private enqueueCapture(capture: PendingJournalCapture): Promise<boolean> {
    const pending = this.writeQueue.then(async () => {
      const target = capture.requestId && this.noteDestinations.get(capture.requestId);
      if (target && (target.graphId !== capture.graphId || target.date !== capture.journalDate ||
          target.digest !== createHash("sha256").update(capture.text).digest("hex"))) {
        throw new WorkspaceError("INVALID_INPUT", "这一笔已写入别处，或原文不同。请先核对日记。");
      }
      if (this.captureToBlockMap.has(capture.captureId) ||
          (capture.requestId && this.ackedEveningNoteIds.has(capture.requestId))) return false;
      const previous = this.pendingCaptures.find(row => row.captureId === capture.captureId);
      if (previous) {
        if (previous.graphId !== capture.graphId || previous.text !== capture.text || previous.journalDate !== capture.journalDate) {
          throw new WorkspaceError("INVALID_INPUT", "这一笔之前的内容或日期不同，请先核对原文。");
        }
        return false;
      }
      await writePendingJournalCaptures(this.stateDirectory, [...this.pendingCaptures, capture]);
      this.pendingCaptures.push(capture);
      return true;
    });
    this.writeQueue = pending.catch(() => undefined);
    return pending;
  }

  private persistJournalSignals(signals: JournalSignalsFile): Promise<void> {
    const pending = this.writeQueue.then(() => this.journalWriter.write(signals));
    this.writeQueue = pending.catch(() => undefined);
    return pending;
  }

  private appendLedgerEntry(input: {
    inboxId: string;
    text: string;
    sourceType: string;
    sourceLabel: string;
    fromPocket: StageInboxPocket;
    destination: StageInboxFlowDestination;
    destinationLabel: string;
    targetId?: string;
    targetTitle?: string;
    reviewFilePath?: string;
    originRef?: string;
    now: number;
  }): StageInboxFlowLedgerEntry {
    const entry: StageInboxFlowLedgerEntry = {
      id: `flow-${input.now.toString(36)}-${randomUUID().slice(0, 6)}`,
      inboxId: input.inboxId,
      text: input.text.slice(0, 200),
      sourceType: input.sourceType,
      sourceLabel: input.sourceLabel,
      fromPocket: input.fromPocket,
      destination: input.destination,
      destinationLabel: input.destinationLabel,
      ...(input.targetId ? { targetId: input.targetId } : {}),
      ...(input.targetTitle ? { targetTitle: input.targetTitle.slice(0, 80) } : {}),
      ...(input.reviewFilePath ? { reviewFilePath: input.reviewFilePath } : {}),
      ...(input.originRef ? { originRef: input.originRef } : {}),
      at: input.now,
    };
    this.flowLedger.unshift(entry);
    if (this.flowLedger.length > FLOW_LEDGER_MAX_ENTRIES) {
      this.flowLedger = this.flowLedger.slice(0, FLOW_LEDGER_MAX_ENTRIES);
    }
    return entry;
  }

  private recordArchivedInboxIds(ids: readonly string[]): boolean {
    if (ids.length === 0) return false;
    let changed = false;
    for (const id of ids) {
      if (!this.consumedInboxIds.has(id)) {
        this.consumedInboxIds.add(id);
        changed = true;
      }
      const sig = this.latestSignatureById.get(id);
      if (sig && !this.archivedInboxSignatures.has(sig)) {
        this.archivedInboxSignatures.add(sig);
        changed = true;
      }
      if (this.tomorrowCarryover.delete(id)) {
        changed = true;
      }
    }
    if (changed) {
      this.invalidateInboxDiskCache();
    }
    return changed;
  }

  private buildJournalInboxItems(signals: JournalSignalsFile | null): StageInboxRawItem[] {
    if (!signals) return [];
    const out: StageInboxRawItem[] = [];
    for (const sig of signals.signals) {
      const id = `logseq-block:${sig.blockUuid}`;
      if (this.consumedInboxIds.has(id)) continue;
      const carryover = this.tomorrowCarryover.get(id);
      const hint = this.aiHints.get(id);
      out.push({
        id,
        text: sig.text,
        status: "open",
        createdAt: sig.updatedAt,
        updatedAt: sig.updatedAt,
        sourceType: "logseq-journal",
        sourceLabel: sig.journalDate ? `Logseq 日记 · ${sig.journalDate}` : "Logseq 日记",
        blockUuid: sig.blockUuid,
        ...(sig.journalDate ? { journalDate: sig.journalDate } : {}),
        ...(sig.pageName ? { pageName: sig.pageName } : {}),
        ...(sig.links && sig.links.length > 0 ? { links: sig.links } : {}),
        originRef: `logseq-block:${sig.blockUuid}`,
        ...(carryover ? { carryoverDays: carryover.days } : {}),
        ...(hint ? { aiHint: hint } : {}),
      });
    }
    return out;
  }

  private buildPendingCaptureItems(graphId?: string): StageInboxRawItem[] {
    const out: StageInboxRawItem[] = [];
    for (const cap of this.pendingCaptures) {
      if (cap.graphId && cap.graphId !== graphId) continue;
      if (cap.kind === "evening-note") continue;
      // Anti-echo: if already flushed to a known blockUuid, skip pending shadow
      if (this.captureToBlockMap.has(cap.captureId)) continue;
      const id = `capture:${cap.captureId}`;
      if (this.consumedInboxIds.has(id)) continue;
      const carryover = this.tomorrowCarryover.get(id);
      const hint = this.aiHints.get(id);
      out.push({
        id,
        text: cap.text,
        status: "open",
        createdAt: cap.createdAt,
        updatedAt: cap.createdAt,
        sourceType: "agent-capture",
        sourceLabel: `${cap.sourceAgent} 收录（待落日记）`,
        journalDate: cap.journalDate,
        ...(cap.pocketHint ? { pocketHint: cap.pocketHint } : {}),
        pendingJournalFlush: true,
        originRef: `capture:${cap.captureId}`,
        ...(carryover ? { carryoverDays: carryover.days } : {}),
        ...(hint ? { aiHint: hint } : {}),
      });
    }
    return out;
  }

  private async readDiskInboxSources(now: number, forceRefresh: boolean): Promise<DiskInbox> {
    if (forceRefresh) {
      this.invalidateInboxDiskCache();
    } else if (
      this.inboxDiskCache
      && this.inboxDiskCache.generation === this.inboxDiskGeneration
      && now >= this.inboxDiskCache.at
      && now - this.inboxDiskCache.at < INBOX_DISK_CACHE_TTL_MS
    ) {
      return { personal: this.inboxDiskCache.personal, icloud: this.inboxDiskCache.icloud };
    } else if (this.inboxDiskInFlight && this.inboxDiskInFlight.generation === this.inboxDiskGeneration) {
      return this.inboxDiskInFlight.promise;
    }

    const generation = this.inboxDiskGeneration;
    const promise = Promise.all([
      readPersonalInboxReadOnly(this.inboxDirectory, this.consumedInboxIds, now),
      scanIcloudInbox({
        directory: this.icloudInboxDirectory,
        files: this.voiceFiles,
        archivedIds: this.consumedInboxIds,
        archivedSignatures: this.archivedInboxSignatures,
        now,
        ...(this.icloudFsOps ? { fsOps: this.icloudFsOps } : {}),
      }),
    ]).then(([personal, icloud]) => {
      if (this.inboxDiskGeneration !== generation) return this.readDiskInboxSources(Date.now(), false);
      this.inboxDiskCache = { at: now, generation, personal, icloud };
      return { personal, icloud };
    }).finally(() => {
      if (this.inboxDiskInFlight?.promise === promise) {
        this.inboxDiskInFlight = null;
      }
    });
    this.inboxDiskInFlight = { generation, promise };
    return promise;
  }

  private async loadSources(now = Date.now(), forceRefresh = false) {
    await this.ensureLoaded();
    const [catalog, { personal, icloud }] = await Promise.all([
      this.catalog.read(),
      this.readDiskInboxSources(now, forceRefresh),
    ]);
    for (const [id, sig] of icloud.signatureById) {
      this.latestSignatureById.set(id, sig);
    }
    const graph = await this.inboxGraph();
    const signals = this.journalFor(graph);
    const journalItems = this.buildJournalInboxItems(signals);
    const pendingCaptureItems = this.buildPendingCaptureItems(graph.graphId);
    const seen = new Set<string>();
    const inbox: StageInboxRawItem[] = [];
    for (const item of [...pendingCaptureItems, ...icloud.items, ...journalItems, ...personal.items]) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      const carryover = this.tomorrowCarryover.get(item.id);
      const hint = this.aiHints.get(item.id);
      inbox.push({
        ...item,
        ...(carryover && !item.carryoverDays ? { carryoverDays: carryover.days } : {}),
        ...(hint && !item.aiHint ? { aiHint: hint } : {}),
      });
    }
    inbox.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
    const inboxDiagnostics: StageInboxDiagnostics = {
      icloud: icloud.diagnostic,
      personalInbox: personal.diagnostic,
      logseqJournal: {
        source: "logseq-journal",
        directory: graph.graphPath ?? graph.graphName ?? "Logseq",
        status: signals ? "ok" : "missing",
        itemCount: journalItems.length,
        checkedAt: signals?.updatedAt ?? now,
        ...(signals ? {} : { message: "正在等待当前图谱的日记。" }),
      },
      agentSpool: {
        source: "agent-spool",
        directory: join(this.stateDirectory, "stage-pending-journal.json"),
        status: "ok",
        itemCount: pendingCaptureItems.length,
        checkedAt: now,
        ...(pendingCaptureItems.length > 0
          ? { message: `有 ${pendingCaptureItems.length} 条离线 Agent 收录待 Logseq 上线后自动补写进日记。` }
          : {}),
      },
    };
    return { catalog, inbox, inboxDiagnostics, graph };
  }

  async inboxStatus(): Promise<StageInboxDiagnostics> {
    const { inboxDiagnostics } = await this.loadSources(Date.now(), true);
    return inboxDiagnostics;
  }

  async snapshot(): Promise<StageSnapshot> {
    // Direct consumers (MCP and actions) get their own objects; HTTP pollers
    // can take the immutable JSON path without cloning an entire graph.
    return structuredClone(await this.composeSnapshot());
  }

  async snapshotJson(): Promise<Buffer> {
    return this.projection.encode(await this.composeSnapshot());
  }

  private async updateViewport(action: ViewportAction, now: number): Promise<void> {
    await this.ensureLoaded();
    const before = this.engine.getVersion();
    this.engine.setViewport(action.viewport, action.source, now);
    this.projection.viewportChanged(before, this.engine.getVersion());
  }

  // This is the sole non-durable Stage action fast path. Mutating actions
  // still resolve through applyAction and its commit/receipt machinery.
  async viewportSnapshotJson(action: ViewportAction): Promise<Buffer> {
    await this.updateViewport(action, Date.now());
    if (this.sseClients.size || this.waiters.size) {
      return Buffer.from(JSON.stringify(await this.broadcast()));
    }
    return this.snapshotJson();
  }

  private async composeSnapshot(): Promise<StageSnapshot> {
    const now = Date.now();
    const today = dateKeyFromMs(now);
    const [{ catalog, inbox, inboxDiagnostics, graph }, { timeSnapshot, todayFocus }] = await Promise.all([
      this.loadSources(now),
      this.timeHub.snapshotWithHistory(now),
    ]);
    const cutoff = now - FLOW_LEDGER_RETENTION_MS;
    const recentLedger = this.flowLedger.filter((entry) => entry.at >= cutoff).slice(0, 50).map(entry => {
      const copy = { ...entry };
      delete copy.proof;
      return copy;
    });
    const activeGraphId = graph.graphId || (!this.reportedGraph ? catalog[0]?.graphId : undefined);
    const todayJournal = activeGraphId ? this.todayJournalByGraph.get(activeGraphId) : undefined;
    const pendingNoteIds = this.pendingCaptures
      .filter(
        (c) =>
          c.kind === "evening-note"
          && Boolean(c.requestId)
          && (!activeGraphId || c.graphId === activeGraphId)
          && !this.captureToBlockMap.has(c.captureId),
      )
      .map((c) => c.requestId!);
    const yesterday = offsetDate(today, -1);
    const acknowledgedNoteIds = [...this.noteDestinations.values()]
      .filter(note => activeGraphId === note.graphId && (note.date === today || note.date === yesterday))
      .slice(-16).map(note => note.requestId);
    const reflection = reflectToday({
      date: today,
      ...(activeGraphId ? { graphId: activeGraphId } : {}),
      focus: todayFocus,
      voice: inbox,
      ledger: recentLedger,
      ...(activeGraphId && todayJournal && todayJournal.date === today
        ? { journal: { graphId: activeGraphId, blocks: todayJournal.blocks } }
        : {}),
      ideas: this.reflectionIdeas,
      pendingNoteIds,
      ...(acknowledgedNoteIds.length ? { acknowledgedNoteIds } : {}),
    });
    return this.projection.compose(this.engine, {
      catalog, inbox, now, appUrl: this.appUrl, inboxDiagnostics, time: timeSnapshot,
      trackOverrides: Object.fromEntries(this.trackOverrides.entries()),
      flowLedger: recentLedger,
      sweepWindowTime: this.sweepWindowTime,
      reflection,
    });
  }

  private async broadcast(): Promise<StageSnapshot> {
    const snap = await this.snapshot();
    const payload = this.sseClients.size ? `event: stage\ndata: ${JSON.stringify(snap)}\n\n` : "";
    for (const res of [...this.sseClients]) {
      if (res.destroyed || res.writableEnded) {
        this.sseClients.delete(res);
        continue;
      }
      try {
        res.write(payload);
      } catch {
        this.sseClients.delete(res);
      }
    }
    for (const waiter of [...this.waiters]) {
      if (snap.version > waiter.sinceVersion) {
        clearTimeout(waiter.timer);
        this.waiters.delete(waiter);
        waiter.resolve(snap);
      }
    }
    return snap;
  }

  async subscribeSse(response: ServerResponse): Promise<void> {
    response.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-store",
      connection: "keep-alive",
    });
    this.sseClients.add(response);
    response.on("close", () => {
      this.sseClients.delete(response);
    });
    const initial = await this.snapshot();
    if (!response.destroyed && !response.writableEnded) {
      response.write(`event: stage\ndata: ${JSON.stringify(initial)}\n\n`);
    }
  }

  async waitForUpdate(sinceVersion: number, signal?: AbortSignal, timeoutMs = 25_000): Promise<StageSnapshot> {
    const current = await this.snapshot();
    if (current.version > sinceVersion) return current;
    return await new Promise<StageSnapshot>((resolveWait) => {
      const waiter: Waiter = {
        sinceVersion,
        resolve: resolveWait,
        timer: setTimeout(() => {
          this.waiters.delete(waiter);
          void this.snapshot().then(resolveWait);
        }, timeoutMs),
      };
      this.waiters.add(waiter);
      signal?.addEventListener(
        "abort",
        () => {
          if (this.waiters.delete(waiter)) {
            clearTimeout(waiter.timer);
            resolveWait(current);
          }
        },
        { once: true },
      );
    });
  }

  private async reviewDirectory(graphPath?: string): Promise<string> {
    const workspace = await resolveStageWorkspace(this.stateDirectory, graphPath ? { graphPath } : {}, this.configuredWorkspaceDirectory);
    if (graphPath && workspace.source === "fallback") {
      throw new WorkspaceError("GRAPH_SCOPE_CHANGED", "当前图谱的复盘目录无法确认，未写入。");
    }
    return workspace.stageWorkspaceDir;
  }

  private inboxAliases(id: string): string[] {
    const ids = new Set([id]);
    for (const [capture, block] of this.captureToBlockMap) {
      if (id === "capture:" + capture || id === "logseq-block:" + block) {
        ids.add("capture:" + capture);
        ids.add("logseq-block:" + block);
      }
    }
    return [...ids];
  }

  // The received card is a view over the original source. Do not remove a
  // destination if returning the card would merely unhide a now missing source.
  private async canRestoreCard(ids: readonly string[], now: number, graph: StageGraphLocation): Promise<boolean> {
    if (ids.some(id => id.startsWith("logseq-block:") || id.startsWith("capture:"))) {
      return Boolean(this.journalFor(graph)?.signals.some(row => ids.includes("logseq-block:" + row.blockUuid)) ||
        this.pendingCaptures.some(row => row.kind !== "evening-note" && (!row.graphId || graph.graphId === row.graphId) &&
          ids.includes("capture:" + row.captureId)));
    }
    if (ids.some(id => id.startsWith("icloud:"))) {
      const current = await scanIcloudInbox({
        directory: this.icloudInboxDirectory, archivedIds: new Set(), archivedSignatures: new Set(), now,
        ...(this.icloudFsOps ? { fsOps: this.icloudFsOps } : {}),
      });
      return ids.some(id => current.signatureById.has(id));
    }
    const personal = await readPersonalInboxReadOnly(this.inboxDirectory, new Set(), now);
    return personal.items.some(item => ids.includes(item.id));
  }

  private storeTransfer(entry: StoredFlow, aliases: readonly string[], file?: FlowFileChange): Promise<void> {
    const pending = this.writeQueue.then(async () => {
      const next = this.inboxState();
      const archived = new Set(next.archivedIds);
      const signatures = new Set(next.archivedSignatures);
      const ledger = next.flowLedger ?? [];
      if (entry.undone) {
        for (const id of aliases) {
          archived.delete(id);
          const sig = this.latestSignatureById.get(id);
          if (sig) signatures.delete(sig);
        }
        if (entry.destination === "area-advancement" && entry.keptDestination) {
          next.keptAdvancementIds = this.engine.getRegistry().advancements.filter(row =>
            this.keptAdvancements.has(row.id) || (row.sourceInboxId && aliases.includes(row.sourceInboxId))
          ).map(row => row.id);
        }
        if (entry.destination === "sweep-tomorrow") {
          for (const id of aliases) delete next.tomorrowCarryover?.[id];
        }
        next.flowLedger = ledger.map(row => row.id === entry.id ? entry : row);
      } else {
        archived.add(entry.inboxId);
        const sig = this.latestSignatureById.get(entry.inboxId);
        if (sig) signatures.add(sig);
        delete next.tomorrowCarryover?.[entry.inboxId];
        next.flowLedger = [entry, ...ledger].slice(0, FLOW_LEDGER_MAX_ENTRIES);
      }
      next.archivedIds = [...archived];
      next.archivedSignatures = [...signatures];
      await commitInboxFlow(this.inboxStatePath, next, file);
      this.consumedInboxIds = archived;
      this.keptAdvancements = new Set(next.keptAdvancementIds);
      this.archivedInboxSignatures = signatures;
      this.tomorrowCarryover = new Map(Object.entries(next.tomorrowCarryover ?? {}));
      this.flowLedger = next.flowLedger;
      this.invalidateInboxDiskCache();
    });
    this.writeQueue = pending.catch(() => undefined);
    return pending;
  }

  private async transfer(
    action: InboxPlacement | Extract<StageUserAction, { type: "undo-ledger-entry" | "archive-to-review" }>,
    principal: "logseq" | "standalone",
  ) {
    const now = Date.now();
    const { inbox, graph } = await this.loadSources(now, true);
    const graphId = graph.graphId || "";
    const scope = { principal, graphId };
    if (action.type === "undo-ledger-entry") {
      const entry = this.flowLedger.find(row => row.id === action.entryId);
      if (!entry || entry.undone || entry.at < now - FLOW_LEDGER_RETENTION_MS) rejectFlow("已撤回或找不到这条记录。");
      const aliases = this.inboxAliases(entry.inboxId);
      if (this.flowLedger.find(row => !row.undone && aliases.includes(row.inboxId))?.id !== entry.id) {
        rejectFlow("这条收件后来又有变化，请先查看最近一次去向。");
      }
      if (entry.proof?.graphId && entry.proof.graphId !== graphId) {
        throw new WorkspaceError("GRAPH_SCOPE_CHANGED", "已切换图谱，请回到原图谱再撤回。");
      }
      if (!await this.canRestoreCard(aliases, now, graph)) rejectFlow("暂时找不到原卡，未改动收件和去向。");
      const keep = action.keepDestination === true;
      const save = (file?: FlowFileChange) => this.storeTransfer({
        ...entry, undone: true, ...(keep ? { keptDestination: true } : {}),
      }, aliases, file);
      let reason: string | undefined;
      if (keep) await save();
      else if (entry.destination === "weekly-review") {
        const file = await undoWeeklyReview(await this.reviewDirectory(graph.graphPath), entry);
        if (typeof file === "string") reason = file;
        else await save(file);
      } else if (entry.destination === "area-advancement") {
        reason = "这条收件曾放入领域。";
      } else if (["week-move", "day-slot", "released"].includes(entry.destination)) {
        reason = await this.timeHub.transferInbox(entry, aliases, now, scope, save);
      } else await save();
      if (reason) {
        const message = reason + (reason.startsWith("没找到") ? "只放回收件？" :
          entry.destination === "area-advancement" ? "保留领域记录，只放回收件？" :
          entry.destination === "weekly-review" ? "保留复盘原文，只放回收件？" : "保留安排，只放回收件？");
        // Reply only to the caller. Never broadcast a confirmation to other tabs.
        return { snapshot: { ...await this.snapshot(), ledgerConflict: { entryId: entry.id, message } }, archivedInboxIds: [] };
      }
      this.engine.touchVersion();
      return { snapshot: await this.broadcast(), archivedInboxIds: [] };
    }

    const id = action.type === "archive-to-review" ? action.inboxId : action.sourceInboxId;
    const aliases = typeof id === "string" ? this.inboxAliases(id) : [];
    if (aliases.some(row => row.startsWith("logseq-block:")) && !this.journalFor(graph)) {
      throw new WorkspaceError("GRAPH_SCOPE_CHANGED", "还没收到当前图谱的日记，请稍后刷新。");
    }
    const target = inbox.find(row => row.id === id) ?? inbox.find(row => aliases.includes(row.id));
    if (!target) {
      const previous = this.flowLedger.find(row => aliases.includes(row.inboxId) && !row.undone);
      if (previous) rejectFlow("这条收件已经处理过：" + previous.destinationLabel + "。");
      rejectFlow("未找到这条收件，请刷新后再试。");
    }
    const source = {
      id: "flow-" + randomUUID(), inboxId: target.id,
      text: target.text.slice(0, 200), sourceType: target.sourceType ?? "manual",
      sourceLabel: target.sourceLabel ?? "收件", at: now,
      fromPocket: classifyInboxItem(target, this.trackOverrides.get(target.id)).pocket,
      ...(target.originRef ? { originRef: target.originRef } : {}),
    };
    const save = (file?: FlowFileChange, destination?: PlacementTarget & { reviewFilePath?: string }) => {
      if (!destination?.proof || !file) rejectFlow("没有找到真实去向，未移走收件。");
      return this.storeTransfer({
        ...source, ...destination, proof: { ...destination.proof, ...(graphId ? { graphId } : {}) },
      }, aliases, file);
    };
    let reviewFilePath: string | undefined;
    if (action.type === "archive-to-review") {
      if (this.flowLedger.some(row => aliases.includes(row.inboxId) && row.destination === "weekly-review" &&
          (row.keptDestination || (row.undone && !row.proof)) && isoWeekKeyFromMs(row.at) === isoWeekKeyFromMs(now))) {
        rejectFlow("本周复盘里已保留原记录，没再写一份。");
      }
      // A possible match is not a user-confirmed backlink.
      const snap = action.areaId || action.projectWorkKey ? await this.snapshot() : undefined;
      const area = snap?.areas.find(row => row.id === action.areaId);
      const project = snap?.areas.flatMap(row => row.projects).find(row => row.workKey === action.projectWorkKey);
      const written = await prepareWeeklyReview({
        directory: await this.reviewDirectory(graph.graphPath), inboxId: target.id, aliases,
        summary: action.summary?.trim() || target.text, sourceLabel: source.sourceLabel,
        areaName: area?.name, projectTitle: project?.title, now,
      });
      reviewFilePath = written.file.path;
      await save(written.file, {
        destination: "weekly-review", destinationLabel: "已写入 " + written.title,
        targetId: written.id, targetTitle: written.title, proof: written.proof, reviewFilePath,
      });
    } else {
      if (action.workRef?.kind === "logseq" && action.workRef.graphId !== graphId) {
        throw new WorkspaceError("GRAPH_SCOPE_CHANGED", "这项工作不在当前图谱。");
      }
      await this.timeHub.transferInbox({ ...action, sourceInboxId: target.id }, aliases, now, scope, save);
    }
    this.engine.touchVersion();
    return { snapshot: await this.broadcast(), archivedInboxIds: [target.id], ...(reviewFilePath ? { reviewFilePath } : {}) };
  }

  private withInbox<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.inboxQueue.then(operation);
    this.inboxQueue = pending.catch(() => undefined);
    return pending;
  }

  async applyAction(action: StageUserAction, principal: "logseq" | "standalone" = "standalone"): Promise<{
    snapshot: StageSnapshot;
    archivedInboxIds: string[];
    warning?: string;
    reviewFilePath?: string;
    activatedLogseq?: { activated: boolean; appPath: string | null; pid: number | null };
  }> {
    const command = action.type === "time" ? action.action : action;
    if (command.type === "archive-to-review" || command.type === "undo-ledger-entry" ||
        ((command.type === "add-week-move" || command.type === "place-day-item") && command.sourceInboxId !== undefined)) {
      return this.withInbox(() => this.withWorkspace(() => this.transfer(command, principal)));
    }
    if (["archive-inbox-items", "archive-cooled-inbox", "drop-inbox", "sweep-complete",
         "set-inbox-pocket", "undo", "resolve-proposals"].includes(action.type)) {
      return this.withInbox(() => this.applyStageAction(action, principal));
    }
    return this.applyStageAction(action, principal);
  }

  private async applyStageAction(action: StageUserAction, principal: "logseq" | "standalone"): Promise<{
    snapshot: StageSnapshot;
    archivedInboxIds: string[];
    warning?: string;
    reviewFilePath?: string;
    activatedLogseq?: { activated: boolean; appPath: string | null; pid: number | null };
  }> {
    const now = Date.now();
    if (action.type === "time") {
      await this.ensureLoaded();
      const command = action.action;
      const timeResult = (command.type === "add-week-move" || command.type === "place-day-item") && command.requestId !== undefined
        ? await this.withWorkspace(async () => this.timeHub.applyAction(command, now, {
          principal, graphId: (await this.inboxGraph()).graphId || "",
        }))
        : await this.timeHub.applyAction(command, now);
      if (timeResult.replayed) return { snapshot: await this.snapshot(), archivedInboxIds: [] };
      if (action.action.type === "create-calendar-shield" && !timeResult.shield) {
        throw new WorkspaceError("CALENDAR_WRITE_FAILED", timeResult.warning ?? "日历未写入。");
      }
      this.engine.touchVersion();
      const snapshot = await this.broadcast();
      return {
        snapshot,
        archivedInboxIds: [],
        ...(timeResult.warning ? { warning: timeResult.warning } : {}),
        ...(timeResult.activatedLogseq ? { activatedLogseq: timeResult.activatedLogseq } : {}),
      };
    }

    if (action.type === "save-evening-note") {
      await this.ensureLoaded();
      const requestId = typeof action.requestId === "string" ? action.requestId.trim() : "";
      const rawText = typeof action.text === "string" ? action.text : "";
      if (!requestId || requestId.length > 128 || !validDate(action.date) || !rawText.trim() || rawText.length > 32_000) {
        throw new WorkspaceError("INVALID_INPUT", "请检查日期和手记内容，单篇最多 32000 字。");
      }
      const liveGraphId = (await this.inboxGraph()).graphId;
      if (action.graphId && liveGraphId && action.graphId !== liveGraphId) {
        throw new WorkspaceError("GRAPH_SCOPE_CHANGED", "当前图谱已切换，请刷新后再保存手记。");
      }
      const targetGraphId = action.graphId || liveGraphId;
      if (!targetGraphId) {
        throw new WorkspaceError("GRAPH_SCOPE_CHANGED", "未检测到当前活跃图谱，请先打开 Logseq 图谱。");
      }
      const captureId = `evening:${requestId}`;
      const appended = await this.enqueueCapture({
        captureId,
        kind: "evening-note",
        requestId,
        graphId: targetGraphId,
        text: rawText,
        formattedLine: rawText,
        sourceAgent: "user",
        journalDate: action.date,
        createdAt: now,
      });
      if (appended) {
        this.wakePendingPollWaiters();
        this.engine.touchVersion();
      }
      const snapshot = await this.broadcast();
      return { snapshot, archivedInboxIds: [] };
    }

    if (action.type === "append-idea-note") {
      await this.ensureLoaded();
      const entryId = typeof action.entryId === "string" ? action.entryId.trim() : "";
      const cleanText = typeof action.text === "string" ? action.text.trim() : "";
      if (!entryId || entryId.length > 128 || !cleanText || cleanText.length > 600) {
        throw new WorkspaceError("INVALID_INPUT", "请写下 1 至 600 字的想法。");
      }
      const pending = this.writeQueue.then(async () => {
        const previous = this.reflectionIdeas.flatMap(idea => idea.entries).find(e => e.id === entryId);
        if (previous && previous.text !== cleanText) throw new WorkspaceError("INVALID_INPUT", "想法内容已变化，请先核对。");
        const nextIdeas = growIdea(this.reflectionIdeas, {
          ...(action.ideaId ? { ideaId: action.ideaId } : {}),
          id: entryId,
          date: dateKeyFromMs(now),
          text: cleanText,
        });
        if (nextIdeas !== this.reflectionIdeas) {
          await atomicJson(this.reflectionStatePath, this.reflectionState(nextIdeas));
          this.reflectionIdeas = nextIdeas;
          this.engine.touchVersion();
        }
      });
      this.writeQueue = pending.catch(() => undefined);
      await pending;
      const snapshot = await this.broadcast();
      return { snapshot, archivedInboxIds: [] };
    }

    if (action.type === "set-viewport") {
      await this.updateViewport(action, now);
      return { snapshot: await this.broadcast(), archivedInboxIds: [] };
    }
    const { catalog, inbox } = await this.loadSources(now, true);
    const overridesObj = Object.fromEntries(this.trackOverrides.entries());

    if (action.type === "set-inbox-pocket") {
      const target = inbox.find((i) => i.id === action.inboxId);
      if (!target) {
        return { snapshot: await this.snapshot(), archivedInboxIds: [], warning: "未找到对应的随想条目。" };
      }
      const prevCls = classifyInboxItem(target, this.trackOverrides.get(target.id));
      this.trackOverrides.set(target.id, action.pocket);
      this.calibrationLog.push({
        inboxId: target.id,
        fromPocket: prevCls.pocket,
        toPocket: action.pocket,
        ...(prevCls.prefixDetected ? { prefixDetected: prevCls.prefixDetected } : {}),
        sourceType: target.sourceType ?? "manual",
        at: now,
      });
      if (this.calibrationLog.length > 200) this.calibrationLog = this.calibrationLog.slice(-200);
      await this.persistInboxState();
      this.engine.touchVersion();
      const snapshot = await this.broadcast();
      return { snapshot, archivedInboxIds: [] };
    }

    if (action.type === "sweep-complete") {
      const target = inbox.find((i) => i.id === action.inboxId);
      if (!target) {
        return { snapshot: await this.snapshot(), archivedInboxIds: [], warning: "未找到对应的小尾巴条目。" };
      }
      const cls = classifyInboxItem(target, this.trackOverrides.get(target.id));
      if (action.disposition === "done") {
        this.recordArchivedInboxIds([target.id]);
        this.appendLedgerEntry({
          inboxId: target.id,
          text: target.text,
          sourceType: target.sourceType ?? "manual",
          sourceLabel: target.sourceLabel ?? "Inbox",
          fromPocket: cls.pocket,
          destination: "sweep-done",
          destinationLabel: "清扫完成",
          ...(target.originRef ? { originRef: target.originRef } : {}),
          now,
        });
        await this.persistInboxState();
        this.engine.touchVersion();
        const snapshot = await this.broadcast();
        return { snapshot, archivedInboxIds: [target.id] };
      }
      const todayKey = dateKeyFromMs(now);
      const prevCarry = this.tomorrowCarryover.get(target.id);
      const nextDays = prevCarry
        ? prevCarry.lastDeferredDate === todayKey
          ? prevCarry.days
          : prevCarry.days + 1
        : 1;
      this.tomorrowCarryover.set(target.id, {
        inboxId: target.id,
        firstDeferredDate: prevCarry?.firstDeferredDate ?? todayKey,
        lastDeferredDate: todayKey,
        days: nextDays,
      });
      this.appendLedgerEntry({
        inboxId: target.id,
        text: target.text,
        sourceType: target.sourceType ?? "manual",
        sourceLabel: target.sourceLabel ?? "Inbox",
        fromPocket: cls.pocket,
        destination: "sweep-tomorrow",
        destinationLabel: nextDays >= 2 ? `已顺延 ${nextDays} 天` : "锁进明日",
        ...(target.originRef ? { originRef: target.originRef } : {}),
        now,
      });
      await this.persistInboxState();
      this.engine.touchVersion();
      const snapshot = await this.broadcast();
      return { snapshot, archivedInboxIds: [] };
    }


    if (action.type === "refine-inbox-ai") {
      const currentSnap = await this.snapshot();
      const targets =
        action.inboxIds && action.inboxIds.length > 0
          ? currentSnap.inbox.filter((i) => action.inboxIds!.includes(i.id))
          : currentSnap.inbox;
      const refined = await refineInboxItemsWithFastModel({
        stateDirectory: this.stateDirectory,
        items: targets,
        ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
        now,
      });
      if ("error" in refined) {
        return { snapshot: currentSnap, archivedInboxIds: [], warning: refined.error };
      }
      for (const [id, hint] of Object.entries(refined.hints)) {
        this.aiHints.set(id, hint);
      }
      await this.persistInboxState();
      this.engine.touchVersion();
      const snapshot = await this.broadcast();
      return { snapshot, archivedInboxIds: [] };
    }

    if (action.type === "drop-inbox") {
      const aliases = this.inboxAliases(action.inboxId);
      if (this.engine.getRegistry().advancements.some(row => row.sourceInboxId && aliases.includes(row.sourceInboxId))) {
        rejectFlow("领域里已有这条记录，没再放一份。");
      }
    }
    const prevAdvInboxIds =
      action.type === "undo"
        ? new Set(this.engine.getRegistry().advancements.filter(a => !this.keptAdvancements.has(a.id))
          .map(a => a.sourceInboxId).filter((id): id is string => Boolean(id)))
        : null;
    const result = this.engine.applyUserAction(action, {
      catalog,
      inbox,
      now,
      trackOverrides: overridesObj,
    });
    let inboxStateChanged = this.recordArchivedInboxIds(result.archivedInboxIds);

    // Log processed inbox items to the 7-day Flow Ledger
    if (result.archivedInboxIds.length > 0) {
      const inboxById = new Map(inbox.map((i) => [i.id, i]));
      const areasById = new Map(this.engine.getRegistry().areas.map((a) => [a.id, a]));
      for (const id of result.archivedInboxIds) {
        const rawItem = inboxById.get(id);
        if (!rawItem) continue;
        const cls = classifyInboxItem(rawItem, this.trackOverrides.get(id));
        if (action.type === "drop-inbox") {
          const areaName = areasById.get(action.areaId)?.name;
          const target = this.engine.getRegistry().advancements.find(row => row.sourceInboxId === id);
          this.appendLedgerEntry({
            inboxId: id,
            text: rawItem.text,
            sourceType: rawItem.sourceType ?? "manual",
            sourceLabel: rawItem.sourceLabel ?? "Inbox",
            fromPocket: cls.pocket,
            destination: "area-advancement",
            destinationLabel: areaName ? `已放入「${areaName}」` : "已放入领域",
            ...(target ? { targetId: target.id } : {}),
            ...(areaName ? { targetTitle: areaName } : {}),
            ...(rawItem.originRef ? { originRef: rawItem.originRef } : {}),
            now,
          });
          inboxStateChanged = true;
        } else if (action.type === "archive-inbox-items" || action.type === "archive-cooled-inbox") {
          this.appendLedgerEntry({
            inboxId: id,
            text: rawItem.text,
            sourceType: rawItem.sourceType ?? "manual",
            sourceLabel: rawItem.sourceLabel ?? "Inbox",
            fromPocket: cls.pocket,
            destination: "released",
            destinationLabel: "已从收件归档",
            ...(rawItem.originRef ? { originRef: rawItem.originRef } : {}),
            now,
          });
          inboxStateChanged = true;
        }
      }
    }

    if (action.type === "undo" && prevAdvInboxIds) {
      const nextAdvInboxIds = new Set(
        this.engine.getRegistry().advancements.filter(a => !this.keptAdvancements.has(a.id))
          .map(a => a.sourceInboxId).filter((id): id is string => Boolean(id)),
      );
      for (const oldId of prevAdvInboxIds) {
        if (!nextAdvInboxIds.has(oldId)) {
          if (this.consumedInboxIds.delete(oldId)) inboxStateChanged = true;
          const sig = this.latestSignatureById.get(oldId);
          if (sig && this.archivedInboxSignatures.delete(sig)) inboxStateChanged = true;
        }
      }
      for (const id of nextAdvInboxIds) {
        if (!this.consumedInboxIds.has(id)) {
          this.consumedInboxIds.add(id);
          inboxStateChanged = true;
        }
      }
    }
    if (result.mutatedRegistry) {
      await this.persistRegistry();
    }
    if (inboxStateChanged) {
      await this.persistInboxState();
    }
    const snapshot = await this.broadcast();
    return { snapshot, archivedInboxIds: result.archivedInboxIds };
  }

  // ==================== LOGSEQ JOURNAL RECALL & AGENT CAPTURE SPOOL ====================

  async publishJournalSignals(input: {
    graphId: string;
    graphName: string;
    graphPath?: string;
    signals: JournalInboxSignalRecord[];
    todayJournal?: { date: string; blocks: JournalTraceSource[] };
  }): Promise<{ accepted: number; pendingCaptures: number }> {
    return this.withInbox(() => this.withWorkspace(() => this.publishScopedJournal(input)));
  }

  private async publishScopedJournal(input: Parameters<StageHub["publishJournalSignals"]>[0]) {
    await this.ensureLoaded();
    const report = await this.readActiveGraph();
    const graphId = input.graphId;
    const source = stageGraphLocation({ graphId, graphName: input.graphName, graphPath: input.graphPath });
    if (this.reportedGraph && (graphId !== report.graphId ||
        (report.graphPath && source.graphPath && report.graphPath !== source.graphPath))) {
      return { accepted: 0, pendingCaptures: 0 };
    }
    this.lastPluginHeartbeatAt = Date.now();
    const previous = this.journalSignals;
    const normalized: JournalSignalsFile = {
      schemaVersion: 1,
      graphId,
      graphName: input.graphName.slice(0, 128),
      ...(source.graphPath ? { graphPath: source.graphPath } : {}),
      updatedAt: Date.now(),
      signals: input.signals.slice(0, 200).map((s) => ({
        blockUuid: s.blockUuid.slice(0, 128),
        journalDate: s.journalDate.slice(0, 16),
        pageName: s.pageName.slice(0, 128),
        text: s.text.replace(/\s+/gu, " ").trim().slice(0, 400),
        ...(s.links && s.links.length > 0 ? { links: s.links.slice(0, 12) } : {}),
        updatedAt: Number.isFinite(s.updatedAt) ? s.updatedAt : Date.now(),
      })),
    };
    const signalsChanged = previous?.graphId !== normalized.graphId || previous.graphName !== normalized.graphName ||
      previous.graphPath !== normalized.graphPath || !isDeepStrictEqual(previous.signals, normalized.signals);
    // Commit before publishing. Failed writes cannot become a read hit, even
    // if a later heartbeat contains exactly the same normalized signals.
    if (signalsChanged || !await this.journalWriter.isCurrent()) {
      await this.persistJournalSignals(normalized);
    }
    this.journalSignals = normalized;
    let journalChanged = false;
    if (input.todayJournal && typeof input.todayJournal.date === "string" && Array.isArray(input.todayJournal.blocks)) {
      const cleanBlocks: JournalTraceSource[] = input.todayJournal.blocks
        .filter((b) => Boolean(b && typeof b.blockUuid === "string" && b.blockUuid && typeof b.text === "string" && b.text.trim()))
        .slice(0, 80)
        .map((b) => ({
          blockUuid: b.blockUuid.slice(0, 128),
          text: b.text.slice(0, 8000),
          ...(typeof b.at === "number" && Number.isFinite(b.at) ? { at: b.at } : {}),
        }));
      const prevJournal = this.todayJournalByGraph.get(graphId);
      const nextJournal = { date: input.todayJournal.date.slice(0, 16), blocks: cleanBlocks };
      if (!isDeepStrictEqual(prevJournal, nextJournal)) {
        this.todayJournalByGraph.set(graphId, nextJournal);
        journalChanged = true;
      }
    }
    if (signalsChanged || journalChanged) this.notifySourceChange();
    return {
      accepted: normalized.signals.length,
      pendingCaptures: this.filterPendingCapturesForGraph(graphId).length,
    };
  }

  private filterPendingCapturesForGraph(graphId?: string): PendingJournalCapture[] {
    return this.pendingCaptures.filter((c) => {
      if (this.captureToBlockMap.has(c.captureId)) return false;
      if (c.graphId) {
        return Boolean(graphId && c.graphId === graphId);
      }
      return true;
    });
  }

  async getPendingJournalCaptures(graphId?: string): Promise<PendingJournalCapture[]> {
    await this.ensureLoaded();
    this.lastPluginHeartbeatAt = Date.now();
    return structuredClone(this.filterPendingCapturesForGraph(graphId));
  }

  async waitForPendingJournalCaptures(
    signal?: AbortSignal,
    timeoutMs = 20_000,
    graphId?: string,
  ): Promise<PendingJournalCapture[]> {
    await this.ensureLoaded();
    this.lastPluginHeartbeatAt = Date.now();
    const immediate = this.filterPendingCapturesForGraph(graphId);
    if (immediate.length > 0) return structuredClone(immediate);
    return await new Promise<PendingJournalCapture[]>((resolveWait) => {
      const waiter: PendingCapturePollWaiter = {
        ...(graphId ? { graphId } : {}),
        resolve: resolveWait,
        timer: setTimeout(() => {
          this.pendingPollWaiters.delete(waiter);
          resolveWait([]);
        }, timeoutMs),
      };
      this.pendingPollWaiters.add(waiter);
      signal?.addEventListener(
        "abort",
        () => {
          if (this.pendingPollWaiters.delete(waiter)) {
            clearTimeout(waiter.timer);
            resolveWait([]);
          }
        },
        { once: true },
      );
    });
  }

  private wakePendingPollWaiters(): void {
    for (const waiter of [...this.pendingPollWaiters]) {
      const matched = this.filterPendingCapturesForGraph(waiter.graphId);
      if (matched.length === 0) continue;
      clearTimeout(waiter.timer);
      this.pendingPollWaiters.delete(waiter);
      waiter.resolve(structuredClone(matched));
    }
  }

  async ackPendingJournalCapture(input: {
    captureId: string;
    blockUuid: string;
    pageName: string;
    journalDate: string;
    graphId?: string;
  }): Promise<{ acknowledged: boolean; remaining: number }> {
    return this.withInbox(() => this.withWorkspace(() => this.ackScopedCapture(input)));
  }

  private async ackScopedCapture(input: Parameters<StageHub["ackPendingJournalCapture"]>[0]) {
    await this.ensureLoaded();
    const graph = await this.inboxGraph();
    this.lastPluginHeartbeatAt = Date.now();
    const idx = this.pendingCaptures.findIndex((c) => c.captureId === input.captureId);
    const queued = this.pendingCaptures[idx];
    if (!queued && input.captureId.startsWith("evening:")) {
      const known = this.noteDestinations.get(input.captureId.slice("evening:".length));
      if (!known || known.graphId !== input.graphId || known.date !== input.journalDate ||
          known.requestId !== input.blockUuid) return { acknowledged: false, remaining: this.pendingCaptures.length };
      await this.persistReflectionState();
      return { acknowledged: true, remaining: this.pendingCaptures.length };
    }
    if (queued?.kind === "evening-note" &&
        (queued.graphId !== input.graphId || queued.journalDate !== input.journalDate ||
         queued.requestId !== input.blockUuid)) {
      throw new WorkspaceError("GRAPH_SCOPE_CHANGED", "图谱、日期或原块不一致，手记仍在等待写入。");
    }
    if (queued?.graphId && queued.graphId !== input.graphId) {
      throw new WorkspaceError("GRAPH_SCOPE_CHANGED", "图谱不一致，收件仍在等待写入。");
    }
    const existingBlock = this.captureToBlockMap.get(input.captureId);
    if (!queued && existingBlock !== input.blockUuid) {
      return { acknowledged: false, remaining: this.pendingCaptures.length };
    }
    const removed = idx >= 0 ? this.pendingCaptures.splice(idx, 1)[0] : undefined;
    const isEvening = removed?.kind === "evening-note" || input.captureId.startsWith("evening:");
    const oldInboxId = `capture:${input.captureId}`;
    const newInboxId = `logseq-block:${input.blockUuid}`;
    this.captureToBlockMap.set(input.captureId, input.blockUuid);

    if (isEvening) {
      const reqId = removed?.requestId ?? input.captureId.replace(/^evening:/u, "");
      if (reqId) this.ackedEveningNoteIds.add(reqId);
      if (reqId && removed?.graphId) {
        this.noteDestinations.set(reqId, {
          requestId: reqId, graphId: removed.graphId, date: removed.journalDate,
          digest: createHash("sha256").update(removed.text).digest("hex"),
        });
        if (this.noteDestinations.size > 400) this.noteDestinations.delete(this.noteDestinations.keys().next().value!);
      }
      const targetGraphId = input.graphId || removed?.graphId || this.activeGraph?.graphId;
      if (targetGraphId && removed) {
        const journalDate = input.journalDate || removed.journalDate;
        const existing = this.todayJournalByGraph.get(targetGraphId);
        const blocks = existing && existing.date === journalDate ? [...existing.blocks] : [];
        if ((!existing || existing.date <= journalDate) && !blocks.some((b) => b.blockUuid === input.blockUuid)) {
          blocks.push({ blockUuid: input.blockUuid, text: removed.text, at: removed.createdAt });
          this.todayJournalByGraph.set(targetGraphId, { date: journalDate, blocks });
        }
      }
      await Promise.all([this.persistPendingCaptures(), this.persistInboxState(), this.persistReflectionState()]);
    } else {
      // Carry over any offline user triage decisions seamlessly to the canonical Logseq block ID
      if (this.consumedInboxIds.has(oldInboxId)) {
        this.consumedInboxIds.add(newInboxId);
      }
      const oldOverride = this.trackOverrides.get(oldInboxId);
      if (oldOverride && !this.trackOverrides.has(newInboxId)) {
        this.trackOverrides.set(newInboxId, oldOverride);
      }
      const oldCarry = this.tomorrowCarryover.get(oldInboxId);
      if (oldCarry && !this.tomorrowCarryover.has(newInboxId)) {
        this.tomorrowCarryover.set(newInboxId, { ...oldCarry, inboxId: newInboxId });
        this.tomorrowCarryover.delete(oldInboxId);
      }
      const oldHint = this.aiHints.get(oldInboxId);
      if (oldHint && !this.aiHints.has(newInboxId)) {
        this.aiHints.set(newInboxId, oldHint);
      }

      // Also proactively insert into local journalSignals cache so the stage reflects canonical block immediately
      const signals = !input.graphId || input.graphId === graph.graphId ? this.journalFor(graph) : null;
      if (removed && signals && !signals.signals.some((s) => s.blockUuid === input.blockUuid)) {
        const updated: JournalSignalsFile = { ...signals, signals: [{
          blockUuid: input.blockUuid,
          journalDate: input.journalDate || removed.journalDate,
          pageName: input.pageName || removed.journalDate,
          text: removed.formattedLine,
          updatedAt: removed.createdAt,
        }, ...signals.signals] };
        await this.persistJournalSignals(updated);
        this.journalSignals = updated;
      }
      await Promise.all([this.persistPendingCaptures(), this.persistInboxState()]);
    }

    const ackWaiter = this.pendingCaptureAckWaiters.get(input.captureId);
    if (ackWaiter) {
      this.pendingCaptureAckWaiters.delete(input.captureId);
      ackWaiter({
        blockUuid: input.blockUuid,
        pageName: input.pageName,
        journalDate: input.journalDate,
      });
    }

    this.engine.touchVersion();
    void this.broadcast();
    return {
      acknowledged: true,
      remaining: this.filterPendingCapturesForGraph(input.graphId).length,
    };
  }

  async mcpCaptureInbox(input: {
    text: string;
    sourceAgent: string;
    contextTitle?: string;
    contextWorkKey?: string;
    pocketHint?: StageInboxPocket;
    prefixHint?: "想法" | "注" | "急" | "承诺";
    waitOnlineMs?: number;
  }) {
    await this.ensureLoaded();
    const now = Date.now();
    const cleanText = input.text.replace(/\s+/gu, " ").trim().slice(0, 360);
    if (!cleanText) {
      throw new WorkspaceError("INVALID_INPUT", "收录内容不可为空。");
    }
    const captureId = `cap-${now.toString(36)}-${randomUUID().slice(0, 8)}`;
    const journalDate = dateKeyFromMs(now);
    const formattedLine = formatJournalCaptureLine({
      text: cleanText,
      sourceAgent: input.sourceAgent,
      ...(input.contextTitle ? { contextTitle: input.contextTitle } : {}),
      ...(input.pocketHint ? { pocketHint: input.pocketHint } : {}),
      ...(input.prefixHint ? { prefixHint: input.prefixHint } : {}),
    });

    const record: PendingJournalCapture = {
      captureId,
      text: cleanText,
      formattedLine,
      sourceAgent: input.sourceAgent.slice(0, 64),
      ...(input.contextTitle ? { contextTitle: input.contextTitle.slice(0, 120) } : {}),
      ...(input.contextWorkKey ? { contextWorkKey: input.contextWorkKey.slice(0, 512) } : {}),
      ...(input.pocketHint ? { pocketHint: input.pocketHint } : {}),
      journalDate,
      createdAt: now,
    };

    await this.enqueueCapture(record);

    const cls = classifyInboxItem({
      id: `capture:${captureId}`,
      text: formattedLine,
      sourceType: "agent-capture",
      ...(input.pocketHint ? { pocketHint: input.pocketHint } : {}),
    });

    // If Logseq plugin is actively polling/connected, wake it immediately and wait briefly for direct Journal append
    const pluginLikelyOnline =
      this.pendingPollWaiters.size > 0 || (this.lastPluginHeartbeatAt > 0 && now - this.lastPluginHeartbeatAt < 20_000);
    const waitMs = input.waitOnlineMs ?? (pluginLikelyOnline ? 2500 : 0);

    let acked: CaptureAckResult | null = null;
    if (waitMs > 0) {
      const ackPromise = new Promise<CaptureAckResult | null>((resolveAck) => {
        const timer = setTimeout(() => {
          this.pendingCaptureAckWaiters.delete(captureId);
          resolveAck(null);
        }, waitMs);
        this.pendingCaptureAckWaiters.set(captureId, (res) => {
          clearTimeout(timer);
          resolveAck(res);
        });
      });
      this.wakePendingPollWaiters();
      acked = await ackPromise;
    } else {
      this.wakePendingPollWaiters();
    }

    this.engine.touchVersion();
    const snap = await this.broadcast();

    if (acked) {
      return {
        captured: true,
        mode: "journal-appended" as const,
        captureId,
        inboxId: `logseq-block:${acked.blockUuid}`,
        blockUuid: acked.blockUuid,
        pageName: acked.pageName,
        journalDate: acked.journalDate,
        formattedLine,
        pocket: cls.pocket,
        pocketLabel: cls.pocketLabel,
        routingReason: cls.routingReason,
        immuneToCooling: cls.immuneToCooling,
        pendingJournalFlush: false,
        version: snap.version,
        message: `已直接追加至 Logseq 今日日记（${acked.pageName}），并归入「${cls.pocketLabel}」。`,
      };
    }

    return {
      captured: true,
      mode: "offline-spooled" as const,
      captureId,
      inboxId: `capture:${captureId}`,
      journalDate,
      formattedLine,
      pocket: cls.pocket,
      pocketLabel: cls.pocketLabel,
      routingReason: cls.routingReason,
      immuneToCooling: cls.immuneToCooling,
      pendingJournalFlush: true,
      version: snap.version,
      message: `Logseq 当前未在线，已安全暂存至 Companion 并同步进入活舞台「${cls.pocketLabel}」；下次打开 Logseq 将自动补写进 ${journalDate} 日记（零直接改写磁盘文件）。`,
    };
  }

  async anchorWork(workKey: string, source: StageViewportSource = "logseq"): Promise<StageSnapshot> {
    await this.ensureLoaded();
    this.engine.anchorFromWorkKey(workKey, source, Date.now());
    return this.broadcast();
  }

  // ==================== STAGE MCP OPERATIONS ====================

  async mcpGetView(agent: string, options: { projectLimit?: number; projectOffset?: number } = {}) {
    const snap = await this.snapshot();
    const { zoomLevel, areaId, projectWorkKey, selectedInboxId } = snap.viewport;
    const focusedArea = areaId ? snap.areas.find((a) => a.id === areaId) ?? null : null;
    const focusedProject =
      projectWorkKey
        ? (focusedArea?.projects.find((p) => p.workKey === projectWorkKey) ??
          snap.areas.flatMap((a) => a.projects).find((p) => p.workKey === projectWorkKey) ??
          null)
        : null;
    const focusedProjectOwnerArea =
      focusedProject
        ? (focusedArea?.projects.some((p) => p.workKey === focusedProject.workKey)
            ? focusedArea
            : snap.areas.find((a) => a.projects.some((p) => p.workKey === focusedProject.workKey)) ?? null)
        : null;
    const selectedInbox = selectedInboxId ? snap.inbox.find((i) => i.id === selectedInboxId) ?? null : null;

    if (focusedProject) this.engine.setPresence(agent, focusedProject.workKey, "viewing");
    else if (focusedArea) this.engine.setPresence(agent, focusedArea.id, "viewing");

    const defaultLimit = zoomLevel >= 2 ? 10 : 15;
    const projectLimit = Math.max(1, Math.min(50, Math.floor(options.projectLimit ?? defaultLimit)));
    const projectOffset = Math.max(0, Math.floor(options.projectOffset ?? 0));
    const areaProjects = focusedArea ? focusedArea.projects.slice(projectOffset, projectOffset + projectLimit) : [];
    const hasMoreAreaProjects = focusedArea ? projectOffset + areaProjects.length < focusedArea.projects.length : false;

    return {
      version: snap.version,
      gazeSummary: compactGazeSummary(snap),
      viewport: snap.viewport,
      focusedArea: focusedArea
        ? {
            id: focusedArea.id,
            name: focusedArea.name,
            focusRole: focusedArea.focusRole,
            domain: focusedArea.domain,
            areaDirectory: focusedArea.areaDirectory ?? null,
            quarterGoal: focusedArea.quarterGoal ?? null,
            antiGoal: focusedArea.antiGoal ?? null,
            weeklyMinimum: focusedArea.weeklyMinimum ?? null,
            mismatch: focusedArea.mismatch ?? null,
            pulseLabel: focusedArea.pulseLabel,
            signalLabel: focusedArea.signalLabel,
            projectCount: focusedArea.projects.length,
            projectOffset,
            hasMoreProjects: hasMoreAreaProjects,
            ...(hasMoreAreaProjects ? { nextProjectOffset: projectOffset + areaProjects.length } : {}),
            projects: areaProjects.map((p) => ({
              workKey: p.workKey,
              title: p.title,
              objectType: p.objectType,
              subtitle: p.subtitle,
              directory: p.directory ?? null,
              pulseLabel: p.pulseLabel,
              signalLabel: p.signalLabel,
              childCount: p.childWorks.length,
              advancementCount: p.advancements.length,
              secondaryAreas: p.secondaryAreas,
            })),
            crossAreaProjectCount: focusedArea.crossAreaProjects.length,
            crossAreaProjects: focusedArea.crossAreaProjects.slice(0, 10).map((c) => ({
              workKey: c.workKey,
              title: c.title,
              objectType: c.objectType,
              subtitle: c.subtitle,
              primaryAreaId: c.primaryAreaId,
              primaryAreaName: c.primaryAreaName,
              directory: c.directory ?? null,
              pulseLabel: c.pulseLabel,
            })),
          }
        : null,
      focusedProject: focusedProject
        ? {
            workKey: focusedProject.workKey,
            title: focusedProject.title,
            objectType: focusedProject.objectType,
            subtitle: focusedProject.subtitle,
            location: focusedProject.location,
            directory: focusedProject.directory ?? null,
            lifecycleState: focusedProject.lifecycleState ?? null,
            parentAreaId: focusedProjectOwnerArea?.id ?? focusedArea?.id ?? null,
            parentAreaName: focusedProjectOwnerArea?.name ?? focusedArea?.name ?? null,
            secondaryAreas: focusedProject.secondaryAreas,
            pulseLabel: focusedProject.pulseLabel,
            signalLabel: focusedProject.signalLabel,
            childCount: focusedProject.childWorks.length,
            childWorks: focusedProject.childWorks.slice(0, 20).map((c) => ({
              workKey: c.workKey,
              title: c.title,
              objectType: c.objectType,
              subtitle: c.subtitle,
              directory: c.directory ?? null,
              pulseLabel: c.pulseLabel,
            })),
            advancements: focusedProject.advancements,
          }
        : null,
      selectedInbox,
      visibleAreaSummaries:
        zoomLevel === 0
          ? snap.areas.map((a) => ({
              id: a.id,
              name: a.name,
              focusRole: a.focusRole,
              domain: a.domain,
              areaDirectory: a.areaDirectory ?? null,
              quarterGoal: a.quarterGoal ?? null,
              antiGoal: a.antiGoal ?? null,
              weeklyMinimum: a.weeklyMinimum ?? null,
              mismatch: a.mismatch ?? null,
              pulseLabel: a.pulseLabel,
              tone: a.tone,
              signalLabel: a.signalLabel,
              projectCount: a.projects.length,
              crossAreaProjectCount: a.crossAreaProjects.length,
              inboxMatchCount: a.inboxMatchCount,
            }))
          : undefined,
      mismatchSignals: snap.mismatchSignals,
      cooledInboxCount: snap.cooledInboxCount,
      inboxPockets: snap.inboxPockets ?? null,
      flowLedger: (snap.flowLedger ?? []).slice(0, 10),
      inboxDiagnostics: snap.inboxDiagnostics ?? null,
      restartDeck: snap.restartDeck ?? null,
      pendingGhostProposals: snap.ghostProposals,
      activeRadar: snap.edgeRadar ?? null,
      canUndo: snap.canUndo,
      needsColdStart: snap.needsColdStart,
      appUrl: snap.appUrl,
    };
  }

  async mcpGetPulse(
    options: {
      areaId?: string;
      projectLimit?: number;
      projectOffset?: number;
      unassignedLimit?: number;
      inboxLimit?: number;
    } = {},
  ) {
    const snap = await this.snapshot();
    const isAreaDrilldown = typeof options.areaId === "string" && options.areaId.length > 0;
    const filteredAreas = isAreaDrilldown ? snap.areas.filter((a) => a.id === options.areaId) : snap.areas;
    if (isAreaDrilldown && filteredAreas.length === 0) {
      throw new WorkspaceError("INVALID_INPUT", `未找到目标领域：${options.areaId}`);
    }
    const projectLimit = Math.max(1, Math.min(50, Math.floor(options.projectLimit ?? (isAreaDrilldown ? 30 : 8))));
    const projectOffset = Math.max(0, Math.floor(options.projectOffset ?? 0));
    const unassignedLimit = Math.max(0, Math.min(50, Math.floor(options.unassignedLimit ?? 20)));
    const inboxLimit = Math.max(0, Math.min(50, Math.floor(options.inboxLimit ?? 20)));

    const unassignedSlice = snap.unassignedWorks.slice(0, unassignedLimit);
    const inboxSlice = snap.inbox.slice(0, inboxLimit);

    return {
      version: snap.version,
      gazeSummary: compactGazeSummary(snap),
      needsColdStart: snap.needsColdStart,
      mismatchSignals: snap.mismatchSignals,
      areas: filteredAreas.map((a) => {
        const slicedProjects = a.projects.slice(projectOffset, projectOffset + projectLimit);
        const hasMoreProjects = projectOffset + slicedProjects.length < a.projects.length;
        return {
          id: a.id,
          name: a.name,
          focusRole: a.focusRole,
          domain: a.domain,
          areaDirectory: a.areaDirectory ?? null,
          quarterGoal: a.quarterGoal ?? null,
          antiGoal: a.antiGoal ?? null,
          weeklyMinimum: a.weeklyMinimum ?? null,
          mismatch: a.mismatch ?? null,
          pulseLabel: a.pulseLabel,
          recencyDays: a.recencyDays,
          tone: a.tone,
          signalLabel: a.signalLabel,
          annotation: a.annotation ?? null,
          inboxMatchCount: a.inboxMatchCount,
          totalProjects: a.projects.length,
          projectOffset,
          hasMoreProjects,
          ...(hasMoreProjects ? { nextProjectOffset: projectOffset + slicedProjects.length } : {}),
          projects: slicedProjects.map((p) => ({
            workKey: p.workKey,
            title: p.title,
            objectType: p.objectType,
            subtitle: p.subtitle,
            pulseLabel: p.pulseLabel,
            tone: p.tone,
            signalLabel: p.signalLabel,
            childCount: p.childWorks.length,
            advancementCount: p.advancements.length,
            hasDirectory: Boolean(p.directory),
            ...(isAreaDrilldown
              ? {
                  directory: p.directory ?? null,
                  secondaryAreas: p.secondaryAreas,
                  advancements: p.advancements,
                }
              : {}),
          })),
          crossAreaProjectCount: a.crossAreaProjects.length,
          ...(isAreaDrilldown ? { crossAreaProjects: a.crossAreaProjects } : {}),
          areaAdvancements: a.areaAdvancements,
        };
      }),
      dormantAreas: snap.dormantAreas,
      totalUnassignedWorks: snap.unassignedWorks.length,
      hasMoreUnassigned: unassignedSlice.length < snap.unassignedWorks.length,
      unassignedWorks: unassignedSlice.map((u) => {
        const uDays = recencyDays(u.updatedAt, snap.generatedAt);
        return {
          workKey: u.workKey,
          title: u.title,
          objectType: u.objectType,
          pulseLabel: formatRecencyLabel(uDays),
          recencyDays: uDays,
        };
      }),
      totalInbox: snap.inbox.length,
      hasMoreInbox: inboxSlice.length < snap.inbox.length,
      inbox: inboxSlice,
      cooledInboxCount: snap.cooledInboxCount,
      inboxPockets: snap.inboxPockets ?? null,
      flowLedger: (snap.flowLedger ?? []).slice(0, 20),
      inboxDiagnostics: snap.inboxDiagnostics ?? null,
      restartDeck: snap.restartDeck ?? null,
      pendingGhostProposals: snap.ghostProposals,
      activeRadar: snap.edgeRadar ?? null,
      canUndo: snap.canUndo,
      appUrl: snap.appUrl,
    };
  }

  async mcpHighlight(
    input:
      | { clear: true }
      | { targetIds: string[]; reason: string; tone?: "primary" | "amber" | "teal"; agent: string; clear?: false },
  ) {
    await this.ensureLoaded();
    if (input.clear) {
      const cleared = this.engine.clearHighlightsAndRadar();
      const snap = await this.broadcast();
      return { ...cleared, version: snap.version };
    }
    const res = this.engine.highlight(input, Date.now());
    const snap = await this.broadcast();
    return { ...res, version: snap.version };
  }

  async mcpAnnotate(input: { targetId: string; insight: string | null }) {
    await this.ensureLoaded();
    const res = this.engine.annotate(input, Date.now());
    if (res.persisted) await this.persistRegistry();
    const snap = await this.broadcast();
    return { ...res, version: snap.version };
  }

  async mcpProposeAreas(input: {
    agent: string;
    areas?: Array<{
      name: string;
      workKeys: string[];
      focusRole?: StageFocusRole;
      domain?: StageAreaDomain;
      quarterGoal?: string;
      antiGoal?: string;
      weeklyMinimum?: string;
    }>;
    unassignedWorkKeys?: string[];
  }) {
    const { catalog } = await this.loadSources();
    const proposal = this.engine.proposeAreas({ ...input, catalog }, Date.now());
    const snap = await this.broadcast();
    return { proposal, version: snap.version, writesFormalState: false };
  }

  async mcpProposeAreaRole(input: {
    agent: string;
    areaId: string;
    focusRole?: StageFocusRole;
    domain?: StageAreaDomain;
    quarterGoal?: string | null;
    antiGoal?: string | null;
    weeklyMinimum?: string | null;
    demoteCurrentMainTo?: "side" | "maintenance" | "parked";
    reason: string;
  }) {
    await this.ensureLoaded();
    let proposal: ReturnType<StageEngine["proposeAreaRole"]>;
    try {
      proposal = this.engine.proposeAreaRole(input, Date.now());
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("MAIN_ROLE_CONFLICT:")) {
        const [, conflictArea, conflictProposalId] = error.message.split(":");
        throw new WorkspaceError(
          "INVALID_INPUT",
          `四态护栏：已有待确认的本季主线提议（领域「${conflictArea}」，proposalId=${conflictProposalId}），同一轮最多只能提议 1 个主线；请先确认或驳回原提议。`,
        );
      }
      throw error;
    }
    if (!proposal) {
      throw new WorkspaceError("INVALID_INPUT", `未找到目标领域：${input.areaId}`);
    }
    const snap = await this.broadcast();
    return { proposal, version: snap.version, writesFormalState: false };
  }

  async mcpSproutBranches(input: {
    agent: string;
    areaId?: string;
    projectWorkKey?: string;
    branches: Array<{ title: string; reason: string; sourceInboxId?: string; sourceInboxText?: string }>;
  }) {
    await this.ensureLoaded();
    if (input.areaId && this.engine.hasAreas() && !this.engine.hasArea(input.areaId)) {
      throw new WorkspaceError("INVALID_INPUT", `未找到目标领域：${input.areaId}`);
    }
    const proposals = this.engine.sproutBranches(input, Date.now());
    const snap = await this.broadcast();
    return { proposals, version: snap.version, writesFormalState: false };
  }

  async mcpProposeMove(input: {
    agent: string;
    targetAreaId: string;
    targetProjectWorkKey?: string;
    moveWorkKey?: string;
    sourceInboxId?: string;
    sourceInboxText?: string;
    title: string;
    reason: string;
  }) {
    await this.ensureLoaded();
    const proposal = this.engine.proposeMove(input, Date.now());
    if (!proposal) {
      throw new WorkspaceError("INVALID_INPUT", `未找到目标领域：${input.targetAreaId}`);
    }
    const snap = await this.broadcast();
    return { proposal, version: snap.version, writesFormalState: false };
  }

  async mcpResolveProposals(decisions: readonly StageResolveDecision[]) {
    await this.ensureLoaded();
    const missing = this.engine.findMissingProposalIds(decisions);
    if (missing.length > 0) {
      throw new WorkspaceError("PROPOSAL_NOT_FOUND", `未找到待确认的虚态提议：${missing.join(", ")}`);
    }
    const result = this.engine.resolveProposals(decisions, Date.now());
    const inboxChanged = this.recordArchivedInboxIds(result.archivedInboxIds);
    if (result.committedIds.length > 0) await this.persistRegistry();
    if (inboxChanged) await this.persistInboxState();
    const snap = await this.broadcast();
    return { ...result, version: snap.version, operationalLayer: "companion-plan-a" };
  }

  async mcpUndoLastCommit() {
    await this.ensureLoaded();
    if (!this.engine.canUndo()) {
      throw new WorkspaceError("NOTHING_TO_UNDO", "当前没有可撤销的上一步领域层凝固操作。");
    }
    const out = await this.applyAction({ type: "undo" });
    return {
      undone: true,
      canUndo: out.snapshot.canUndo,
      version: out.snapshot.version,
      operationalLayer: "companion-plan-a",
    };
  }

  dispose(): void {
    this.timeHub.dispose();
    this.icloudWatcher?.close();
    this.icloudWatcher = null;
    for (const res of this.sseClients) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    this.sseClients.clear();
    for (const waiter of this.waiters) {
      clearTimeout(waiter.timer);
    }
    this.waiters.clear();
    for (const waiter of this.pendingPollWaiters) {
      clearTimeout(waiter.timer);
    }
    this.pendingPollWaiters.clear();
    this.pendingCaptureAckWaiters.clear();
  }
}

/**
 * Self-contained, offline-ready standalone Floating Stage HTML page hosted by Companion at /stage/app.
 * Allows Codex, Antigravity, or any external MCP Agent to drive a real-time floating canvas with SSE sync.
 */
export function renderStandaloneStageHtml(token: string, instanceId: string): string {
  const safeToken = JSON.stringify(token);
  const safeInstance = JSON.stringify(instanceId);
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Task Copilot · 全局态势活画布</title>
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }
    ${STAGE_VIEW_CSS}
    .tcs-standalone-status { font-size: 11px; color: var(--tcs-muted); display: inline-flex; align-items: center; gap: 5px; }
    .tcs-root .sa-facts { color: var(--tcs-muted); font-size: 12px; line-height: 1.6; }
    .tcs-root .sa-row { display: flex; gap: 10px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
    .tcs-root .sa-proof { padding: 8px 0; font-size: 12px; line-height: 1.6; }
    .tcs-root .sa-sheet { max-height: calc(100% - 40px); overflow: auto; }
    .tcs-root .sa-sheet button:not(.tcs-btn) { border: 0; background: none; color: var(--tcs-primary); padding: 5px 0; font: inherit; text-align: left; cursor: pointer; }
    .tcs-root .sa-sheet details { padding: 6px 0; }
    .tcs-root .sa-sheet summary { cursor: pointer; }
    .tcs-root .sa-sheet .tcs-restart-line { margin: 5px 0; }
    .tcs-root .tcs-inbox-chip-btn { min-height: 27px; }
    .tcs-root .tcs-inbox-actions { align-items: center; column-gap: 8px; }
    .tcs-root .tcs-inbox-actions details { font-size: 12px; color: var(--tcs-muted); }
    .tcs-root .tcs-inbox-actions summary { padding: 5px 0; cursor: pointer; }
    .tcs-root .tcs-inbox-actions details:not([open]) summary { list-style: none; }
  </style>
</head>
<body>
  <div id="stage-root" style="width:100vw;height:100vh;"></div>
  <div id="stage-feedback" hidden role="status" style="position:fixed;bottom:20px;left:50%;transform:translateX(-50%);z-index:2000;max-width:80%;background:#332e28;color:#ede4d4;padding:10px 16px;border-radius:10px"></div>
  <div id="stage-offline" hidden role="status" style="position:fixed;bottom:20px;left:50%;transform:translateX(-50%);z-index:2000;max-width:90%;background:#332e28;color:#ede4d4;padding:8px 16px;border-radius:12px">
    <span></span> <button type="button" style="color:#f3cd96;background:none;border:0;padding:10px;cursor:pointer">重新连接</button>
  </div>
  <script>
    (function () {
      const TOKEN = ${safeToken};
      const INSTANCE = ${safeInstance};
      const headers = {
        "content-type": "application/json",
        "authorization": "Bearer " + TOKEN,
        "x-workspace-instance": INSTANCE,
      };
      const rootEl = document.getElementById("stage-root");
      let snap = null;
      let hoveredInboxId = null;
      let draggingInboxId = null;
      let areaDrag = null;
      let prevZoom = 0;
      let batchUndo = null;
      let ledgerConflict = null;
      const feedback = document.getElementById("stage-feedback");
      const dismissedRestarts = new Set();
      let saInboxTab = "sweep";
      let saPickedTab = false;

      const esc = (s) => String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
      const darkPref = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
      let theme = darkPref ? "dark" : "light";

      async function api(path, body) {
        const res = await fetch(path, { method: "POST", headers, body: JSON.stringify(body || {}) });
        const data = await res.json();
        if (!res.ok) throw Object.assign(new Error(data?.error?.message || "STAGE_FAILED"), { code: data?.error?.code });
        return data.value;
      }

      const notice = document.getElementById("stage-offline");
      let lastRead = "";
      let writing = false;
      function disconnected(text) {
        feedback.hidden = true;
        notice.hidden = false;
        notice.querySelector("span").textContent = text || (lastRead
          ? "伴随服务未连接，最后同步于 " + lastRead
          : "伴随服务未连接，暂时读不到安排。");
        const status = rootEl.querySelector(".tcs-standalone-status");
        if (status) status.textContent = "只读";
      }
      function received(next) {
        if (!next || !next.viewport) throw new Error("未收到安排");
        if (!notice.hidden) feedback.hidden = true;
        if (ledgerConflict && !next.flowLedger?.some(e => !e.undone && e.id === ledgerConflict.entryId)) ledgerConflict = null;
        snap = next;
        lastRead = new Date().toLocaleString("zh-CN", { hour12: false });
        notice.hidden = true;
        render();
      }
      async function refresh() {
        try {
          const latest = await api("/stage/state", {});
          if (!snap || latest.version >= snap.version || !notice.hidden) received(latest);
        } catch { disconnected(); }
      }
      notice.querySelector("button").addEventListener("click", refresh);
      async function dispatch(action) {
        if (!notice.hidden || writing) return false;
        writing = true;
        feedback.hidden = true;
        try {
          const out = await api("/stage/action", { action });
          if (action.type === "undo-ledger-entry") ledgerConflict = out.snapshot?.ledgerConflict || null;
          if (action.type === "time" && action.action.settleCarryoverToWeek) {
            const time = out.snapshot?.time;
            batchUndo = action.action.undoOrigin && time?.undoOrigin === action.action.undoOrigin ? time.undoToken ?? null : null;
          }
          received(out?.snapshot);
          if (ledgerConflict) {
            rootEl.querySelector("[data-sa-ledger-cancel]")?.focus();
            return false;
          }
          if (out?.warning) {
            feedback.textContent = out.warning;
            feedback.hidden = false;
            return false;
          }
          return true;
        } catch (error) {
          if (["TIME_ACTION_REJECTED", "TIME_WRITE_FAILED", "INVALID_INPUT", "GRAPH_SCOPE_CHANGED", "CALENDAR_WRITE_FAILED"].includes(error.code)) {
            feedback.textContent = error.message;
            feedback.hidden = false;
            await refresh();
          } else disconnected("未能确认是否保存，请重连核对后再试。");
          return false;
        } finally { writing = false; }
      }

      function render() {
        if (!snap) return;
        const anim = snap.viewport.zoomLevel >= prevZoom ? "tcs-anim-in" : "tcs-anim-out";
        prevZoom = snap.viewport.zoomLevel;
        const cold = snap.ghostProposals.find((g) => g.kind === "propose-areas");
        const area = snap.viewport.areaId ? snap.areas.find((a) => a.id === snap.viewport.areaId) : null;
        const proj = area && snap.viewport.projectWorkKey ? area.projects.find((p) => p.workKey === snap.viewport.projectWorkKey) : null;
        const hi = new Set(snap.highlights.map((h) => h.targetId));

        const activeTab = snap.viewport.activeTab || "season";
        const roleLabel = (r) => r === "main" ? "本季主线" : r === "maintenance" ? "维护" : r === "parked" ? "搁置" : "支线";
        const badgeCls = (tone) => tone === "mismatch" ? "tcs-badge-mismatch" : tone === "amber" ? "tcs-badge-amber" : tone === "teal" ? "tcs-badge-teal" : "tcs-badge-mist";
        const toneCls = (tone) => tone === "mismatch" ? "tcs-tone-mismatch" : tone === "amber" ? "tcs-tone-amber" : tone === "teal" ? "tcs-tone-teal" : "";

        let stageHtml = "";
        if (activeTab === "week" && snap.time) {
          const cap = snap.time.weekCapacity;
          const calendar = snap.time.calendarDiagnostics;
          const available = calendar?.status === "ok" && (!calendar.availability || calendar.availability === "ok");
          stageHtml = '<div class="tcs-time-wrap ' + anim + '">' +
            (available ? '<div class="tcs-cal-strip"><div class="tcs-cal-days">' +
              cap.dailyOverview.map((d) => '<span class="tcs-cal-day ' + (d.isToday ? "is-today" : "") + (d.busyMinutes > 0 ? " is-busy" : "") + '">' + esc(d.summary) + '</span>').join("") +
              '</div><span>' + esc(cap.summary) + '</span></div>' : "") +
            '<div class="tcs-panel"><div class="sa-row"><strong>本周安排' + (cap.openMoveCount ? " · 待做 " + cap.openMoveCount : "") +
              '</strong><span class="sa-facts">' + esc(cap.weekKey) + ' 起' + (available ? "" : " · " + esc(cap.summary)) + '</span></div>' +
            (snap.time.weekMoves.length === 0 ? '<div class="tcs-blank-hint">这周还没排事</div>' : snap.time.weekMoves.map((m) =>
              '<div class="tcs-move-row ' + (m.state === "done" ? "is-done" : "") + '"><div class="sa-row"><strong>' + esc(m.title) + '</strong>' +
              (m.actualMinutes ? '<span class="sa-facts">已投入 ' + m.actualMinutes + ' 分钟</span>' : "") + '</div>' +
              '<div style="display:flex;gap:5px">' + (m.state === "done" ? "" : '<button class="tcs-btn tcs-btn-sm" data-sa-week-day="' + esc(m.id) + '|morning">排今日上午</button>') +
              '<button class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-sa-week-toggle="' + esc(m.id) + '">' + (m.state === "done" ? "重开" : "完成") + '</button></div></div>'
            ).join("")) +
            '</div></div>';
        } else if (activeTab === "reflect") {
          const rf = snap.reflection || { date: (snap.time && snap.time.today) || "", traces: [], ideas: [], journalAvailable: false };
          stageHtml = '<div class="tcs-reflection"><header class="tcs-reflection-top"><h2 class="tcs-reflection-title">' + esc(rf.date) + ' · 安静回望室</h2><span class="tcs-reflection-meta-top">今日客观脚印 ' + (rf.traces ? rf.traces.length : 0) + ' 条</span></header>' +
            '<div class="tcs-reflection-grid"><aside class="tcs-reflection-traces"><h3 class="tcs-rf-head">今天发生过</h3>' +
            (rf.traces && rf.traces.length ? '<ul>' + rf.traces.map((tr) => '<li class="tcs-reflection-trace"><div class="tcs-reflection-meta"><span>' + esc(tr.label) + '</span></div><div>' + esc(tr.summary) + '</div></li>').join("") + '</ul>' : '<p class="tcs-rf-empty">今天还没有自动记下的脚印</p>') +
            '</aside><section><h3 class="tcs-rf-head">正在养的想法</h3>' +
            (rf.ideas && rf.ideas.length ? rf.ideas.map((id) => '<section class="tcs-reflection-idea"><h4>' + esc(id.title) + '</h4><ol>' + id.entries.map((en) => '<li><time>' + esc(en.date.slice(5)) + '</time>' + esc(en.text) + '</li>').join("") + '</ol></section>').join("") : '<p class="tcs-rf-empty">在 Logseq 打开回望室即可静心落笔并存进今天日记。</p>') +
            '</section></div></div>';
        } else if (activeTab === "today" && snap.time) {
          const t = snap.time;
          const af = t.activeFocus;
          stageHtml = '<div class="tcs-time-wrap ' + anim + '">' +
            (af ? '<div class="tcs-focus-strip"><strong>专注中：' + esc(af.title) + (af.status === "paused" ? "（已暂停）" : "") + '</strong><div style="display:flex;gap:5px"><button class="tcs-btn tcs-btn-sm" data-sa-focus-pause>' + (af.status === "paused" ? "继续" : "暂停") + '</button><button class="tcs-btn tcs-btn-sm tcs-btn-primary" data-sa-focus-finish>结束</button></div></div>' : '') +
            (t.carryoverItems.length > 0 ? '<div class="tcs-carryover-tray"><strong>昨日遗留托盘（' + t.carryoverItems.length + '）</strong>' + t.carryoverItems.map((c) => '<div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><span>' + esc(c.title) + (c.carryoverCount >= 3 ? '（连续 ' + c.carryoverCount + ' 次遗留）' : '') + '</span><div style="display:flex;gap:5px"><button class="tcs-btn tcs-btn-sm" data-sa-carry="' + esc(c.id) + '|to-today">放入今日</button><button class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-sa-carry="' + esc(c.id) + '|to-week">退回本周</button><button class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-sa-carry="' + esc(c.id) + '|drop">撤掉</button></div></div>').join("") + '</div>' : '') +
            t.todaySlots.map((slot) =>
              '<div class="tcs-slot-card ' + (slot.spec.id === "morning" ? "is-morning" : "") + '"><div style="display:flex;justify-content:space-between"><strong>' + esc(slot.spec.name) + '</strong><span style="font-size:11.5px;color:var(--tcs-muted)">' + slot.items.filter((i) => i.state === "open").length + '/' + slot.spec.softCap + '</span></div>' +
              slot.hardEvents.map((ev) => '<div class="tcs-hard-event ' + (ev.isShield ? "is-shield" : "") + '"><span><strong>' + esc(ev.startTime) + '–' + esc(ev.endTime) + '</strong> ' + esc(ev.title) + '</span><span style="font-size:11px;color:var(--tcs-muted)">' + esc(ev.calendarName) + '</span></div>').join("") +
              (slot.items.length === 0 && slot.spec.allowEmptyHint ? '<div class="tcs-blank-hint">' + esc(slot.spec.allowEmptyHint) + '</div>' : '') +
              slot.items.map((item) => '<div class="tcs-move-row ' + (item.state === "done" ? "is-done" : "") + '"><div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><span>' + esc(item.title) + '</span><div style="display:flex;gap:5px">' + (item.state === "open" ? '<button class="tcs-btn tcs-btn-sm tcs-btn-primary" data-sa-focus="' + esc(item.id) + '">开始专注</button>' : '') + (slot.spec.id === "morning" && item.state === "open" && !item.calendarShield ? '<button class="tcs-btn tcs-btn-sm" data-sa-shield="' + esc(item.id) + '">写入日历护盾</button>' : '') + '<button class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-sa-day-toggle="' + esc(item.id) + '">' + (item.state === "done" ? "重开" : "完成") + '</button></div></div></div>').join("") +
              '</div>'
            ).join("") +
            '</div>';
        } else if (cold) {
          const drafts = cold.proposedAreas || [];
          stageHtml = '<div class="tcs-l1-wrap tcs-anim-out">' +
            '<div class="tcs-tone-ghost" style="border-radius:13px;padding:14px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">' +
            '<div><strong style="color:var(--tcs-primary)">' + esc(cold.agent) + ' 初始星图（' + drafts.length + ' 领域）</strong><div style="font-size:12px;color:var(--tcs-muted)">' + esc(cold.reason) + '</div></div>' +
            '<div style="display:flex;gap:6px"><button class="tcs-btn tcs-btn-sm" data-cs-dismiss="' + esc(cold.id) + '">放弃</button><button class="tcs-btn tcs-btn-sm tcs-btn-primary" data-cs-commit="' + esc(cold.id) + '">✓ 一键凝固</button></div></div>' +
            '<div class="tcs-grid">' + drafts.map((d) =>
              '<div class="tcs-tone-ghost ' + (d.domain === "life" ? "tcs-domain-life" : "") + '" style="border-radius:12px;padding:13px"><div style="display:flex;justify-content:space-between;gap:6px"><strong>' + esc(d.name) + '</strong><span class="tcs-badge ' + (d.focusRole === "main" ? "tcs-badge-main" : "tcs-badge-ghost") + '">' + esc(roleLabel(d.focusRole || "side")) + (d.domain === "life" ? " · 生活" : "") + '</span></div>' +
              (d.quarterGoal ? '<div style="font-size:11.5px;color:var(--tcs-muted);margin-top:4px">目标：' + esc(d.quarterGoal) + '</div>' : '') +
              (d.weeklyMinimum ? '<div style="font-size:11.5px;color:var(--tcs-muted);margin-top:4px">周底线：' + esc(d.weeklyMinimum) + '</div>' : '') +
              '<div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:5px">' +
              d.anchorTitles.map((t) => '<span style="font-size:11.5px;padding:2px 7px;border-radius:6px;background:var(--tcs-card);border:1px solid var(--tcs-card-border)">' + esc(t) + '</span>').join("") +
              '</div></div>').join("") + '</div></div>';
        } else if (snap.viewport.zoomLevel === 0) {
          if (snap.areas.length === 0) {
            stageHtml = '<div class="tcs-empty ' + anim + '"><strong>还没有领域</strong>' +
              (snap.catalogCount ? '<button class="tcs-btn" data-coldstart>为 ' + snap.catalogCount + ' 项工作试分组</button>' : '') + '</div>';
          } else {
            const maxH = snap.areas.reduce((m, a) => Math.max(m, Math.round((a.pos ? a.pos.y : 0) + 290)), 460);
            const maxW = snap.areas.reduce((m, a) => Math.max(m, Math.round((a.pos ? a.pos.x : 0) + 296)), 640);
            stageHtml = '<div class="tcs-l0-shell ' + anim + '"><div class="tcs-l0-board" style="min-height:' + maxH + 'px;min-width:' + maxW + 'px">' + snap.areas.map((a) => {
              const tc = toneCls(a.tone);
              const bc = badgeCls(a.tone);
              const rc = a.focusRole === "main" ? "tcs-role-main" : a.focusRole === "maintenance" ? "tcs-role-maintenance" : "";
              const dc = a.domain === "life" ? "tcs-domain-life" : "";
              const roleGhost = snap.ghostProposals.find((g) => g.kind === "propose-area-role" && g.areaId === a.id);
              return '<div class="tcs-area-card ' + rc + ' ' + dc + ' ' + tc + (hi.has(a.id) ? " tcs-highlight-ring" : "") + '" data-node-id="' + esc(a.id) + '" data-drop-area="' + esc(a.id) + '" data-open-area="' + esc(a.id) + '" style="left:' + a.pos.x + 'px;top:' + a.pos.y + 'px">' +
                '<div style="display:flex;justify-content:space-between;gap:6px;margin-bottom:5px"><div style="display:flex;gap:4px;min-width:0"><span class="tcs-drag-handle" data-area-drag="' + esc(a.id) + '">⋮⋮</span><strong>' + esc(a.name) + '</strong></div>' +
                '<div style="display:flex;gap:4px;flex-shrink:0"><span class="tcs-badge ' + (a.focusRole === "main" ? "tcs-badge-main" : "tcs-badge-mist") + '">' + esc(roleLabel(a.focusRole)) + '</span>' + (a.domain === "life" ? '<span class="tcs-badge tcs-badge-mist">生活</span>' : '') + '</div></div>' +
                '<div style="font-size:11.5px;color:var(--tcs-muted);display:flex;justify-content:space-between;margin-bottom:6px"><span>' + esc(a.pulseLabel) + '</span><span>' + a.projects.length + ' 项' + (a.inboxMatchCount > 0 ? ' · Inbox ' + a.inboxMatchCount : '') + '</span></div>' +
                (a.signalLabel ? '<div style="margin-bottom:6px"><span class="tcs-badge ' + bc + '">' + esc(a.signalLabel) + '</span></div>' : '') +
                (a.mismatch ? '<div class="tcs-mismatch-note">' + esc(a.mismatch.summary) + '</div>' : '') +
                (a.focusRole === "main" && a.quarterGoal ? '<div class="tcs-meta-line">目标：' + esc(a.quarterGoal) + '</div>' : '') +
                (a.focusRole === "maintenance" && a.weeklyMinimum ? '<div class="tcs-meta-line">周底线：' + esc(a.weeklyMinimum) + '</div>' : '') +
                a.projects.slice(0, 3).map((p) => '<div class="tcs-mini-row" data-open-proj="' + esc(a.id) + '|' + esc(p.workKey) + '"><span style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(p.title) + '</span><span>查看</span></div>').join("") +
                (roleGhost ? '<div class="tcs-tone-ghost" style="margin-top:7px;padding:6px 8px;border-radius:7px;font-size:11.5px"><div style="font-weight:600;color:var(--tcs-primary)">' + esc(roleGhost.title) + '</div><div style="color:var(--tcs-muted);margin-top:2px">' + esc(roleGhost.reason) + '</div><div style="display:flex;justify-content:flex-end;gap:5px;margin-top:5px"><button class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-dismiss="' + esc(roleGhost.id) + '">× 散去</button><button class="tcs-btn tcs-btn-sm tcs-btn-primary" data-accept="' + esc(roleGhost.id) + '">✓ 确认</button></div></div>' : '') +
                (a.annotation ? '<div class="tcs-badge-ghost" style="margin-top:8px;padding:4px 8px;border-radius:7px;font-size:11.5px">注：' + esc(a.annotation) + '</div>' : '') +
                '</div>';
            }).join("") + '</div><div class="tcs-dormant-bar"><span>当前活跃领域：' + snap.areas.length + ' 个' + (snap.unassignedWorks && snap.unassignedWorks.length > 0 ? ' · 暂放未归类：' + snap.unassignedWorks.length + ' 项' : '') + '</span></div></div>';
          }
        } else if (snap.viewport.zoomLevel === 1 && area) {
          stageHtml = '<div class="tcs-l1-wrap ' + anim + '"><div class="tcs-l1-hero"><strong>' + esc(area.name) + '</strong> <span class="tcs-badge ' + (area.focusRole === "main" ? "tcs-badge-main" : "tcs-badge-mist") + '">' + esc(roleLabel(area.focusRole)) + '</span><div style="font-size:12px;color:var(--tcs-muted);margin-top:3px">' + esc(area.pulseLabel) + '</div>' +
            (area.mismatch ? '<div class="tcs-mismatch-note">' + esc(area.mismatch.summary) + '</div>' : '') +
            (area.quarterGoal ? '<div class="tcs-meta-line">季度目标：' + esc(area.quarterGoal) + '</div>' : '') +
            (area.antiGoal ? '<div class="tcs-meta-line">反目标：' + esc(area.antiGoal) + '</div>' : '') +
            (area.weeklyMinimum ? '<div class="tcs-meta-line">每周底线：' + esc(area.weeklyMinimum) + '</div>' : '') +
            '</div><div class="tcs-grid">' +
            area.projects.map((p) => '<div class="tcs-proj-card" data-node-id="' + esc(p.workKey) + '" data-drop-proj="' + esc(area.id) + '|' + esc(p.workKey) + '" data-open-proj="' + esc(area.id) + '|' + esc(p.workKey) + '"><strong>' + esc(p.title) + '</strong><div class="tcs-card-sub" style="margin-top:4px">' + esc(p.subtitle || p.pulseLabel) + '</div><div style="font-size:11px;color:var(--tcs-muted)">' + esc(p.pulseLabel) + (p.childWorks && p.childWorks.length > 0 ? ' · ' + p.childWorks.length + ' 子项' : '') + '</div></div>').join("") +
            snap.ghostProposals.filter((g) => g.areaId === area.id && !g.projectWorkKey).map((g) => '<div class="tcs-tone-ghost tcs-anim-sprout" style="border-radius:12px;padding:13px"><strong>' + esc(g.title) + '</strong><div style="font-size:11.5px;color:var(--tcs-muted);margin:4px 0 8px">' + esc(g.reason) + '</div><div style="display:flex;justify-content:flex-end;gap:6px"><button class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-dismiss="' + esc(g.id) + '">× 散去</button><button class="tcs-btn tcs-btn-sm tcs-btn-primary" data-accept="' + esc(g.id) + '">✓ 留下</button></div></div>').join("") +
            '</div>' +
            (area.crossAreaProjects && area.crossAreaProjects.length > 0 ? '<div class="tcs-cross-box"><div style="font-size:12px;font-weight:600;color:var(--tcs-muted);margin-bottom:8px">跨领域关联（' + area.crossAreaProjects.length + ' · 不重复计数）</div><div class="tcs-grid">' + area.crossAreaProjects.map((r) => '<div class="tcs-cross-card" data-open-proj="' + esc(r.primaryAreaId) + '|' + esc(r.workKey) + '"><div style="display:flex;justify-content:space-between;gap:6px"><strong>' + esc(r.title) + '</strong><span class="tcs-badge tcs-badge-mist">主归：' + esc(r.primaryAreaName) + '</span></div><div class="tcs-card-sub">' + esc(r.subtitle) + '</div></div>').join("") + '</div></div>' : '') +
            '</div>';
        } else if (area && proj) {
          const ghosts = snap.ghostProposals.filter((g) => g.projectWorkKey === proj.workKey);
          stageHtml = '<div class="tcs-l2-wrap ' + anim + '"><div class="tcs-l2-flex"><div class="tcs-l2-parent" data-node-id="' + esc(proj.workKey) + '" data-drop-proj="' + esc(area.id) + '|' + esc(proj.workKey) + '"><div style="font-size:11px;color:var(--tcs-muted)">' + esc(area.name) + '</div><strong style="font-size:15px">' + esc(proj.title) + '</strong><div class="tcs-card-sub" style="margin-top:5px">' + esc(proj.subtitle || proj.pulseLabel) + '</div><div style="font-size:11.5px;color:var(--tcs-muted);margin-top:6px">' + esc(proj.pulseLabel) + '</div></div>' +
            '<div class="tcs-l2-children">' +
            (proj.childWorks && proj.childWorks.length > 0 ? '<div class="tcs-branch-section"><span>子项（' + proj.childWorks.length + '）</span></div>' + proj.childWorks.slice(0, 8).map((c) => '<div class="tcs-l2-node"><strong>' + esc(c.title) + '</strong><div style="font-size:11.5px;color:var(--tcs-muted);margin-top:3px">' + esc(c.subtitle) + '</div></div>').join("") : '') +
            proj.advancements.map((adv) => '<div class="tcs-l2-node"><strong>' + esc(adv.title) + '</strong><div style="font-size:11.5px;color:var(--tcs-muted);margin-top:3px">' + esc(adv.reason) + '</div></div>').join("") +
            ghosts.map((g, i) => '<div class="tcs-l2-node tcs-tone-ghost tcs-anim-sprout" style="animation-delay:' + (i * 120) + 'ms"><strong>' + esc(g.title) + '</strong><div style="font-size:11.5px;color:var(--tcs-muted);margin:4px 0 8px">' + esc(g.reason) + '</div><div style="display:flex;justify-content:flex-end;gap:6px"><button class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-dismiss="' + esc(g.id) + '">× 散去</button><button class="tcs-btn tcs-btn-sm tcs-btn-primary" data-accept="' + esc(g.id) + '">✓ 留下</button></div></div>').join("") +
            '</div></div></div>';
        }

        const nonCold = snap.ghostProposals.filter((g) => g.kind !== "propose-areas");
        const pillHtml = nonCold.length > 0
          ? '<div class="tcs-change-pill"><span class="tcs-dot tcs-pulse" style="background:var(--tcs-primary)"></span><strong>' + esc(nonCold[0].agent) + ' 提议 +' + nonCold.length + ' 项</strong><button class="tcs-btn tcs-btn-sm tcs-btn-pill tcs-btn-primary" data-accept-all>全部留下</button><button class="tcs-btn tcs-btn-sm tcs-btn-pill tcs-btn-ghost" data-dismiss-all>散去</button></div>'
          : "";
        const radarHtml = snap.edgeRadar && snap.viewport.zoomLevel > 0
          ? '<div class="tcs-radar"><button class="tcs-btn tcs-btn-pill" style="background:var(--tcs-card);border-color:var(--tcs-warning)" data-open-area="' + esc(snap.edgeRadar.targetAreaId) + '">定位 ' + esc(snap.edgeRadar.label) + '</button></div>'
          : "";

        const activeInbox = snap.inbox.filter((i) => !i.cooled);
        const cooledInbox = snap.inbox.filter((i) => i.cooled);
        const sweepInbox = activeInbox.filter((i) => i.pocket === "sweep");
        const commitInbox = activeInbox.filter((i) => i.pocket === "commit");
        const sparkInbox = activeInbox.filter((i) => i.pocket === "spark");
        const ledgerList = snap.flowLedger || [];
        if (!saPickedTab) {
          if (sweepInbox.length > 0) saInboxTab = "sweep";
          else if (commitInbox.length > 0) saInboxTab = "commit";
          else if (sparkInbox.length > 0) saInboxTab = "spark";
          else if (ledgerList.length > 0) saInboxTab = "ledger";
        }
        const icloudInfo = snap.inboxDiagnostics && snap.inboxDiagnostics.icloud;
        let icloudDiag = "";
        if (icloudInfo && icloudInfo.status === "permission-denied") {
          icloudDiag = '<div class="tcs-diag-notice"><strong>iCloud 语音目录暂未授权</strong><div style="color:var(--tcs-muted);margin-top:3px">' + esc(icloudInfo.guidance || icloudInfo.message || "") + '</div></div>';
        } else if (icloudInfo && (icloudInfo.evictedCount || 0) > 0) {
          icloudDiag = '<div class="tcs-diag-notice"><strong>发现 ' + icloudInfo.evictedCount + ' 条云端占位语音</strong><div style="color:var(--tcs-muted);margin-top:3px">' + esc(icloudInfo.guidance || icloudInfo.message || "") + '</div></div>';
        }
        const renderInboxCard = (i) => {
          const badges = [];
          if (i.sprouting && i.threadLabel) badges.push('<span class="tcs-badge tcs-badge-teal">' + esc(i.threadLabel) + '</span>');
          if (i.pendingJournalFlush) badges.push('<span class="tcs-badge tcs-badge-ghost">待落日记</span>');
          const pocket = (key, label) => '<button class="tcs-inbox-chip-btn" data-sa-pocket="' + esc(i.id) + '|' + key + '">' + label + '</button>';
          const done = '<button class="tcs-inbox-chip-btn" data-sa-sweep-done="' + esc(i.id) + '">从清单划掉</button>';
          const main = i.pocket === "commit"
            ? '<button class="tcs-inbox-chip-btn is-primary" data-sa-inbox-week="' + esc(i.id) + '">放入本周</button>' + done
            : i.pocket === "spark" ? '<button class="tcs-inbox-chip-btn is-primary" data-sa-review="' + esc(i.id) + '">写入周复盘</button>' +
              '<button class="tcs-inbox-chip-btn" data-sa-archive-one="' + esc(i.id) + '">归档</button>'
            : done + '<button class="tcs-inbox-chip-btn" data-sa-sweep-tomorrow="' + esc(i.id) + '">明天再看</button>';
          const acts = i.cooled
            ? '<button class="tcs-inbox-chip-btn" data-sa-archive-one="' + esc(i.id) + '">归档</button>'
            : '<div class="tcs-inbox-actions">' + main + '<details><summary>移到</summary>' +
            (i.pocket === "commit" ? "" : pocket("commit", "别忘")) + (i.pocket === "spark" ? "" : pocket("spark", "想法")) +
            (i.pocket === "sweep" ? "" : pocket("sweep", "小尾巴")) + '</details></div>';
          return '<div class="tcs-inbox-card ' + (snap.viewport.selectedInboxId === i.id ? "tcs-tone-amber tcs-amber-resonate" : "") + (i.cooled ? " is-dimmed" : "") + '" draggable="true" data-inbox-id="' + esc(i.id) + '">' +
            (badges.length > 0 ? '<div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:4px">' + badges.join("") + '</div>' : '') +
            '<div style="font-size:12px">' + esc(i.text) + '</div><div style="font-size:10.5px;color:var(--tcs-muted);margin-top:4px">' + esc(i.sourceLabel) + (i.ageDays > 0 ? ' · ' + i.ageDays + '天前' : '') + '</div>' + acts + '</div>';
        };
        const cooledHtml = saInboxTab === "spark" && cooledInbox.length > 0
          ? '<details class="tcs-cooled-box"><summary>已收起的旧想法（' + cooledInbox.length + '）</summary><div class="tcs-cooled-list">' + cooledInbox.map(renderInboxCard).join("") + '</div></details>'
          : "";
        const saPocketTabs = '<div class="tcs-pocket-tabs">' +
          '<button class="tcs-pocket-tab ' + (saInboxTab === "sweep" ? "is-active" : "") + '" data-sa-inbox-tab="sweep">小尾巴 ' + sweepInbox.length + '</button>' +
          '<button class="tcs-pocket-tab ' + (saInboxTab === "commit" ? "is-active" : "") + '" data-sa-inbox-tab="commit">别忘 ' + commitInbox.length + '</button>' +
          '<button class="tcs-pocket-tab ' + (saInboxTab === "spark" ? "is-active" : "") + '" data-sa-inbox-tab="spark">想法 ' + sparkInbox.length + '</button>' +
          '<button class="tcs-pocket-tab ' + (saInboxTab === "ledger" ? "is-active" : "") + '" data-sa-inbox-tab="ledger">去向 ' + ledgerList.filter((e) => !e.undone).length + '</button>' +
          '</div>';
        const curSaList = saInboxTab === "sweep" ? sweepInbox : saInboxTab === "commit" ? commitInbox : sparkInbox;
        const renderFlow = (entry) => {
          const conflict = !entry.undone && ledgerConflict?.entryId === entry.id;
          const action = entry.undone
            ? '<span class="sa-facts">' + (entry.keptDestination ? "已放回收件，未改原处" : "已撤回") + '</span>'
            : conflict ? "" : '<button class="tcs-inbox-chip-btn" data-sa-undo-ledger="' + esc(entry.id) + '">撤回</button>';
          return '<div class="tcs-ledger-row ' + (entry.undone ? "is-undone" : "") + '">' +
            '<div class="sa-row"><span class="sa-facts">' + esc(entry.destinationLabel) + '</span>' + action + '</div>' +
            '<div>' + esc(entry.text) + '</div>' +
            (conflict ? '<div class="sa-proof" role="alert">' + esc(ledgerConflict.message) +
              '<div class="sa-row"><button class="tcs-inbox-chip-btn" data-sa-ledger-cancel>取消</button>' +
              '<button class="tcs-inbox-chip-btn is-primary" data-sa-ledger-keep="' + esc(entry.id) + '">仅放回收件</button></div></div>' : "") + '</div>';
        };
        const liveFlows = ledgerList.filter(row => !row.undone);
        const history = ledgerList.filter(row => row.undone);
        const saInboxBody = saInboxTab === "ledger"
          ? (ledgerList.length === 0 ? '<p class="sa-facts">近 7 天没有记录</p>' : liveFlows.map(renderFlow).join("") +
            (history.length ? '<details class="sa-proof"><summary style="cursor:pointer">已撤回（' + history.length + '）</summary>' +
              history.map(renderFlow).join("") + '</details>' : ""))
          : (curSaList.length === 0 ? '<p class="sa-facts">暂无收件</p>' : curSaList.map(renderInboxCard).join("")) + cooledHtml;

        const activeRestart = snap.restartDeck && !dismissedRestarts.has(snap.restartDeck.id) ? snap.restartDeck : null;
        let restartHtml = "";
        if (activeRestart) {
          const promises = activeRestart.promises || [];
          const changes = activeRestart.changes || [];
          const carry = activeRestart.carryover;
          const note = (id, title) => '<button type="button" data-sa-note="' + esc(id) + '">' + esc(title) + '</button>';
          const project = (id, title) => snap.areas.some(a => a.projects.some(p => p.workKey === id))
            ? '<button type="button" data-sa-project="' + esc(id) + '">' + esc(title) + '</button>'
            : '<span>' + esc(title) + '</span>';
          restartHtml = '<div class="tcs-restart-overlay"><div class="tcs-restart-card sa-sheet" role="dialog" aria-label="这几天">' +
            '<div class="sa-row"><strong>' + esc(activeRestart.title) + '</strong>' +
              '<button class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-sa-restart-skip>稍后看</button></div>' +
            promises.map(p => '<div class="tcs-restart-line">' + note(p.id, p.text) +
              '<div class="sa-facts">' + [p.date ? "约定 " + p.date : "", p.recorded ? "记录 " + p.recorded : ""].filter(Boolean).map(esc).join(" · ") + '</div></div>').join("") +
            (activeRestart.slides[0]?.lines || []).map((text, i) => '<div class="tcs-restart-line">' +
              (i === 0 ? project(activeRestart.projectWorkKey, text) : esc(text)) + '</div>').join("") +
            (changes.length ? '<details><summary>其他更新 ' + changes.length + '</summary>' + changes.map(row =>
              '<div class="sa-proof">' + (row.kind === "note" ? note(row.id, row.title) : project(row.id, row.title)) +
              ' <span class="sa-facts">' + esc(new Date(row.updatedAt).toLocaleDateString("zh-CN")) + '</span></div>').join("") + '</details>' : "") +
            (carry ? '<div class="sa-proof">' + esc(carry.label) + '</div><button class="tcs-btn tcs-btn-sm" data-sa-restart-settle>放回本周</button>' : "") +
            '</div></div>';
        }

        rootEl.innerHTML =
          '<div class="tcs-root" data-theme="' + theme + '">' +
          '<div class="tcs-bar"><div class="tcs-bar-left">' +
          '<div class="tcs-tabs"><button class="tcs-tab ' + (activeTab === "season" ? "is-active" : "") + '" data-sa-tab="season">季节星区</button><button class="tcs-tab ' + (activeTab === "week" ? "is-active" : "") + '" data-sa-tab="week">本周容器</button><button class="tcs-tab ' + (activeTab === "today" ? "is-active" : "") + '" data-sa-tab="today">今日容器</button><button class="tcs-tab ' + (activeTab === "reflect" ? "is-active" : "") + '" data-sa-tab="reflect">回望室</button></div>' +
          (activeTab === "season" ? '<button class="tcs-btn" data-zoom-out ' + (snap.viewport.zoomLevel === 0 && !cold ? "disabled" : "") + '>拉远</button><span style="font-size:12px;font-weight:600">' + (area ? esc(area.name) + (proj ? " / " + esc(proj.title) : "") : "") + '</span>' : '') +
          '</div>' +
          '<div class="tcs-bar-right"><span class="tcs-standalone-status"><span class="tcs-dot" style="background:var(--tcs-success)"></span>最近同步于 ' + esc(lastRead) + '</span>' +
          (activeTab === "season" && snap.areas.length ? '<button class="tcs-btn" data-coldstart>调整分组</button>' : '') +
          (snap.time?.canUndo && batchUndo && batchUndo === snap.time.undoToken ? '<button class="tcs-btn" data-sa-carry-undo>撤销放回本周</button>' : '') +
          (snap.canUndo ? '<button class="tcs-btn tcs-btn-ghost" data-undo>撤销</button>' : '') +
          '<button class="tcs-btn tcs-btn-ghost" data-toggle-theme>' + (theme === "dark" ? "浅色" : "深色") + '</button></div></div>' +
          '<div class="tcs-body"><div class="tcs-stage-wrap"><div class="tcs-stage">' + stageHtml + '</div>' + radarHtml + pillHtml + restartHtml + '</div>' +
          '<aside class="tcs-inbox-pane"><div class="tcs-inbox-head"><strong>收件 (' + activeInbox.length + ')</strong><button class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-sa-refine-ai>AI 轻梳理</button></div>' + saPocketTabs + icloudDiag + '<div class="tcs-inbox-list">' +
          saInboxBody +
          '</div></aside></div></div>';
      }

      rootEl.addEventListener("click", (e) => {
        if (e.target.closest("summary")) return;
        const t = e.target.closest("[data-sa-inbox-tab],[data-sa-refine-ai],[data-sa-sweep-done],[data-sa-sweep-tomorrow],[data-sa-pocket],[data-sa-review],[data-sa-archive-one],[data-sa-undo-ledger],[data-sa-restart-skip],[data-sa-restart-settle],[data-sa-project],[data-sa-note],[data-sa-inbox-week],[data-sa-ledger-keep],[data-sa-ledger-cancel],[data-sa-carry-undo],[data-sa-tab],[data-sa-week-day],[data-sa-week-toggle],[data-sa-carry],[data-sa-focus],[data-sa-shield],[data-sa-day-toggle],[data-sa-focus-pause],[data-sa-focus-finish],[data-zoom-out],[data-coldstart],[data-undo],[data-toggle-theme],[data-cs-commit],[data-cs-dismiss],[data-accept],[data-dismiss],[data-accept-all],[data-dismiss-all],[data-open-proj],[data-open-area],[data-inbox-id]");
        if (!t || !snap) return;
        if (t.dataset.saInboxTab) { feedback.hidden = true; saInboxTab = t.dataset.saInboxTab; saPickedTab = true; render(); return; }
        if (t.hasAttribute("data-sa-refine-ai")) { void dispatch({ type: "refine-inbox-ai" }); return; }
        if (t.dataset.saSweepDone) { e.stopPropagation(); void dispatch({ type: "sweep-complete", inboxId: t.dataset.saSweepDone, disposition: "done" }); return; }
        if (t.dataset.saSweepTomorrow) { e.stopPropagation(); void dispatch({ type: "sweep-complete", inboxId: t.dataset.saSweepTomorrow, disposition: "tomorrow" }); return; }
        if (t.dataset.saPocket) { e.stopPropagation(); const [id, pk] = t.dataset.saPocket.split("|"); void dispatch({ type: "set-inbox-pocket", inboxId: id, pocket: pk }); return; }
        if (t.dataset.saReview) { e.stopPropagation(); void dispatch({ type: "archive-to-review", inboxId: t.dataset.saReview }); return; }
        if (t.dataset.saArchiveOne) { e.stopPropagation(); void dispatch({ type: "archive-inbox-items", inboxIds: [t.dataset.saArchiveOne] }); return; }
        if (t.dataset.saUndoLedger) { e.stopPropagation(); void dispatch({ type: "undo-ledger-entry", entryId: t.dataset.saUndoLedger }); return; }
        if (t.dataset.saInboxWeek) {
          const item = snap.inbox.find(row => row.id === t.dataset.saInboxWeek);
          if (item) void dispatch({ type: "time", action: {
            type: "add-week-move", title: item.text.slice(0, 120), sourceInboxId: item.id,
          } });
          return;
        }
        if (t.hasAttribute("data-sa-ledger-cancel")) { ledgerConflict = null; render(); return; }
        if (t.dataset.saLedgerKeep && ledgerConflict?.entryId === t.dataset.saLedgerKeep) {
          void dispatch({ type: "undo-ledger-entry", entryId: t.dataset.saLedgerKeep, keepDestination: true });
          return;
        }
        if (t.hasAttribute("data-sa-carry-undo") && batchUndo && batchUndo === snap.time?.undoToken) {
          void dispatch({ type: "time", action: { type: "undo-time", expectedUndoToken: batchUndo } });
          return;
        }
        const activeRestart = snap.restartDeck && !dismissedRestarts.has(snap.restartDeck.id) ? snap.restartDeck : null;
        if (activeRestart && t.hasAttribute("data-sa-restart-skip")) {
          dismissedRestarts.add(activeRestart.id);
          render();
          return;
        }
        if (activeRestart && t.hasAttribute("data-sa-restart-settle") && activeRestart.carryover) {
          const { expectedToday, expectedWeekKey, expectedCarryoverIds, expectedWeekOpenCount } = activeRestart.carryover;
          void dispatch({ type: "time", action: {
            type: "ack-workbench-restart", settleCarryoverToWeek: true,
            expectedToday, expectedWeekKey, expectedCarryoverIds, expectedWeekOpenCount,
            undoOrigin: crypto.randomUUID(),
          } });
          return;
        }
        if (activeRestart && (t.dataset.saNote || t.dataset.saProject)) {
          dismissedRestarts.add(activeRestart.id);
          const item = snap.inbox.find(row => row.id === t.dataset.saNote);
          const area = snap.areas.find(a => a.projects.some(p => p.workKey === t.dataset.saProject));
          if (item) {
            saPickedTab = true;
            saInboxTab = item.pocket;
            render();
            const card = Array.from(rootEl.querySelectorAll("[data-inbox-id]")).find(el => el.dataset.inboxId === item.id);
            if (card) { card.tabIndex = -1; card.focus(); card.scrollIntoView({ block: "nearest" }); }
          } else if (area) {
            void dispatch({ type: "set-viewport", source: "standalone", viewport: {
              activeTab: "season", zoomLevel: 2, areaId: area.id, projectWorkKey: t.dataset.saProject,
            } });
          }
          return;
        }
        if (t.dataset.saTab) { void dispatch({ type: "set-viewport", source: "standalone", viewport: { activeTab: t.dataset.saTab } }); return; }
        if (t.dataset.saWeekDay && snap.time) {
          const [mId, sId] = t.dataset.saWeekDay.split("|");
          const mv = snap.time.weekMoves.find((m) => m.id === mId);
          if (mv) void dispatch({ type: "time", action: { type: "place-day-item", title: mv.title, slotId: sId, weekMoveId: mv.id, areaId: mv.areaId || null, projectWorkKey: mv.projectWorkKey || null } });
          return;
        }
        if (t.dataset.saWeekToggle) { void dispatch({ type: "time", action: { type: "toggle-week-move-state", moveId: t.dataset.saWeekToggle } }); return; }
        if (t.dataset.saCarry) { const [cId, dec] = t.dataset.saCarry.split("|"); void dispatch({ type: "time", action: { type: "triage-carryover", itemId: cId, decision: dec } }); return; }
        if (t.dataset.saFocus) { void dispatch({ type: "time", action: { type: "start-focus", dayItemId: t.dataset.saFocus } }); return; }
        if (t.dataset.saShield) { void dispatch({ type: "time", action: { type: "create-calendar-shield", itemId: t.dataset.saShield } }); return; }
        if (t.dataset.saDayToggle) { void dispatch({ type: "time", action: { type: "toggle-day-item-done", itemId: t.dataset.saDayToggle } }); return; }
        if (t.hasAttribute("data-sa-focus-pause") && snap.time && snap.time.activeFocus) { void dispatch({ type: "time", action: { type: snap.time.activeFocus.status === "paused" ? "resume-focus" : "pause-focus" } }); return; }
        if (t.hasAttribute("data-sa-focus-finish")) { void dispatch({ type: "time", action: { type: "finish-focus" } }); return; }
        if (t.hasAttribute("data-toggle-theme")) { theme = theme === "dark" ? "light" : "dark"; render(); return; }
        if (t.hasAttribute("data-coldstart")) { void dispatch({ type: "trigger-cold-start", agent: "standalone" }); return; }
        if (t.hasAttribute("data-undo") && snap.undoToken) { void dispatch({ type: "undo", expectedUndoToken: snap.undoToken }); return; }
        if (t.hasAttribute("data-zoom-out")) {
          const z = snap.viewport.zoomLevel;
          if (z > 0) void dispatch({ type: "set-viewport", source: "standalone", viewport: { zoomLevel: z - 1, areaId: z === 1 ? null : snap.viewport.areaId, projectWorkKey: z <= 2 ? null : snap.viewport.projectWorkKey } });
          return;
        }
        if (t.dataset.csCommit) { void dispatch({ type: "resolve-proposals", decisions: [{ proposalId: t.dataset.csCommit, action: "accept" }] }); return; }
        if (t.dataset.csDismiss) { void dispatch({ type: "resolve-proposals", decisions: [{ proposalId: t.dataset.csDismiss, action: "dismiss" }] }); return; }
        if (t.dataset.accept) { void dispatch({ type: "resolve-proposals", decisions: [{ proposalId: t.dataset.accept, action: "accept" }] }); return; }
        if (t.dataset.dismiss) { void dispatch({ type: "resolve-proposals", decisions: [{ proposalId: t.dataset.dismiss, action: "dismiss" }] }); return; }
        if (t.hasAttribute("data-accept-all")) {
          void dispatch({ type: "resolve-proposals", decisions: snap.ghostProposals.filter((g) => g.kind !== "propose-areas").map((g) => ({ proposalId: g.id, action: "accept" })) });
          return;
        }
        if (t.hasAttribute("data-dismiss-all")) { void dispatch({ type: "dismiss-all-proposals" }); return; }
        if (t.dataset.openProj) {
          const [aId, pKey] = t.dataset.openProj.split("|");
          void dispatch({ type: "set-viewport", source: "standalone", viewport: { zoomLevel: 2, areaId: aId, projectWorkKey: pKey } });
          return;
        }
        if (t.dataset.openArea && !e.target.closest("[data-area-drag]")) {
          void dispatch({ type: "set-viewport", source: "standalone", viewport: { zoomLevel: 1, areaId: t.dataset.openArea, projectWorkKey: null } });
          return;
        }
        if (t.dataset.inboxId) {
          const next = snap.viewport.selectedInboxId === t.dataset.inboxId ? null : t.dataset.inboxId;
          void dispatch({ type: "set-viewport", source: "standalone", viewport: { selectedInboxId: next } });
        }
      });

      rootEl.addEventListener("dragstart", (e) => {
        const card = e.target.closest("[data-inbox-id]");
        if (card) draggingInboxId = card.dataset.inboxId;
      });
      rootEl.addEventListener("dragover", (e) => {
        if (!draggingInboxId) return;
        const dst = e.target.closest("[data-drop-area],[data-drop-proj]");
        if (dst) { e.preventDefault(); dst.classList.add("tcs-drop-active"); }
      });
      rootEl.addEventListener("dragleave", (e) => {
        const dst = e.target.closest("[data-drop-area],[data-drop-proj]");
        if (dst) dst.classList.remove("tcs-drop-active");
      });
      rootEl.addEventListener("drop", (e) => {
        if (!draggingInboxId) return;
        const p = e.target.closest("[data-drop-proj]");
        const a = e.target.closest("[data-drop-area]");
        if (!p && !a) return;
        e.preventDefault();
        const id = draggingInboxId; draggingInboxId = null;
        if (p) { const [aId, pKey] = p.dataset.dropProj.split("|"); void dispatch({ type: "drop-inbox", inboxId: id, areaId: aId, projectWorkKey: pKey }); }
        else if (a) { void dispatch({ type: "drop-inbox", inboxId: id, areaId: a.dataset.dropArea }); }
      });

      rootEl.addEventListener("mouseover", (e) => {
        const card = e.target.closest("[data-inbox-id]");
        const next = card ? card.dataset.inboxId : null;
        if (next === hoveredInboxId || !snap) return;
        hoveredInboxId = next;
        const item = snap.inbox.find((i) => i.id === (hoveredInboxId || snap.viewport.selectedInboxId));
        rootEl.querySelectorAll("[data-node-id]").forEach((el) => {
          const nid = el.dataset.nodeId;
          el.classList.toggle("tcs-amber-resonate", Boolean(item && (item.matchAreaIds.includes(nid) || item.matchProjectWorkKeys.includes(nid))));
        });
      });

      window.addEventListener("keydown", (e) => {
        const activeRestart = snap && snap.restartDeck && !dismissedRestarts.has(snap.restartDeck.id) ? snap.restartDeck : null;
        if (e.isComposing || e.keyCode === 229) return;
        if (activeRestart && e.key === "Escape") {
          e.preventDefault();
          dismissedRestarts.add(activeRestart.id);
          render();
          return;
        }
        if (e.key === "Escape" && snap && snap.viewport.zoomLevel > 0) {
          const z = snap.viewport.zoomLevel;
          void dispatch({ type: "set-viewport", source: "standalone", viewport: { zoomLevel: z - 1, areaId: z === 1 ? null : snap.viewport.areaId, projectWorkKey: z <= 2 ? null : snap.viewport.projectWorkKey } });
        }
      });

      void refresh();
      const es = new EventSource("/stage/events?token=" + encodeURIComponent(TOKEN) + "&instanceId=" + encodeURIComponent(INSTANCE));
      es.addEventListener("stage", (ev) => {
        try { received(JSON.parse(ev.data)); } catch { disconnected(); }
      });
      es.addEventListener("error", () => disconnected());
    })();
  </script>
</body>
</html>`;
}
