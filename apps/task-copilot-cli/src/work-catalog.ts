import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parseCatalogSnapshot, type CatalogSnapshot } from "@task-copilot/contracts";
import { fileRevision } from "./stage-source-reads.ts";
import { atomicJson } from "./workspace-files.ts";

const catalogPath = (state: string) => join(state, "work-catalog.json");

/** One derived JSON snapshot per Graph in the existing private companion directory. */
export async function readCatalog(state: string): Promise<CatalogSnapshot[]> {
  try {
    const value = JSON.parse(await readFile(catalogPath(state), "utf8")) as { graphs: unknown[] };
    return value.graphs.map(parseCatalogSnapshot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** One trusted (not caller-owned) generation per hub. Never used to merge writes. */
export class StageCatalogReader {
  private current: { revision: string | null; graphs: CatalogSnapshot[] } | undefined;
  private pending: { revision: string; value: Promise<CatalogSnapshot[]> } | undefined;

  constructor(private readonly state: string) {}

  async read(): Promise<CatalogSnapshot[]> {
    const revision = await fileRevision(catalogPath(this.state));
    if (this.current?.revision === revision) return this.current.graphs;
    if (revision === null) {
      this.current = { revision, graphs: [] };
      this.pending = undefined;
      return this.current.graphs;
    }
    if (this.pending?.revision === revision) return this.pending.value;
    const value = this.load(revision);
    this.pending = { revision, value };
    try {
      return await value;
    } finally {
      if (this.pending?.value === value) this.pending = undefined;
    }
  }

  private async load(revision: string): Promise<CatalogSnapshot[]> {
    // A publish racing readFile must not stamp old data with a new revision.
    // Retry the uncommon replacement, but bound work under a continuous writer.
    for (let attempt = 0; attempt < 3; attempt++) {
      const graphs = await readCatalog(this.state);
      const after = await fileRevision(catalogPath(this.state));
      if (after === revision) {
        if (this.pending?.revision === revision) this.current = { revision, graphs };
        return graphs;
      }
      if (after === null) return [];
      revision = after;
    }
    throw new Error("目录正在更新，请稍后刷新。");
  }
}

export async function publishCatalog(state: string, input: unknown): Promise<boolean> {
  const snapshot = parseCatalogSnapshot(input);
  const graphs = await readCatalog(state);
  const previous = graphs.find(graph => graph.graphId === snapshot.graphId);
  if (isDeepStrictEqual(previous, snapshot)) return false;
  await atomicJson(catalogPath(state), {
    schemaVersion: 1, graphs: [...graphs.filter(graph => graph.graphId !== snapshot.graphId), snapshot],
  });
  return true;
}
