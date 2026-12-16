import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import type { KernelClient } from "@task-copilot/client/browser";
import { catalogDirectoryCandidate } from "../src/features/agent-workspace/catalog-directories.ts";
import { readCatalogParents } from "../src/features/agent-workspace/catalog-local.ts";
import { installCatalogPublisher } from "../src/features/agent-workspace/catalog-publisher.ts";
import { createCatalogIndex, SupersededCatalogRead } from "../src/features/agent-workspace/catalog-scan.ts";
import { collectJournalInboxSignals, readJournalSignalsInSlices } from "../src/features/agent-workspace/journal-inbox.ts";
import { collectCatalog } from "../src/features/agent-workspace/work-catalog.ts";
import { startSourceChangeObserver, type SourceChangeObserverHost } from "../src/source-change-observer.ts";
import { MaterialDirectories } from "../src/workspace/material-context.ts";
import { rememberPageWork } from "../src/workspace/page-identity.ts";
import { contentFixture, deferred } from "./fixtures/content-writeback.ts";

const scope = { graphId: "graph", graphName: "图谱", check() {} };
const page = { id: 1, uuid: "note1", name: "所在页" };
const marker = { page, uuid: "b", content: "[事务] 归档" };
async function until(condition: () => boolean) {
  for (let i = 0; !condition() && i < 200; i++) await delay(10);
  assert.ok(condition(), "timed out waiting for a real publisher/observer callback");
}

test("500 markers share two parent pulls, in order; a missing batch row falls back only once", async () => {
  const previous = globalThis.logseq;
  const batches: number[][] = [];
  const singles: Array<string | number> = [];
  globalThis.logseq = { DB: {
    datascriptQuery: async (query: string, ids: number[]) => {
      assert.match(query, /:in \$ \[\?b \.\.\.\]/u);
      batches.push(ids);
      return ids.filter(id => id !== 102).reverse().map(id => [{
        id, content: id < 200 ? "上级" + id : "祖先" + id, parent: { id: id < 200 ? id + 100 : 1 },
      }]);
    },
  } } as unknown as typeof logseq;
  try {
    const blocks = Array.from({ length: 500 }, (_, i) => ({ ...marker, uuid: "item" + i, parent: { id: 100 + i % 50 } }));
    const result = await collectCatalog({ ...scope, blocks, pages: [], formal: [], readParents: readCatalogParents,
      getBlock: async id => { singles.push(id); return { content: "补读", parent: { id: 202 } }; },
    });
    assert.deepEqual(batches.map(ids => ids.length), [50, 50]);
    assert.deepEqual(singles, [102]);
    assert.equal(result.works.length, 500);
    assert.equal(result.works[2]?.location, "图谱 / 所在页 / 祖先202 / 补读");
    assert.equal(result.works.at(-1)?.location, "图谱 / 所在页 / 祖先249 / 上级149");
  } finally { globalThis.logseq = previous; }
});

