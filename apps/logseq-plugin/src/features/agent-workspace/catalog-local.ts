import type { PageEntity } from "@logseq/libs/dist/LSPlugin";
import { catalogReads, catalogSlices } from "../../catalog-scheduler.ts";
import { workKey, type CatalogWork } from "@task-copilot/contracts";
import { existingWorkPageMark, extractObjectNavigationLabel } from "../../canonical-writing.ts";
import { graphIdentity } from "../../graph-adapter.ts";
import { readScopedPrivateItem, writeScopedPrivateItem } from "../../scoped-private-storage.ts";
import { readSelectedPages, resolveSelectedPage, type SelectedPage } from "./catalog-pages.ts";
import type { CatalogBlock, CatalogPage, CatalogPageMeta, CatalogParent, NoteCatalogWork } from "./work-catalog.ts";
import { pageWorkIds } from "../../workspace/page-identity.ts";

const preferenceKey = "work-catalog-discovery";
interface DiscoveryPreferences {
  enabled: boolean;
  excluded: string[];
}
export interface CatalogContext {
  graphId: string;
  graphName: string;
  check(): void;
}

export async function catalogContext(checkActive: () => void): Promise<CatalogContext> {
  const graph = await logseq.App.getCurrentGraph();
  checkActive();
  if (!graph) throw new Error("请先打开一个 Logseq 笔记库。");
  const graphId = graphIdentity(graph);
  return { graphId, graphName: graph.name || graphId, check: checkActive };
}

export async function readDiscovery({ graphId, check }: CatalogContext): Promise<DiscoveryPreferences> {
  const value = await readScopedPrivateItem(logseq.FileStorage, preferenceKey, graphId, check);
  return typeof value === "string" ? JSON.parse(value) as DiscoveryPreferences : { enabled: false, excluded: [] };
}

export function writeDiscovery({ graphId, check }: CatalogContext, value: DiscoveryPreferences): Promise<void> {
  return writeScopedPrivateItem(logseq.FileStorage, preferenceKey, graphId, JSON.stringify(value), check);
}

export const CATALOG_BLOCKS_QUERY = String.raw`[:find (pull ?b [:block/uuid :block/content :block/properties :block/updated-at
                 {:block/parent [:db/id :block/uuid]}
                 {:block/page [:db/id :block/name :block/original-name]}])
 :where [?b :block/content ?content]
 (or [(clojure.string/includes? ?content "[事务]")]
     [(clojure.string/includes? ?content "[事项]")]
     [(clojure.string/includes? ?content "[任务]")]
     [(clojure.string/includes? ?content "[Project]")]
     [(clojure.string/includes? ?content "[MiniProject]")])]`;

const PAGE_BLOCKS_QUERY = CATALOG_BLOCKS_QUERY.replace(
  ":where [?b :block/content", ":in $ [?p ...] :where [?b :block/page ?p] [?b :block/content",
);
const PARENTS_QUERY = `[:find (pull ?b [:db/id :block/content {:block/parent [:db/id :block/uuid]}])
 :in $ [?b ...] :where [?b :block/content]]`;

export async function readCatalogParents(ids: readonly number[]): Promise<Map<number, CatalogParent>> {
  type Row = CatalogParent & { id?: number; "db/id"?: number };
  const rows = await logseq.DB.datascriptQuery<Array<[Row]> | null>(PARENTS_QUERY, ids);
  const found = new Map<number, CatalogParent>();
  if (!Array.isArray(rows)) throw new Error("未能批量核验上级块。");
  for (const [row] of rows) {
    const id = row?.id ?? row?.["db/id"];
    if (typeof id === "number" && typeof row.content === "string") found.set(id, row);
  }
  return found;
}

