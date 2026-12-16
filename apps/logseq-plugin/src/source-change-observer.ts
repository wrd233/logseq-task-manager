import { canonicalizeGraphContent, stableHash } from "@task-copilot/contracts";
import type { KernelClient } from "@task-copilot/client/browser";
import { catalogReads, yieldCatalog } from "./catalog-scheduler.ts";
import type { GraphScope } from "./block-identity.ts";

interface ChangedBlock { uuid?: unknown; content?: unknown; page?: unknown }
interface ChangedSource { content: string; observedAt: number; scope: GraphScope; pageHint?: string; pageId?: number }
export interface BlockContext { pageName: string | null; content: string }
export interface SourceChangeObserverHost {
  onChanged(callback: (event: { blocks?: readonly ChangedBlock[] }) => void): () => void;
  getPageName?(pageId: number): Promise<string | null>;
  getBlockContext?(uuid: string): Promise<BlockContext | null>;
  getPageBlocksTree?(pageName: string): Promise<Array<{ uuid: string; content?: string; children?: unknown[] }> | null>;
}

export interface SourceChangeObserverOptions {
  client(): Promise<KernelClient>;
  scope(): GraphScope;
  isCurrent(scope: GraphScope): boolean;
  quietMs?: number;
  anchorCacheTtlMs?: number;
  isSelfWritten?: (uuid: string) => boolean;
  onError?: (error: unknown) => void;
}

const DEFAULT_ANCHOR_CACHE_TTL_MS = 15_000;

/**
 * Mechanical Graph-change observation only: coalesce substantive block changes,
 * wait for a quiet period, then report a source-change observation for any
 * changed block that is a Formal WorkObject Primary Anchor. Natural work
 * continues whether or not the Kernel is reachable.
 */