test("2,500-page scan coalesces readers and a burst patches one page; structural edits rescan and a failed read is not an empty catalog", async () => {
  const previous = globalThis.logseq, index = createCatalogIndex();
  const pages = Array.from({ length: 2500 }, (_, i) => ({
    id: i + 1, uuid: "note" + (i + 1), name: "页" + (i + 1), "journal?": i >= 1500,
  }));
  let firstMarker = true, broken = false, globalReads = 0, pageReads = 0;
  const queries: Array<number[] | undefined> = [];
  const other = { ...marker, page: pages[1]!, uuid: "other" };
  globalThis.logseq = {
    settings: {}, FileStorage: { getItem: async () => null },
    Editor: {
      getAllPages: async () => { globalReads++; return pages; },
      getPage: async (id: number) => { pageReads++; return pages[id - 1]; },
    },
    DB: { datascriptQuery: async (query: string, ids?: number[]) => {
      if (ids) assert.match(query, /:block\/page \?p/u);
      queries.push(ids);
      if (broken) return null;
      return (firstMarker ? [marker, other] : [other]).filter(b => !ids || ids.includes(b.page.id)).map(b => [b]);
    } },
  } as unknown as typeof logseq;
  try {
    const [one, two] = await Promise.all([index.scan(scope), index.scan(scope)]);
    assert.equal(one, two);
    assert.equal(one.allPages.length, 2500);
    assert.equal(one.blocks.length, 2);
    firstMarker = false;
    const edit = { blocks: [{ ...marker, content: "不再是事务" }] };
    for (let i = 0; i < 40; i++) index.changed(edit);
    const next = await index.scan(scope);
    assert.deepEqual(next.blocks.map(row => row.uuid), ["other"]);
    const unchanged = one.index.classes.get(one.allPages[1]!);
    assert.ok(unchanged);
    assert.equal(next.index.classes.get(next.allPages[1]!), unchanged);
    assert.equal(await index.scan(scope), next);
    assert.equal(pageReads, 1);
    assert.equal(globalReads, 1);
    assert.deepEqual(queries, [undefined, [1]]);
    index.changed({ ...edit, txData: [[1, ":block/page", 2]] });
    await index.scan(scope);
    assert.equal(globalReads, 2);
    index.changed(undefined);
    broken = true;
    await assert.rejects(index.scan(scope), /未能核验工作目录/u);
    broken = false;
    firstMarker = true;
    assert.equal((await index.scan(scope)).blocks.length, 2);
    assert.equal(globalReads, 4);
  } finally { globalThis.logseq = previous; }
});

test("a late stale read cannot replace a newer graph snapshot", async () => {
  const previous = globalThis.logseq, index = createCatalogIndex();
  const release = deferred<void>();
  let calls = 0;
  globalThis.logseq = {
    settings: {}, FileStorage: { getItem: async () => null },
    Editor: { getAllPages: async () => [page] },
    DB: { datascriptQuery: async () => {
      if (++calls === 1) { await release.promise; return [[marker]]; }
      return [[{ ...marker, content: "[事务] 已修正" }]];
    } },
  } as unknown as typeof logseq;
  try {
    const stale = index.scan(scope);
    index.changed({ blocks: [marker] });
    const fresh = await index.scan(scope);
    release.resolve();
    await assert.rejects(stale, SupersededCatalogRead);
    assert.equal(await index.scan(scope), fresh);
    assert.equal(fresh.blocks[0]?.content, "[事务] 已修正");
    assert.equal(calls, 2);
  } finally { release.resolve(); globalThis.logseq = previous; }
});

test("the sliced journal projection preserves the newest 200 distinct eligible signals", async () => {
  const now = new Date(2026, 11, 16, 12).getTime();
  const blocks = Array.from({ length: 1000 }, (_, i) => ({
    uuid: String(i), content: "TODO 回看 [[旧稿]]\nowner:: myself", "updated-at": now + i,
    page: { "journal?": true, journalDay: 20261216, name: i === 999 ? "归档" : "今天" },
  }));
  blocks.push({ ...blocks[0]!, "updated-at": now + 9000 });
  const input = { now, blocks, archivedPageNames: new Set(["归档"]) };
  const result = await readJournalSignalsInSlices(input, scope.check);
  assert.deepEqual(result, collectJournalInboxSignals(input));
  assert.deepEqual(result.map(row => row.blockUuid), Array.from({ length: 200 }, (_, i) => String(998 - i)));
  assert.equal(result[0]?.text, "TODO 回看 [[旧稿]]");
});

