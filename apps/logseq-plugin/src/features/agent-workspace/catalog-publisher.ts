import type { PageEntity } from "@logseq/libs/dist/LSPlugin";
import { catalogReads, catalogSlices } from "../../catalog-scheduler.ts";
import { createCatalogIndex, SupersededCatalogRead } from "./catalog-scan.ts";
import { readScopedPrivateItem, writeScopedPrivateItem } from "../../scoped-private-storage.ts";
import { parseWorkspaceDescriptor, type CatalogWork, type WorkspacePluginDescriptor, WorkspaceError } from "@task-copilot/contracts";
import { desktopBridge, desktopFiles } from "../../host/desktop-files.ts";
import { hostDocument } from "../../host/panel-host.ts";
import { graphIdentity } from "../../graph-adapter.ts";
import { stageGraphMetadata } from "./stage-graph.ts";
import { readSelectedPages, saveSelectedPages, resolveSelectedPage } from "./catalog-pages.ts";
import type { SourceScope } from "../../workspace/source-protocol.ts";
import { collectCatalog, type CatalogBlock, type CatalogFormal } from "./work-catalog.ts";
import { catalogChoiceKeys, catalogContext, explainBlockWork, isIncluded, readCatalogParents, readDiscovery, selectedPageFor, writeDiscovery } from "./catalog-local.ts";
import { appendCaptureToJournalDate, readJournalSignalsInSlices, findJournalPageByDay, journalDayFromMs, readRecentJournalBlocks } from "./journal-inbox.ts";
import { appendEveningNote, collectJournalFootprints } from "../stage/evening-journal.ts";

interface PendingJournalCapturePayload {
  captureId: string;
  kind?: "capture" | "evening-note";
  requestId?: string;
  graphId?: string;
  text?: string;
  formattedLine: string;
  journalDate: string;
}

export interface CatalogPublisherOptions {
  debounceMs?: number;
  immediateDebounceMs?: number;
  cooldownMs?: number;
  heartbeatMs?: number;
  journalScanCacheMs?: number;
  onError?: (error: unknown) => void;
  directoryCandidate?: (scope: SourceScope, materialGraph: string) => boolean;
}

const DEFAULT_DEBOUNCE_MS = 5_000;
const DEFAULT_IMMEDIATE_DEBOUNCE_MS = 250;
const DEFAULT_COOLDOWN_MS = 15_000;
const DEFAULT_HEARTBEAT_MS = 300_000;
const DEFAULT_JOURNAL_SCAN_CACHE_MS = 30_000;

function isHostHidden(): boolean {
  const doc = hostDocument() ?? (typeof document !== "undefined" ? document : null);
  return doc?.visibilityState === "hidden";
}