export function startSourceChangeObserver(host: SourceChangeObserverHost, options: SourceChangeObserverOptions): () => void {
  const quietMs = options.quietMs ?? 1_200;
  const anchorCacheTtlMs = options.anchorCacheTtlMs ?? DEFAULT_ANCHOR_CACHE_TTL_MS;
  const pending = new Map<string, ChangedSource>();
  let pendingScope: GraphScope | undefined;
  let cachedAnchors: { graphId: string; generation: number; fetchedAt: number; anchors: Map<string, string> } | null = null;
  let stopped = false;
  let flushing = false;
  const valid = (scope: GraphScope) => !stopped && options.isCurrent(scope);
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = async (): Promise<void> => {
    if (stopped || flushing || !pending.size) return;
    flushing = true;
    const changed = new Map(pending);
    pending.clear();
    const scope = changed.values().next().value!.scope;
    try {
      if (!valid(scope)) return;
      const client = await options.client();
      if (!valid(scope)) return;
      const graphId = scope.graphId;
      let anchors: Map<string, string>;
      if (
        cachedAnchors
        && cachedAnchors.graphId === graphId
        && cachedAnchors.generation === scope.generation
        && Date.now() - cachedAnchors.fetchedAt < anchorCacheTtlMs
      ) {
        anchors = cachedAnchors.anchors;
      } else {
        const index = await client.listObjectAnchorIndex();
        if (!valid(scope)) return;
        anchors = new Map<string, string>();
        for (const entry of index.objects) {
          const anchor = entry.anchor && typeof entry.anchor === "object" && !Array.isArray(entry.anchor) ? entry.anchor as { externalId?: unknown; graphId?: unknown } : null;
          if (anchor?.graphId === graphId && typeof anchor.externalId === "string" && anchor.externalId.trim()) anchors.set(anchor.externalId, entry.object.id);
        }
        cachedAnchors = { graphId, generation: scope.generation, fetchedAt: Date.now(), anchors };
      }
      if (anchors.size === 0) return;
      type Parents = Map<string, string | null>;
      const ancestryCache = new Map<string, Promise<Parents>>();
      function check() { if (!valid(scope)) throw new Error("GRAPH_SCOPE_CHANGED"); }
      async function buildTree(pageName: string): Promise<Parents> {
        const built: Parents = new Map();
        const roots = await host.getPageBlocksTree!(pageName);
        check();
        type Node = { uuid: string; children?: unknown[] };
        const stack = (roots ?? []).map(node => ({ node, parent: null as string | null }));
        let started = performance.now();
        while (stack.length) {
          const { node, parent } = stack.pop()!;
          if (!node?.uuid || built.has(node.uuid)) continue;
          built.set(node.uuid, parent);
          if (Array.isArray(node.children)) {
            for (const child of node.children) stack.push({ node: child as Node, parent: node.uuid });
          }
          if ((built.size & 63) === 0 && performance.now() - started >= 4) {
            await yieldCatalog(check);
            started = performance.now();
          }
        }
        return built;
      }
      function tree(pageName: string) {
        const existing = ancestryCache.get(pageName);
        if (existing) return existing;
        const reading = buildTree(pageName);
        ancestryCache.set(pageName, reading);
        return reading;
      }
      // File-graph transactions often carry only page.id. Trust this hint
      // only for a UUID found in its live tree, never across flushes.
      const pageNames = new Map<number, Promise<string | null>>();
      const ancestorOwner = async (uuid: string, item: ChangedSource) => {
        if (anchors.has(uuid)) return { workObjectId: anchors.get(uuid)!, contextBlockUuid: uuid };
        if (!host.getPageBlocksTree || !valid(scope)) return null;
        // The changed block's page is only a read hint. Require the UUID in
        // the host tree before trusting it, otherwise re-resolve the live block.
        let pageHint = item.pageHint;
        if (!pageHint && item.pageId && host.getPageName) {
          let name = pageNames.get(item.pageId);
          if (!name) {
            name = host.getPageName(item.pageId).catch(error => {
              check();
              options.onError?.(error);
              return null;
            });
            pageNames.set(item.pageId, name);
          }
          pageHint = (await name) ?? undefined;
          check();
        }
        let parents: Parents | undefined;
        if (pageHint) {
          try { parents = await tree(pageHint); }
          catch (error) {
            check();
            options.onError?.(error);
          }
        }
        check();
        if (!parents?.has(uuid)) {
          const context = await host.getBlockContext?.(uuid);
          check();
          if (!context?.pageName) return null;
          parents = await tree(context.pageName);
          check();
        }
        let current: string | null = uuid;
        while (current) {
          current = parents.get(current) ?? null;
          if (current && anchors.has(current)) return { workObjectId: anchors.get(current)!, contextBlockUuid: uuid };
        }
        return null;
      };
      // Parallelize read-only lookups only; observations remain strictly in
      // event order, and a replacement arriving during IO wins.
      const events = [...changed];
      for (let start = 0; start < events.length; start += 6) {
        const wave = events.slice(start, start + 6);
        const owners = await catalogReads(wave, check, async ([uuid, item]) => {
          if (item.scope.graphId !== scope.graphId || item.scope.generation !== scope.generation ||
              pending.has(uuid) || options.isSelfWritten?.(uuid)) return null;
          try { return await ancestorOwner(uuid, item); }
          catch (error) {
            check();
            options.onError?.(error);
            return null;
          }
        });
        for (const [i, [uuid, item]] of wave.entries()) {
          const owner = owners[i];
          if (!valid(scope)) return;
          if (!owner || pending.has(uuid) || options.isSelfWritten?.(uuid)) continue;
          const canonical = canonicalizeGraphContent(item.content);
          const match = /^(TODO|DONE|DOING|NOW|LATER|CANCELED|CANCELLED)\s+/u.exec(canonical);
          if (owner.contextBlockUuid !== uuid) {
            try {
              await client.associateContext({
                workObjectId: owner.workObjectId,
                sourceRef: { graphId, blockUuid: uuid },
                sourceVersionHash: stableHash(canonical),
                origin: "SYSTEM_STRUCTURAL",
              });
            } catch { /* correction may block automatic association; still report the source change for reconciliation */ }
          }
          if (!valid(scope)) return;
          if (pending.has(uuid) || options.isSelfWritten?.(uuid)) continue;
          await client.recordSourceChange({
            workObjectId: owner.workObjectId,
            graphId,
            sourceBlockUuid: uuid,
            sourceContentHash: stableHash(canonical),
            ...(match?.[1] ? { sourceMarker: match[1] as "TODO" | "DONE" | "DOING" | "NOW" | "LATER" | "CANCELED" | "CANCELLED" } : {}),
            observedAt: new Date(item.observedAt).toISOString(),
          });
        }
      }
    } catch (error) {
      if (valid(scope)) options.onError?.(error);
    } finally {
      flushing = false;
      if (!stopped && pending.size) {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => { void flush(); }, quietMs);
      }
    }
  };

  const off = host.onChanged((event) => {
    const scope = options.scope();
    if (!valid(scope) || !scope.graphId) return;
    if (pendingScope && (!valid(pendingScope) || pendingScope.graphId !== scope.graphId ||
        pendingScope.generation !== scope.generation)) pending.clear();
    pendingScope = scope;
    let substantive = false;
    for (const block of event.blocks ?? []) {
      if (typeof block.uuid !== "string" || typeof block.content !== "string" || options.isSelfWritten?.(block.uuid)) continue;
      const raw = block.page as { name?: unknown; id?: unknown } | undefined;
      const pageHint = typeof raw?.name === "string" ? raw.name.trim() : "";
      const pageId = typeof raw?.id === "number" && Number.isSafeInteger(raw.id) && raw.id > 0 ? raw.id : undefined;
      pending.set(block.uuid, {
        content: block.content, observedAt: Date.now(), scope,
        ...(pageHint ? { pageHint } : {}), ...(pageId ? { pageId } : {}),
      });
      substantive = true;
    }
    if (!substantive) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { void flush(); }, quietMs);
  });

  return () => {
    stopped = true;
    off();
    if (timer) clearTimeout(timer);
    pending.clear();
  };
}