test("an unbound work avoids directory IPC but previous page identities are still verified", async () => {
  const f = await contentFixture();
  try {
    const directories = new MaterialDirectories(localStorage);
    const candidate = catalogDirectoryCandidate({ directories, hint: () => null });
    const live = { graphId: "graph", rootUuid: "new", kind: "page" as const, pageName: "项目" };
    directories.bind({ graph: "/graph", sourceUuid: "prior", directory: "/project", organization: "project" });
    assert.equal(candidate(live, "/graph"), false);
    rememberPageWork({ ...live, rootUuid: "prior" }, "/graph");
    assert.equal(candidate(live, "/graph"), true);
    assert.equal(candidate({ ...live, graphId: "other" }, "/other"), false);
  } finally { await f.cleanup(); }
});

test("old host: batch rejection falls back to bounded point reads; failed points reject rather than serve an incomplete catalog", async t => {
  const f = await contentFixture();
  let busy = 0, peak = 0, reads = 0, broken = false;
  const warnings = t.mock.method(console, "warn", () => {});
  logseq.Editor.getAllPages = async () => [page] as never;
  logseq.DB.datascriptQuery = async <T>(query: string) => {
    if (query.includes("[?b ...]")) throw new Error("unsupported inputs");
    return Array.from({ length: 60 }, (_, i) => [{
      ...marker, uuid: String(i), parent: { id: 100 + i % 12 },
    }]) as unknown as T;
  };
  logseq.Editor.getBlock = async id => {
    if (broken) throw Error("host offline");
    reads++;
    peak = Math.max(peak, ++busy);
    await delay(0);
    busy--;
    return { content: "父级" + id, parent: { id: 1 } } as never;
  };
  const catalog = installCatalogPublisher(async () => [], async () => undefined, { immediateDebounceMs: 60_000 });
  try {
    const result = await catalog.read();
    assert.equal(result.works[0]?.location, "A / 所在页 / 父级100");
    assert.equal(reads, 12);
    assert.equal(peak, 6);
    assert.equal(warnings.mock.calls.length, 1);
    broken = true;
    await assert.rejects(catalog.read(), /host offline/u);
  } finally { catalog.dispose(); await f.cleanup(); }
});

test("publisher re-sends A after a racing A→B→A edit even when the B response arrives late", async () => {
  const f = await contentFixture(), oldFetch = globalThis.fetch;
  const held = deferred<void>(), posted: string[] = [], errors: unknown[] = [];
  let title = "甲", listening = false;
  (f.browser as unknown as { apis: unknown }).apis = {
    doAction: async () => JSON.stringify({
      schemaVersion: 1, instanceId: "inst-latency-1", baseUrl: "http://127.0.0.1:49999",
      token: "t".repeat(64), pluginToken: "p".repeat(64),
    }),
  };
  logseq.settings = { disabled: false, agentWorkspaceDescriptor: "/tmp/tc-catalog-fixture/workspace-plugin.json" };
  logseq.Editor.getAllPages = async () => [page] as never;
  logseq.DB.datascriptQuery = async <T>(q: string) =>
    (q.includes(":block/journal-day") ? [] : [[{ ...marker, content: "[事务] " + title }]]) as unknown as T;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/plugin/catalog")) {
      posted.push(JSON.parse(String(init?.body)).works[0].title);
      if (posted.length === 2) await held.promise;
    }
    if (url.endsWith("/plugin/stage/pending-captures/wait")) {
      listening = true;
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(Error("aborted")), { once: true }));
    }
    return new Response(JSON.stringify({ value: { pendingCaptures: 0 } }));
  };
  const catalog = installCatalogPublisher(async () => [], async () => undefined, {
    immediateDebounceMs: 0, debounceMs: 1, cooldownMs: 0, onError: e => errors.push(e),
  });
  try {
    await until(() => listening);
    title = "乙"; f.changed();
    await until(() => posted.length === 2);
    title = "甲"; f.changed();
    held.resolve();
    await until(() => posted.length === 3);
    assert.deepEqual(posted, ["甲", "乙", "甲"]);
    assert.deepEqual(errors, []);
  } finally { held.resolve(); catalog.dispose(); globalThis.fetch = oldFetch; await f.cleanup(); }
});