/** The local index works independently of the optional DSH metadata publisher. */
export function installCatalogPublisher(
  formal: () => Promise<CatalogFormal[]>,
  resolveDirectory: (scope: SourceScope) => Promise<string | undefined>,
  options: CatalogPublisherOptions = {},
) {
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const immediateDebounceMs = options.immediateDebounceMs ?? DEFAULT_IMMEDIATE_DEBOUNCE_MS;
  const cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const journalScanCacheMs = options.journalScanCacheMs ?? DEFAULT_JOURNAL_SCAN_CACHE_MS;

  let disposed = false, generation = 0, publishing = false, publishAgain = false, pendingForce = false, timer: number;
  let lastPublishAt = 0;
  let lastJournalScanAt = 0;
  let journalDirty = true;
  let dirtySincePublish = true;
  let lastGraphSignature: string | null = null;
  let lastCatalogSignature: string[] | null = null;
  let lastSignalsSignature: string | null = null;
  let cachedDotDir: string | null = null;
  const index = createCatalogIndex();
  const knownJournalPageIds = new Set<number>();
  const knownNonJournalPageIds = new Set<number>();
  let preferencesQueue = Promise.resolve();
  let captureLoopRunning = false;
  let captureLoopAbort: AbortController | null = null;
  const processedCaptureIds = new Set<string>();
  const listeners = new Set<() => void>();
  const report = (error: unknown) => {
    if (disposed || error instanceof SupersededCatalogRead ||
        error instanceof WorkspaceError && error.code === "GRAPH_SCOPE_CHANGED") return;
    if (options.onError) options.onError(error);
    else console.warn("工作目录暂未完成核验。", error);
  };

  const rememberPages = (pages: readonly PageEntity[]) => {
    knownJournalPageIds.clear();
    knownNonJournalPageIds.clear();
    for (const page of pages) {
      if (typeof page.id !== "number") continue;
      if (page["journal?"] === true || page.type === "journal" || typeof page.journalDay === "number") {
        knownJournalPageIds.add(page.id);
        knownNonJournalPageIds.delete(page.id);
      } else {
        knownNonJournalPageIds.add(page.id);
      }
    }
  };

  const isJournalChangeEvent = (event: unknown): boolean => {
    const blocks = (event as {
      blocks?: ReadonlyArray<{
        page?: { id?: number; "journal?"?: boolean; journalDay?: number; "journal-day"?: number };
      }>;
    } | undefined)?.blocks;
    if (!Array.isArray(blocks) || blocks.length === 0) return true;
    for (const block of blocks) {
      const page = block?.page;
      if (!page) return true;
      if (page["journal?"] === true || typeof page.journalDay === "number" || typeof page["journal-day"] === "number") {
        return true;
      }
      if (typeof page.id !== "number") return true;
      if (knownJournalPageIds.has(page.id) || !knownNonJournalPageIds.has(page.id)) return true;
    }
    return false;
  };

  const context = () => {
    const epoch = generation;
    return catalogContext(() => { if (disposed || epoch !== generation) throw new WorkspaceError("GRAPH_SCOPE_CHANGED"); });
  };
  type Context = Awaited<ReturnType<typeof context>>;
  const readers = (check: () => void) => {
    let useBatch = true;
    return {
      getBlock: (id: string | number) => logseq.Editor.getBlock(id),
      readParents: async (ids: readonly number[]) => {
        if (useBatch) {
          try {
            return await readCatalogParents(ids);
          } catch (error) {
            check();
            useBatch = false;
            console.warn("批量读取上级块不可用，改用逐项核验。", error);
          }
        }
        return new Map();
      },
    };
  };
  const read = async () => {
    const scope = await context();
    const check = index.observe(scope.check);
    const { preferences, allPages, blocks, pages, index: pageIndex } = await index.scan(scope);
    check();
    rememberPages(allPages);
    const snapshot = await collectCatalog({ ...scope, check, blocks, pages, pageMeta: pageIndex.pageMeta,
      formal: [], ...readers(check) });
    const markById = new Map(blocks.map(block => [block.uuid, block]));
    const works = snapshot.works.filter(work => isIncluded(work, preferences)).map(work =>
      work.workRef.kind === "logseq" && work.workRef.sourceKind === "block" ? explainBlockWork(work, markById.get(work.workRef.rootUuid)) : work);
    // Local search is available even without discovery or a work directory.
    // Ordinary pages are not collected/published to DSH by searching them.
    const notes=allPages.filter(page=>page.uuid&&page.name&&!["whiteboard","property","hidden"].includes(page.type??""))
      .map(page=>({uuid:page.uuid,name:page.originalName??page.name,updatedAt:page.updatedAt??0,hasFile:!!page.file||!!page["journal?"],journal:!!page["journal?"]}));
    check();
    return { ...snapshot, works, notes, enabled: preferences.enabled };
  };

  const publish = async (force = false) => {
    const epoch = generation;
    const check = index.observe(() => { if (disposed || epoch !== generation) throw new WorkspaceError("GRAPH_SCOPE_CHANGED"); });
    const graph = await logseq.App.getCurrentGraph(); check();
    const metadata = await stageGraphMetadata(graph, logseq.App); check();
    const graphId = metadata.graphId ?? "";
    let path = String(logseq.settings?.agentWorkspaceDescriptor ?? "").trim();
    if (!path) {
      if (!cachedDotDir) {
        const dot = await desktopBridge().doAction(["getLogseqDotDirRoot"]); check();
        if (typeof dot === "string" && dot.endsWith("/.logseq")) cachedDotDir = dot;
      }
      if (cachedDotDir) path = `${cachedDotDir.slice(0,-8)}/.task-copilot-workspace/workspace-plugin.json`;
    }
    if (!path.startsWith("/")) return;
    const descriptor = parseWorkspaceDescriptor(JSON.parse(await desktopFiles(() => graphId).read(path)), true) as WorkspacePluginDescriptor; check();
    const headers = {"content-type": "application/json", "x-workspace-plugin": descriptor.pluginToken, "x-workspace-instance": descriptor.instanceId};
    // Report the live Graph before catalog collection. A DB Graph or no Graph clears the previous file path.
    const graphSig = JSON.stringify([descriptor.instanceId, metadata]);
    if (force || graphSig !== lastGraphSignature) {
      const graphRes = await fetch(`${descriptor.baseUrl}/plugin/stage/graph`, {method: "POST", headers, body: JSON.stringify(metadata), signal: AbortSignal.timeout(10000)})
        .catch(error => { report(error); return undefined; });
      check();
      if (graphRes?.ok) lastGraphSignature = graphSig;
      else if (graphRes) report(new Error("图谱位置暂未发布。"));
    }
    check();
    if (!graph) {
      lastPublishAt = Date.now();
      dirtySincePublish = false;
      return;
    }
    const scope = { graphId, graphName: graph.name || graphId, check };
    const scan = await index.scan(scope);
    check();
    const { preferences, pages, allPages, index: { pageMeta } } = scan;
    const blocks = scan.blocks.slice(); // private formal anchors must never enter local search
    rememberPages(allPages);
    // Background discovery and publication are read-only for the Graph.
    // Persisting a block's native ID belongs to an explicit user operation,
    // never to catalog refresh (including the legacy discovery path).
    const cachedFormal = await readScopedPrivateItem(logseq.FileStorage, "work-catalog-formal-metadata", graphId, check);
    let objects: CatalogFormal[];
    try {
      objects = await formal();
    } catch (error) {
      check();
      if (typeof cachedFormal !== "string") throw error;
      report(error);
      objects = JSON.parse(cachedFormal) as CatalogFormal[];
    }
    check();
    const text = JSON.stringify(objects);
    if (cachedFormal !== text) {
      // A failed cache write is not evidence that older formal data is newer.
      try { await writeScopedPrivateItem(logseq.FileStorage, "work-catalog-formal-metadata", graphId, text, check); }
      catch (error) { check(); report(error); }
      check();
    }
    const byUuid = new Map(blocks.map(block => [block.uuid, block]));
    const missing = new Set<string>(), anchors = new Map<string, string>();
    for (const item of objects) {
      const anchor = item.anchor as { graphId?: string; externalId?: string } | null;
      if (anchor?.graphId !== graphId || !anchor.externalId) continue;
      anchors.set(item.object.id, anchor.externalId);
      if (!byUuid.has(anchor.externalId)) missing.add(anchor.externalId);
    }
    const extras = await catalogReads([...missing], check, id => logseq.Editor.getBlock(id));
    for (const block of extras) {
      if (block) { blocks.push(block as CatalogBlock); byUuid.set(block.uuid, block as CatalogBlock); }
    }
    const snapshot = await collectCatalog({ ...scope, blocks, pages, pageMeta, formal: objects, ...readers(check) });
    snapshot.works = snapshot.works.filter(work => isIncluded(work, preferences)).map(work =>
      preferences.enabled && work.workRef.kind === "logseq" && work.workRef.sourceKind === "block" ? explainBlockWork(work, byUuid.get(work.workRef.rootUuid)) : work);

    const directoryRequests: Array<{ work: CatalogWork; source: SourceScope }> = [];
    await catalogSlices(snapshot.works, check, work => {
      const ref = work.workRef;
      const isPage = ref.kind === "logseq" && ref.sourceKind === "page";
      const rootUuid = ref.kind === "logseq" ? isPage ? work.pageSourceUuid : ref.rootUuid : anchors.get(ref.objectId);
      if (!rootUuid) return;
      const source: SourceScope = { graphId, rootUuid, ...(isPage ? { kind: "page", pageName: work.title } : {}) };
      if (!options.directoryCandidate || options.directoryCandidate(source, graph.path ?? graphId)) {
        directoryRequests.push({ work, source });
      }
    });
    await catalogReads(directoryRequests, check, async ({ work, source }) => {
      const directory = await resolveDirectory(source);
      check();
      if (directory) work.directory = directory;
    });

    // Compare exact rows in slices. Envelope timestamps change on every scan;
    // build the large wire payload only after a meaningful difference.
    const catalogSig = [JSON.stringify([descriptor.instanceId, snapshot.schemaVersion, graphId, scope.graphName])];
    const works: CatalogWork[] = [];
    await catalogSlices(snapshot.works, check, ({ reason, ...work }) => {
      if (preferences.enabled && reason) work.location = `${work.location} · ${reason}`.slice(0, 2000);
      works.push(work);
      catalogSig.push(JSON.stringify({ ...work, updatedAt: work.updatedAt === snapshot.refreshedAt ? 0 : work.updatedAt ?? 0 }));
    });
    if (force || lastCatalogSignature?.length !== catalogSig.length ||
        catalogSig.some((row, i) => lastCatalogSignature?.[i] !== row)) {
      if (graphIdentity(await logseq.App.getCurrentGraph()) !== graphId) throw new WorkspaceError("GRAPH_SCOPE_CHANGED");
      check();
      // If a POST races edit A→B→A or loses its response, the receiver
      // might already hold B. Never deduplicate against an uncertain A.
      lastCatalogSignature = null;
      const response = await fetch(`${descriptor.baseUrl}/plugin/catalog`, {method: "POST", headers, body: JSON.stringify({ ...snapshot, works }), signal: AbortSignal.timeout(10000)});
      check();
      if (!response.ok) throw new Error("工作目录暂未发布");
      lastCatalogSignature = catalogSig;
    }
    lastPublishAt = Date.now();
    dirtySincePublish = false;

    // Non-fatal D-63 journal recall projection & pending capture flush
    try {
      const nowMs = Date.now();
      const shouldScanJournals =
        force || journalDirty || lastJournalScanAt === 0 || (nowMs - lastJournalScanAt >= journalScanCacheMs);
      if (shouldScanJournals) {
        const graphPath = typeof graph.path === "string" && graph.path.startsWith("/") ? graph.path : undefined;
        const journalBlocks = await readRecentJournalBlocks(check, 30);
        check();
        for (const block of journalBlocks) {
          if (typeof block.page?.id === "number") knownJournalPageIds.add(block.page.id);
        }
        const archivedNames = new Set<string>();
        if (pageMeta) {
          for (const [key, meta] of pageMeta) {
            if (meta.archived) archivedNames.add(key);
          }
        }
        const signals = await readJournalSignalsInSlices({ blocks: journalBlocks, archivedPageNames: archivedNames, now: nowMs }, check);
        const todayJournal = collectJournalFootprints(journalBlocks, nowMs);
        const signalsSig = JSON.stringify([
          descriptor.instanceId,
          graphId,
          scope.graphName,
          graphPath ?? "",
          signals,
          todayJournal,
        ]);
        if (force || signalsSig !== lastSignalsSignature) {
          lastSignalsSignature = null;
          const sigRes = await fetch(`${descriptor.baseUrl}/plugin/stage/journal-signals`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-workspace-plugin": descriptor.pluginToken,
              "x-workspace-instance": descriptor.instanceId,
            },
            body: JSON.stringify({
              graphId,
              graphName: scope.graphName,
              ...(graphPath ? { graphPath } : {}),
              signals,
              todayJournal,
            }),
            signal: AbortSignal.timeout(8000),
          });
          check();
          if (!sigRes.ok) throw new Error("日记信号暂未发布。");
          const parsedSig = (await sigRes.json()) as { value?: { pendingCaptures?: number } };
          check();
          lastSignalsSignature = signalsSig;
          if ((parsedSig.value?.pendingCaptures ?? 0) > 0) {
            await drainPendingCaptures(descriptor, graphId, allPages);
          }
        }
        check();
        if (signalsSig === lastSignalsSignature) {
          lastJournalScanAt = Date.now();
          journalDirty = false;
        }
      }
    } catch (error) {
      check();
      journalDirty = true;
      report(error);
    }
    check();
    ensureCaptureLoop(descriptor, graphId);
  };

  const flushCaptures = async (
    descriptor: WorkspacePluginDescriptor,
    captures: readonly PendingJournalCapturePayload[],
    preloadedPages?: readonly PageEntity[],
  ) => {
    if (disposed || captures.length === 0) return;
    const liveGraph = await logseq.App.getCurrentGraph();
    if (!liveGraph) return;
    const liveGraphId = graphIdentity(liveGraph);
    for (const cap of captures) {
      if (disposed || processedCaptureIds.has(cap.captureId)) continue;
      if (cap.graphId && cap.graphId !== liveGraphId) continue;
      if (cap.kind === "evening-note" && (!cap.graphId || !cap.text?.trim())) continue;
      processedCaptureIds.add(cap.captureId);
      try {
        let pagesForCap = preloadedPages;
        if (!pagesForCap && cap.kind === "evening-note") {
          const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(cap.journalDate.trim());
          const targetDay = match ? Number(`${match[1]}${match[2]}${match[3]}`) : journalDayFromMs(Date.now());
          const found = await findJournalPageByDay(targetDay);
          pagesForCap = found ? [found] : [];
        }
        const appended =
          cap.kind === "evening-note"
            ? await appendEveningNote({
                uuid: cap.requestId ?? cap.captureId.replace(/^evening:/u, ""),
                text: cap.text ?? cap.formattedLine,
                journalDate: cap.journalDate,
                graphId: cap.graphId ?? liveGraphId,
                pages: pagesForCap ?? [],
              })
            : await appendCaptureToJournalDate({
                journalDate: cap.journalDate,
                formattedLine: cap.formattedLine,
                ...(pagesForCap ? { allPages: pagesForCap } : {}),
              });
        if (!appended) {
          processedCaptureIds.delete(cap.captureId);
          continue;
        }
        const ack = await fetch(`${descriptor.baseUrl}/plugin/stage/pending-captures/ack`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-workspace-plugin": descriptor.pluginToken,
            "x-workspace-instance": descriptor.instanceId,
          },
          body: JSON.stringify({
            graphId: liveGraphId,
            captureId: cap.captureId,
            blockUuid: appended.blockUuid,
            pageName: appended.pageName,
            journalDate: appended.journalDate,
          }),
          signal: AbortSignal.timeout(8000),
        });
        if (cap.kind === "evening-note") {
          // Re-read the same UUID before retrying; never append the words as another capture.
          const receipt = ack.ok ? await ack.json() as { value?: { acknowledged?: boolean } } : null;
          if (receipt?.value?.acknowledged !== true) processedCaptureIds.delete(cap.captureId);
        }
      } catch {
        processedCaptureIds.delete(cap.captureId);
      }
    }
  };

  const drainPendingCaptures = async (
    descriptor: WorkspacePluginDescriptor,
    graphId?: string,
    preloadedPages?: readonly PageEntity[],
  ) => {
    try {
      const res = await fetch(`${descriptor.baseUrl}/plugin/stage/pending-captures`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-workspace-plugin": descriptor.pluginToken,
          "x-workspace-instance": descriptor.instanceId,
        },
        body: JSON.stringify(graphId ? { graphId } : {}),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return;
      const parsed = (await res.json()) as { value?: { captures?: PendingJournalCapturePayload[] } };
      const captures = parsed.value?.captures ?? [];
      if (captures.length > 0) {
        await flushCaptures(descriptor, captures, preloadedPages);
      }
    } catch {
      // Fail open
    }
  };

  let latestDescriptor: WorkspacePluginDescriptor | null = null;
  let latestGraphId: string | undefined;
  const ensureCaptureLoop = (descriptor: WorkspacePluginDescriptor, graphId?: string) => {
    latestDescriptor = descriptor;
    latestGraphId = graphId;
    if (captureLoopRunning || disposed) return;
    captureLoopRunning = true;
    const loop = async () => {
      while (!disposed && latestDescriptor) {
        const activeDesc = latestDescriptor;
        const activeGraphId = latestGraphId;
        const controller = new AbortController();
        captureLoopAbort = controller;
        const startedAt = Date.now();
        try {
          const res = await fetch(`${activeDesc.baseUrl}/plugin/stage/pending-captures/wait`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-workspace-plugin": activeDesc.pluginToken,
              "x-workspace-instance": activeDesc.instanceId,
            },
            body: JSON.stringify({ timeoutMs: 20_000, ...(activeGraphId ? { graphId: activeGraphId } : {}) }),
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]),
          });
          if (disposed) break;
          if (!res.ok) {
            await new Promise((r) => window.setTimeout(r, 8000));
            continue;
          }
          const parsed = (await res.json()) as { value?: { captures?: PendingJournalCapturePayload[] } };
          const captures = parsed.value?.captures ?? [];
          if (captures.length > 0) {
            await flushCaptures(activeDesc, captures);
          } else if (Date.now() - startedAt < 500) {
            await new Promise<void>((resolve) => {
              const t = window.setTimeout(resolve, 1000);
              controller.signal.addEventListener("abort", () => { window.clearTimeout(t); resolve(); }, { once: true });
            });
          }
        } catch {
          if (disposed) break;
          await new Promise((r) => window.setTimeout(r, 8000));
        } finally {
          if (captureLoopAbort === controller) captureLoopAbort = null;
        }
      }
      captureLoopRunning = false;
    };
    void loop();
  };
  const refresh = async (force = false) => {
    if (disposed) return;
    if (!force && isHostHidden()) return;
    if (publishing) {
      publishAgain = true;
      if (force) pendingForce = true;
      return;
    }
    publishing = true;
    try { await publish(force); }
    catch (error) {
      if (error instanceof SupersededCatalogRead) return; // newer edit already scheduled
      throw error;
    }
    finally {
      publishing = false;
      if (publishAgain) {
        const nextForce = pendingForce;
        publishAgain = false;
        pendingForce = false;
        schedule({ immediate: nextForce, force: nextForce });
      }
    }
  };
  function schedule(opts?: { immediate?: boolean; force?: boolean }) {
    if (disposed) return;
    if (opts?.force) pendingForce = true;
    window.clearTimeout(timer);
    const delayMs = opts?.immediate
      ? immediateDebounceMs
      : Math.max(debounceMs, Math.max(0, cooldownMs - (lastPublishAt > 0 ? Date.now() - lastPublishAt : cooldownMs)));
    timer = window.setTimeout(() => {
      const forceRun = pendingForce;
      pendingForce = false;
      for (const listener of listeners) listener();
      void refresh(forceRun).catch(report);
    }, delayMs);
  }
  const graphOff = logseq.App.onCurrentGraphChanged(() => {
    generation++;
    index.reset();
    lastPublishAt = 0;
    lastJournalScanAt = 0;
    journalDirty = true;
    dirtySincePublish = true;
    lastGraphSignature = null;
    lastCatalogSignature = null;
    lastSignalsSignature = null;
    knownJournalPageIds.clear();
    knownNonJournalPageIds.clear();
    for (const listener of listeners) listener();
    schedule({ immediate: true, force: true });
  });
  const dbOff = logseq.DB.onChanged((event) => {
    index.changed(event);
    dirtySincePublish = true;
    if (isJournalChangeEvent(event)) journalDirty = true;
    schedule();
  });
  const heartbeat = window.setInterval(() => {
    if (disposed || isHostHidden()) return;
    // A timer firing early (or while the host catches up) is not a reason
    // to repeat a healthy scan. A real heartbeat still reconciles missed IPC.
    const age = Date.now() - lastPublishAt;
    if (!dirtySincePublish && !journalDirty && lastPublishAt && age >= 0 && age < Math.min(heartbeatMs, 30_000)) return;
    void refresh(false).catch(report);
  }, heartbeatMs);

  const change = (operation: (scope: Context) => Promise<void>) => {
    const opening = context(), pending = preferencesQueue.then(async () => {
      const scope = await opening;
      scope.check();
      await operation(scope);
      index.reset();
      dirtySincePublish = true;
      schedule({ immediate: true, force: true });
    });
    // Observe the scoped lookup even if another write is still in progress.
    void opening.catch(() => {});
    preferencesQueue = pending.catch(() => {});
    return pending;
  };
  const setEnabled = (enabled: boolean) => change(async scope => {
    await writeDiscovery(scope, { ...await readDiscovery(scope), enabled });
  });
  const setExcluded = (work: CatalogWork, excluded: boolean) => change(async scope => {
    if (work.workRef.kind !== "logseq" || work.workRef.graphId !== scope.graphId) throw new WorkspaceError("GRAPH_SCOPE_CHANGED");
    const preferences = await readDiscovery(scope), keys = catalogChoiceKeys(work);
    const rest = preferences.excluded.filter(key => !keys.includes(key));
    await writeDiscovery(scope, { ...preferences, excluded: excluded ? [...rest, ...keys] : rest });
  });
  const selectCurrentPage = (remove = false, missing?: CatalogWork) => change(async scope => {
    const page = await logseq.Editor.getCurrentPage(); scope.check();
    if (!page?.uuid || typeof page.name !== "string") throw new Error("请先打开要收录的页面。");
    const selection = { uuid: page.uuid, name: String(page.originalName ?? page.name) };
    const previous = await readSelectedPages(scope.graphId, scope.check);
    const resolved = await catalogReads(previous, scope.check, item => resolveSelectedPage(item, scope.check));
    const matching = previous.filter((_, i) => resolved[i]?.sourceUuid === page.uuid);
    let chosen = matching[0];
    if (missing) {
      const ref = missing.workRef;
      if (ref.kind !== "logseq" || ref.graphId !== scope.graphId) throw new WorkspaceError("GRAPH_SCOPE_CHANGED");
      const old = previous.find(selected => selected.uuid === ref.rootUuid);
      if (!old || await resolveSelectedPage(old, scope.check)) throw new Error("原笔记已可读取，请刷新后打开。");
      if (chosen) throw new Error("当前页已在工作搜索中，请打开对应的原笔记再关联。");
      chosen = selectedPageFor(selection, old);
    }
    chosen ??= selectedPageFor(selection);
    if (!remove && !matching.length) {
      await saveSelectedPages(scope.graphId, [...previous.filter(selected => selected.uuid !== chosen.uuid), chosen], scope.check);
    }
    const preferences = await readDiscovery(scope);
    const keys = catalogChoiceKeys({ workRef: { kind: "logseq", graphId: scope.graphId, rootUuid: chosen.uuid, sourceKind: "page" }, pageSourceUuid: page.uuid });
    const rest = preferences.excluded.filter(key => !keys.includes(key));
    await writeDiscovery(scope, { ...preferences, excluded: remove ? [...rest, ...keys] : rest });
  });
  const resolve = async (work: CatalogWork) => {
    const scope = await context(), ref = work.workRef;
    if (ref.kind !== "logseq" || ref.graphId !== scope.graphId) throw new WorkspaceError("GRAPH_SCOPE_CHANGED");
    if (ref.sourceKind === "page") {
      const page = work.pageSourceUuid ? await logseq.Editor.getPage(work.pageSourceUuid) : null; scope.check();
      return page ? { kind: "page" as const, name: page.originalName ?? page.name, uuid: page.uuid } : null;
    }
    const block = await logseq.Editor.getBlock(ref.rootUuid); scope.check();
    const page = block && await logseq.Editor.getPage(block.page.id); scope.check();
    return block && page ? { kind: "block" as const, name: page.originalName ?? page.name, uuid: block.uuid } : null;
  };
  const commands = ([
    ["add", "工作台：将当前页面加入工作搜索", false],
    ["remove", "工作台：将当前页面移出工作搜索", true],
  ] as const).map(([action, label, remove]) => logseq.App.registerCommandPalette({key: `work-catalog-page-${action}`, label}, () =>
    selectCurrentPage(remove).then(() => logseq.UI.showMsg(remove ? "此页面已移出工作搜索。" : "此页面已加入工作搜索。", "success"))
      .catch(error => logseq.UI.showMsg(String(error), "warning"))));
  const refreshOff = logseq.App.registerCommandPalette({key: "work-catalog-refresh", label: "工作台：刷新工作搜索目录"}, async () => {
    try {
      index.reset();
      await read();
      for (const listener of listeners) listener();
      void refresh(true).catch(report);
      await logseq.UI.showMsg("工作搜索目录已更新。", "success");
    } catch (error) { await logseq.UI.showMsg(`工作搜索目录未更新：${String(error)}`, "warning"); }
  });
  const settingsOff = logseq.onSettingsChanged?.((next, previous) => {
    if (next.workCatalogProjectTags !== previous.workCatalogProjectTags) {
      index.reset();
      dirtySincePublish = true;
      schedule({ immediate: true, force: true });
    }
  });
  const requestRefresh = (force = false) => {
    if (disposed) return;
    if (force) index.reset();
    if (force || dirtySincePublish || lastPublishAt === 0) {
      schedule({ immediate: true, force });
    }
  };
  schedule({ immediate: true, force: true });
  return {
    read, resolve, setEnabled, setExcluded, selectCurrentPage, requestRefresh,
    subscribe(callback: () => void) { listeners.add(callback); return () => { listeners.delete(callback); }; },
    dispose() {
      disposed = true; generation++; index.reset(); window.clearTimeout(timer); window.clearInterval(heartbeat);
      captureLoopAbort?.abort(); captureLoopAbort = null; latestDescriptor = null;
      listeners.clear(); graphOff(); dbOff(); settingsOff?.();
      if (typeof refreshOff === "function") refreshOff();
      for (const off of commands) if (typeof off === "function") off();
    },
  };
}