export async function readCatalogBlocks(check: () => void, pageIds?: readonly number[]): Promise<CatalogBlock[]> {
  type Row = CatalogBlock & { page?: CatalogBlock["page"] & { "original-name"?: string } };
  const rows = pageIds
    ? await logseq.DB.datascriptQuery<Array<[Row]> | null>(PAGE_BLOCKS_QUERY, pageIds)
    : await logseq.DB.datascriptQuery<Array<[Row]> | null>(CATALOG_BLOCKS_QUERY);
  check();
  if (!Array.isArray(rows)) throw new Error("未能核验工作目录。");
  const result: CatalogBlock[] = [];
  await catalogSlices(rows, check, entry => {
    const row = Array.isArray(entry) ? entry[0] : undefined;
    if (!row || !row.uuid || typeof row.content !== "string") throw new Error("工作目录包含无法核验的块。");
    const name = row.page?.["original-name"];
    result.push(name ? { ...row, page: { ...row.page, originalName: name } } : row);
  });
  return result;
}

const ARCHIVED_STATES = new Set(["archived", "done", "completed", "cancelled", "canceled"]);
const AREA_TAGS = new Set(["领域", "area"]);

function projectTags(): Set<string> {
  const custom = String(logseq.settings?.workCatalogProjectTags ?? "").split(/[,，、\n]/u).map(normalizeTag).filter(Boolean);
  return new Set(["项目", "project", ...custom]);
}