test("source observer shares one confirmed tree, rechecks stale hints, and supersedes older events during IO", async () => {
  let emit!: Parameters<SourceChangeObserverHost["onChanged"]>[0];
  let contexts = 0, trees = 0;
  const recorded: string[] = [], errors: unknown[] = [];
  const children = Array.from({ length: 10 }, (_, i) => ({ uuid: "b" + i, content: "TODO 检查", page: { name: "现场" } }));
  const hold = deferred<void>();
  const stop = startSourceChangeObserver({
    onChanged(fn) { emit = fn; return () => {}; },
    async getPageBlocksTree(name) {
      trees++;
      if (name !== "现场") return [];
      await hold.promise;
      return [{ uuid: "root", children }];
    },
    async getBlockContext() { contexts++; return { pageName: "现场", content: "TODO 检查" }; },
  }, {
    scope: () => ({ graphId: "graph", generation: 1 }), isCurrent: () => true,
    quietMs: 0, onError: e => errors.push(e),
    client: async () => ({
      listObjectAnchorIndex: async () => ({ objects: [{ object: { id: "work" }, anchor: { graphId: "graph", externalId: "root" } }] }),
      recordSourceChange: async ({ sourceBlockUuid, sourceMarker }: { sourceBlockUuid: string; sourceMarker: string }) => {
        recorded.push(sourceBlockUuid + ":" + sourceMarker);
      },
    } as unknown as KernelClient),
  });
  try {
    emit({ blocks: children });
    await until(() => trees === 1);
    emit({ blocks: [{ ...children[0]!, content: "DONE 完成", page: { name: "旧名" } }] });
    hold.resolve();
    await until(() => recorded.length === 10);
    assert.deepEqual(recorded, [...children.slice(1).map(b => b.uuid + ":TODO"), "b0:DONE"]);
    assert.equal(trees, 3); // first tree, second window's stale hint, verified live tree
    assert.equal(contexts, 1);
    assert.deepEqual(errors, []);
  } finally { stop(); hold.resolve(); }
});

test("numeric-only page references share a single page lookup, without attributing a moved sibling to the wrong anchor", async () => {
  let emit!: Parameters<SourceChangeObserverHost["onChanged"]>[0];
  const recorded: string[] = [], contexts: string[] = [], trees: string[] = [], names: number[] = [];
  const blocks = Array.from({ length: 30 }, (_, i) => ({ uuid: "b" + i, page: { id: 9 }, content: "TODO 记录" }));
  const stop = startSourceChangeObserver({
    onChanged(fn) { emit = fn; return () => {}; },
    async getPageName(id) { names.push(id); return "old"; },
    async getPageBlocksTree(name) {
      trees.push(name);
      return [{ uuid: name, children: name === "old" ? blocks.slice(0, -1) : blocks.slice(-1) }];
    },
    async getBlockContext(uuid) {
      contexts.push(uuid);
      return { pageName: uuid === "b29" ? "new" : "old", content: "TODO 记录" };
    },
  }, {
    quietMs: 0, scope: () => ({ graphId: "g", generation: 1 }), isCurrent: () => true,
    client: async () => ({
      listObjectAnchorIndex: async () => ({ objects: ["old", "new"].map(id =>
        ({ object: { id }, anchor: { graphId: "g", externalId: id } })) }),
      recordSourceChange: async ({ workObjectId }: { workObjectId: string }) => recorded.push(workObjectId),
    } as unknown as KernelClient),
  });
  try {
    emit({ blocks });
    await until(() => recorded.length === blocks.length);
    assert.deepEqual(names, [9]);
    assert.deepEqual(contexts, ["b29"]);
    assert.deepEqual(trees, ["old", "new"]);
    assert.deepEqual(recorded, [...Array<string>(29).fill("old"), "new"]);
  } finally { stop(); }
});
