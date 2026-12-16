import type { CatalogSnapshot } from "@task-copilot/contracts";
import {
  buildWorkbenchRestartDeck, recencyDays, type StageEngine, type StageInboxRawItem, type StageSnapshot,
} from "@task-copilot/stage-runtime";

// Recency is a rolling 24-hour interval per record, not a midnight bucket.
function nextRecencyChange(engine: StageEngine, catalog: readonly CatalogSnapshot[], inbox: readonly StageInboxRawItem[], now: number) {
  let next = Infinity;
  const consider = (timestamp: number | undefined) => {
    if (timestamp && timestamp > 0) {
      next = Math.min(next, timestamp + (recencyDays(timestamp, now) + 1) * 86_400_000);
    }
  };
  const registry = engine.getRegistry();
  for (const area of registry.areas) {
    consider(area.createdAt);
    consider(area.reactivatedAt);
  }
  for (const advancement of registry.advancements) consider(advancement.updatedAt);
  for (const graph of catalog) for (const work of graph.works) consider(work.updatedAt);
  for (const item of inbox) consider(item.updatedAt || item.createdAt);
  return next;
}

type LiveFields = Required<Pick<StageSnapshot, "time" | "reflection" | "flowLedger" | "inboxDiagnostics">>;
type Inputs = LiveFields & {
  catalog: CatalogSnapshot[];
  inbox: StageInboxRawItem[];
  now: number;
  appUrl: string | undefined;
  trackOverrides: NonNullable<Parameters<StageEngine["buildSnapshot"]>[6]>["trackOverrides"];
  sweepWindowTime: string;
};

interface Projection {
  catalog: CatalogSnapshot[];
  version: number;
  signature: string;
  until: number;
  base: StageSnapshot;
  staticJson?: Buffer;
}

// Keep only the most recent classified view. The catalog reader supplies a
// stable object identity *after* checking the current file revision. Version
// gates registry/proposals; the small inbox signature guards external changes
// and pending captures, which do not necessarily have an engine version.
export class StageProjection {
  private cached: Projection | undefined;

  viewportChanged(before: number, after: number): void {
    // Only the selected inbox card affects classification/highlights. It is
    // independently keyed below. Radar/presence views are never cached.
    if (this.cached?.version === before) this.cached.version = after;
  }

  compose(engine: StageEngine, input: Inputs): StageSnapshot {
    const { catalog, inbox, now, appUrl, trackOverrides, sweepWindowTime, ...live } = input;
    const cached = this.cached;
    const viewport = engine.getViewport();
    const version = engine.getVersion();
    const signature = JSON.stringify([inbox, trackOverrides, sweepWindowTime, viewport.selectedInboxId, appUrl]);
    if (cached && cached.catalog === catalog && cached.version === version && cached.signature === signature &&
        now >= cached.base.generatedAt && now < cached.until) {
      // Time, expiry, acknowledgements and the restart offer stay live on every
      // request. In particular, never reattach a stale "free calendar" answer.
      const snapshot = { ...cached.base, ...live, generatedAt: now, version, viewport };
      delete snapshot.restartDeck;
      const restartDeck = buildWorkbenchRestartDeck({ snapshot, now });
      if (restartDeck) snapshot.restartDeck = restartDeck;
      return snapshot;
    }
    const base = engine.buildSnapshot(catalog, inbox, now, appUrl, live.inboxDiagnostics, live.time, {
      ...(trackOverrides ? { trackOverrides } : {}),
      sweepWindowTime, flowLedger: live.flowLedger, reflection: live.reflection,
    });
    this.cached = base.highlights.length || base.edgeRadar || base.presence.length ? undefined : {
      catalog, version, signature, base, until: nextRecencyChange(engine, catalog, inbox, now),
    };
    return base;
  }

  // Encode large unchanged areas/works once, keeping all values JSON-escaped.
  // This is the same StageSnapshot as compose(); the cached object never leaves
  // the hub and we make no changes to the wire contract.
  encode(snapshot: StageSnapshot): Buffer {
    const cached = this.cached;
    if (!cached || cached.base.areas !== snapshot.areas) return Buffer.from(JSON.stringify(snapshot));
    const {
      version, generatedAt, viewport, time, inboxDiagnostics, flowLedger, reflection, restartDeck, ...stable
    } = snapshot;
    cached.staticJson ??= Buffer.from(JSON.stringify(stable).slice(0, -1) + ",");
    const current = JSON.stringify({ version, generatedAt, viewport, time, inboxDiagnostics, flowLedger, reflection, restartDeck });
    return Buffer.concat([cached.staticJson, Buffer.from(current.slice(1))]);
  }
}