function normalizeTag(value: string): string {
  return value.trim().replace(/^#/u, "").replace(/^\[\[|\]\]$/gu, "").trim().toLocaleLowerCase();
}

export function parsePropertyLinks(raw: unknown): string[] {
  const out: string[] = [];
  const push = (text: string) => {
    const clean = text.trim().replace(/^#/u, "").replace(/^\[\[|\]\]$/gu, "").trim();
    if (!clean || clean.includes("::") || /^(?:na|none|null|-)$/iu.test(clean)) return;
    if (!out.includes(clean)) out.push(clean);
  };
  if (Array.isArray(raw)) {
    for (const item of raw) if (typeof item === "string") push(item);
  } else if (typeof raw === "string") {
    const wikiMatches = [...raw.matchAll(/\[\[([^\]]+)\]\]/gu)].map((m) => m[1] ?? "");
    if (wikiMatches.length > 0) {
      for (const m of wikiMatches) push(m);
    } else {
      for (const part of raw.split(/[,，、]/u)) push(part);
    }
  }
  return out;
}

function readPageProp(page: PageEntity, ...keys: string[]): unknown {
  const props = page.properties as Record<string, unknown> | undefined;
  const textProps = (page as PageEntity & { propertiesTextValues?: Record<string, unknown> }).propertiesTextValues;
  for (const key of keys) {
    if (props && props[key] !== undefined && props[key] !== null) return props[key];
    if (textProps && textProps[key] !== undefined && textProps[key] !== null) return textProps[key];
  }
  return undefined;
}

function readLifecycleState(page: PageEntity): string | undefined {
  const raw = readPageProp(page, "state", "status");
  const links = parsePropertyLinks(raw);
  const first = links[0]?.toLocaleLowerCase();
  return first || undefined;
}

function isParaSystemPage(title: string): boolean {
  const trimmed = title.trim();
  return /^para(?:\/|$)/iu.test(trimmed) || /^para面板$/iu.test(trimmed);
}

export function classifyCatalogPage(
  page: PageEntity,
  allowedProjectTags: Set<string>,
): { kind: "area" | "project" | "archived" | "other"; reason?: string; parentAreas: string[]; lifecycleState?: string } {
  const title = (page.originalName ?? page.name ?? "").trim();
  const paraValues = parsePropertyLinks(readPageProp(page, "para", "PARA")).map(normalizeTag);
  const tagValues = parsePropertyLinks(readPageProp(page, "tags")).map(normalizeTag);
  const parentAreas = parsePropertyLinks(readPageProp(page, "areas", "area", "Areas", "Area"));
  const lifecycleState = readLifecycleState(page);

  if (isParaSystemPage(title)) {
    return { kind: "other", parentAreas: [], ...(lifecycleState ? { lifecycleState } : {}) };
  }

  const isArchived =
    paraValues.some((v) => v === "para/archive" || v === "archive") ||
    Boolean(lifecycleState && ARCHIVED_STATES.has(lifecycleState));
  if (isArchived) {
    return { kind: "archived", parentAreas, ...(lifecycleState ? { lifecycleState } : {}) };
  }

  const isWorkflowDoc = /^(?:工作流|模板|template|workflow)[/／]/iu.test(title);
  const isArea =
    !isWorkflowDoc &&
    (paraValues.some((v) => v === "para/area" || v === "area") ||
      tagValues.some((v) => AREA_TAGS.has(v)) ||
      /^area\//iu.test(title));
  if (isArea) {
    return {
      kind: "area",
      reason: lifecycleState === "active" ? "活跃领域 (PARA/Area)" : "领域 (PARA/Area)",
      parentAreas: [],
      ...(lifecycleState ? { lifecycleState } : {}),
    };
  }

  const matchedProjectTag = [...paraValues, ...tagValues].find((v) => {
    if (allowedProjectTags.has(v)) return true;
    const leaf = v.split("/").at(-1)?.trim() ?? "";
    return Boolean(leaf && allowedProjectTags.has(leaf));
  });
  const mark = existingWorkPageMark(title);
  if (matchedProjectTag || (mark && title.toLocaleLowerCase() !== mark.toLocaleLowerCase())) {
    return {
      kind: "project",
      reason: matchedProjectTag ? `使用了项目标签 #${matchedProjectTag}` : `页面名包含 ${mark} 标记`,
      parentAreas,
      ...(lifecycleState ? { lifecycleState } : {}),
    };
  }

  return { kind: "other", parentAreas, ...(lifecycleState ? { lifecycleState } : {}) };
}

type PageClassification = ReturnType<typeof classifyCatalogPage>;

function addPageMeta(map: Map<string, CatalogPageMeta>, page: PageEntity, info: PageClassification) {
  if (!page.name) return;
  const title = (page.originalName ?? page.name).trim();
  if (!title) return;
  const meta: CatalogPageMeta = {
    ...(info.kind === "archived" ? { archived: true } : {}),
    ...(info.parentAreas.length > 0 ? { parentAreas: info.parentAreas } : {}),
    ...(info.lifecycleState ? { lifecycleState: info.lifecycleState } : {}),
  };
  if (meta.archived || meta.parentAreas || meta.lifecycleState) {
    map.set(title.toLocaleLowerCase(), meta);
    map.set(page.name.trim().toLocaleLowerCase(), meta);
  }
}

export function buildPageMetaMap(allPages: readonly PageEntity[]): Map<string, CatalogPageMeta> {
  const allowed = projectTags(), map = new Map<string, CatalogPageMeta>();
  for (const page of allPages) addPageMeta(map, page, classifyCatalogPage(page, allowed));
  return map;
}

/** A refreshed page is a fresh object; unchanged page rows share their parsed
 * PARA classification across a scoped edit. Full scans never inherit it. */
export async function indexCatalogPages(
  allPages: readonly PageEntity[], check: () => void, previous?: ReadonlyMap<PageEntity, PageClassification>,
) {
  const allowed = projectTags();
  const byUuid = new Map<string, PageEntity>(), offsets = new Map<number, number>();
  const pageMeta = new Map<string, CatalogPageMeta>(), classes = new Map<PageEntity, PageClassification>();
  await catalogSlices(allPages, check, (page, i) => {
    if (page.uuid) byUuid.set(page.uuid, page);
    if (typeof page.id === "number") offsets.set(page.id, i);
    const info = previous?.get(page) ?? classifyCatalogPage(page, allowed);
    classes.set(page, info);
    addPageMeta(pageMeta, page, info);
  });
  return { byUuid, offsets, pageMeta, classes };
}

export async function readCatalogPages(scope: CatalogContext, enabled: boolean, allPages?: PageEntity[], index?: Awaited<ReturnType<typeof indexCatalogPages>>): Promise<CatalogPage[]> {
  const { graphId, check } = scope;
  const pages = new Map<string, CatalogPage>();
  const allowed = projectTags();
  const existing = allPages ?? (enabled ? await logseq.Editor.getAllPages() : undefined);
  if (enabled) check();
  const byUuid = index?.byUuid ?? new Map((existing ?? []).filter((p) => p.uuid).map((p) => [p.uuid, p]));
  const classify = (p: PageEntity) => index?.classes.get(p) ?? classifyCatalogPage(p, allowed);

  const selectedPages = await readSelectedPages(graphId, check);
  const resolved = await catalogReads(selectedPages, check, async selected => {
    // Explicit native block witnesses must be checked, even if the old UUID
    // or title is present in the page index after a reindex.
    const live = !selected.anchorUuid && byUuid.get(selected.sourceUuid ?? selected.uuid);
    return live ? { uuid: selected.uuid, title: live.originalName ?? live.name, sourceUuid: live.uuid }
      : resolveSelectedPage(selected, check);
  });
  selectedPages.forEach((selected, i) => {
    const page = resolved[i];
    const rawPage = page?.sourceUuid ? byUuid.get(page.sourceUuid) : undefined;
    const classified = rawPage ? classify(rawPage) : null;
    pages.set(page?.sourceUuid ?? selected.uuid, {
      ...(page ?? { uuid: selected.uuid, title: selected.title }),
      reason: "你手动加入的笔记",
      ...(classified?.kind === "area" ? { objectType: "Area" } : classified?.kind === "project" ? { objectType: "Project" } : {}),
      ...(classified?.parentAreas.length ? { parentAreas: classified.parentAreas } : {}),
      ...(classified?.lifecycleState ? { lifecycleState: classified.lifecycleState } : {}),
    });
  });
  if (!enabled) return [...pages.values()];

  await catalogSlices(existing ?? [], check, page => {
    if (!page.uuid || !page.name || page["journal?"] || page.type === "journal" ||
        page.type === "whiteboard" || page.type === "property" || pages.has(page.uuid)) return;
    const title = page.originalName ?? page.name;
    const classified = classify(page);
    if (classified.kind !== "area" && classified.kind !== "project") return;
    pages.set(page.uuid, {
      uuid: pageWorkIds({graphId,rootUuid:page.uuid,kind:"page",pageName:title},localStorage)[0]!,
      title,
      sourceUuid: page.uuid,
      updatedAt: page.updatedAt,
      objectType: classified.kind === "area" ? "Area" : "Project",
      ...(classified.reason ? { reason: classified.reason } : {}),
      ...(classified.parentAreas.length > 0 ? { parentAreas: classified.parentAreas } : {}),
      ...(classified.lifecycleState ? { lifecycleState: classified.lifecycleState } : {}),
    });
  });
  return [...pages.values()];
}

export function catalogChoiceKeys(work: Pick<CatalogWork, "workRef" | "pageSourceUuid">): string[] {
  const ref = work.workRef;
  if (ref.kind !== "logseq") return [];
  return work.pageSourceUuid && work.pageSourceUuid !== ref.rootUuid
    ? [workKey(ref), workKey({ ...ref, rootUuid: work.pageSourceUuid })]
    : [workKey(ref)];
}

export function isIncluded(work: Pick<CatalogWork, "workRef" | "pageSourceUuid">, preferences: DiscoveryPreferences): boolean {
  return !catalogChoiceKeys(work).some(key => preferences.excluded.includes(key));
}

export function explainBlockWork(work: NoteCatalogWork, block?: CatalogBlock): NoteCatalogWork {
  const label = block && extractObjectNavigationLabel(block.content);
  if (!label) return work;
  return { ...work, reason: `已有 ${work.objectType} 标记` };
}

export function selectedPageFor(page: {uuid: string; name: string; originalName?: string}, previous?: SelectedPage): SelectedPage {
  return {
    uuid: previous?.uuid ?? page.uuid,
    title: page.originalName ?? page.name,
    ...(previous && previous.uuid !== page.uuid ? { sourceUuid: page.uuid } : {}),
  };
}
