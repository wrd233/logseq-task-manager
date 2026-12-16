import type { PageEntity } from "@logseq/libs/dist/LSPlugin";
import { catalogReads } from "../../catalog-scheduler.ts";
import { indexCatalogPages, readCatalogBlocks, readCatalogPages, readDiscovery, type CatalogContext } from "./catalog-local.ts";
import type { CatalogBlock } from "./work-catalog.ts";

const FULL_RECHECK_MS = 300_000;
const PAGE_PATCH_LIMIT = 24;
const READ_CACHE_MS = 30_000;

export class SupersededCatalogRead extends Error {
  constructor() { super("笔记刚刚有变化，正在重新读取。"); }
}

interface ScanSource {
  allPages: PageEntity[];
  blocks: CatalogBlock[];
  fullAt: number;
}

async function fullScan(check: () => void): Promise<ScanSource> {
  const [allPages, blocks] = await Promise.all([logseq.Editor.getAllPages(), readCatalogBlocks(check)]);
  check();
  if (!Array.isArray(allPages)) throw new Error("未能核验图谱页面列表。");
  return { allPages, blocks, fullAt: Date.now() };
}

async function derive(scope: CatalogContext, source: ScanSource, previous?: { index: Awaited<ReturnType<typeof indexCatalogPages>> }) {
  const index = await indexCatalogPages(source.allPages, scope.check, previous?.index.classes);
  const [preferences, pages] = await Promise.all([
    readDiscovery(scope), readCatalogPages(scope, true, source.allPages, index),
  ]);
  scope.check();
  return { ...source, index, pages, preferences, graphId: scope.graphId, at: Date.now() };
}
type PageScan = Awaited<ReturnType<typeof derive>>;

async function patchPages(base: PageScan, ids: Set<number>, check: () => void): Promise<ScanSource | null> {
  const pageIds = [...ids];
  const live = await catalogReads(pageIds, check, id => logseq.Editor.getPage(id));
  const allPages = base.allPages.slice();
  for (let i = 0; i < pageIds.length; i++) {
    const id = pageIds[i]!, page = live[i], offset = base.index.offsets.get(id);
    if (offset === undefined || !page?.uuid || page.id !== id || base.allPages[offset]?.uuid !== page.uuid) return null;
    allPages[offset] = { ...page };
  }
  const updates = await readCatalogBlocks(check, pageIds);
  const byUuid = new Map<string, CatalogBlock>();
  for (const row of updates) {
    if (!row.page?.id || !ids.has(row.page.id) || byUuid.has(row.uuid)) return null;
    byUuid.set(row.uuid, row);
  }
  // Reconcile the whole touched page, not just changed strings. This handles
  // removal of the last marker and preserves unaffected ordering/signatures.
  const blocks: CatalogBlock[] = [];
  for (const old of base.blocks) {
    if (!old.page?.id) return null;
    if (ids.has(old.page.id)) {
      const replacement = byUuid.get(old.uuid);
      if (replacement) blocks.push(replacement);
      byUuid.delete(old.uuid);
    } else {
      if (byUuid.has(old.uuid)) return null; // a cross-page move without the old page
      blocks.push(old);
    }
  }
  for (const added of byUuid.values()) blocks.push(added);
  return { allPages, blocks, fullAt: base.fullAt };
}

interface Change {
  blocks?: Array<{ page?: { id?: number }; content?: string; uuid?: string }>;
  txData?: ReadonlyArray<readonly unknown[]>;
  txMeta?: { outlinerOp?: string };
}

/** One scan for search and publisher, scoped to an observed graph revision.
 * A possibly incomplete event invalidates the entire index. The full-scan
 * clock is not advanced by deltas, so missed host events never live forever. */
export function createCatalogIndex() {
  let revision = 0;
  let cached: PageScan | undefined;
  let pending: { graphId: string; value: Promise<PageScan> } | undefined;
  const dirty = new Set<number>();
  function reset() {
    revision++;
    cached = undefined;
    pending = undefined;
    dirty.clear();
  }
  function changed(event: Change | undefined) {
    revision++;
    pending = undefined;
    if (!cached || !event?.blocks?.length || event.blocks.length > 128 ||
        /move|rename|delete|reindex|import|restore|undo|redo/iu.test(event.txMeta?.outlinerOp ?? "") ||
        event.txData?.some(datom => !Array.isArray(datom) || typeof datom[1] !== "string" ||
          /(?:^|\/)(?:name|original-name|journal-day|journal\?|namespace|page|uuid)$/u.test(datom[1]))) {
      reset();
      return;
    }
    for (const block of event.blocks) {
      const id = block?.page?.id;
      if (!id || !Number.isSafeInteger(id) || !cached.index.offsets.has(id) ||
          typeof block.content !== "string" || !block.uuid) return reset();
      dirty.add(id);
      if (dirty.size > PAGE_PATCH_LIMIT) return reset();
    }
  }
  function observe(check: () => void) {
    const current = revision;
    return () => {
      check();
      if (revision !== current) throw new SupersededCatalogRead();
    };
  }
  async function scan(scope: CatalogContext) {
    scope.check();
    const check = observe(scope.check);
    const now = Date.now();
    const base = cached?.graphId === scope.graphId && now >= cached.fullAt && now - cached.fullAt < FULL_RECHECK_MS
      ? cached : undefined;
    if (base && !dirty.size && now - base.at < READ_CACHE_MS) return base;
    if (pending?.graphId === scope.graphId) return pending.value;
    const load = async () => {
      let delta: ScanSource | null = null;
      if (base && dirty.size && typeof logseq.Editor.getPage === "function") {
        try {
          delta = await patchPages(base, new Set(dirty), check);
        } catch (error) {
          check();
          // Legacy SDKs can reject collection inputs. Never interpret a
          // partial query as an empty page; retry the authoritative scan.
          console.warn("目录增量查询不可用，改为核验完整目录。", error);
        }
      }
      const source = delta ?? await fullScan(check);
      const next = await derive({ ...scope, check }, source, delta ? base : undefined);
      check();
      cached = next;
      dirty.clear();
      return next;
    };
    const value = load();
    pending = { graphId: scope.graphId, value };
    try { return await value; }
    finally { if (pending?.value === value) pending = undefined; }
  }
  return { scan, observe, changed, reset };
}
