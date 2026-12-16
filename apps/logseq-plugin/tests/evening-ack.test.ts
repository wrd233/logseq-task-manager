import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { installCatalogPublisher } from "../src/features/agent-workspace/catalog-publisher.ts";
import { contentFixture } from "./fixtures/content-writeback.ts";

test("a failed Companion acknowledgement retries the same verified native evening block without appending twice", async () => {
  const f = await contentFixture();
  const previousFetch = globalThis.fetch;
  const descriptor = {
    schemaVersion: 1, instanceId: "evening-test", baseUrl: "http://127.0.0.1:49999",
    token: "t".repeat(64), pluginToken: "p".repeat(64),
  };
  (f.browser as unknown as { apis: unknown }).apis = {
    doAction: async ([op]: string[]) => {
      if (op !== "readFile") throw new Error(op);
      return JSON.stringify(descriptor);
    },
  };
  const page = { id: 77, name: "旧历标题", "journal?": true, journalDay: 20261130 };
  const capture = {
    kind: "evening-note", requestId: "one", captureId: "evening:one", graphId: "Graph:/isolated",
    text: "  十二点前\n\n只记这两行。  ", formattedLine: "不可写入", journalDate: "2026-11-30",
  };
  let appends = 0;
  let polls = 0;
  const acks: unknown[] = [];
  let reads = 0;
  logseq.settings = { disabled: false, agentWorkspaceDescriptor: "/fixture/workspace-plugin.json" };
  logseq.App.getCurrentGraph = async () => ({ name: "Graph", url: "/isolated", path: "/isolated" });
  logseq.Editor.getAllPages = async () => [page] as never;
  logseq.DB.datascriptQuery = async <T>(query: string) =>
    (query.includes(":block/journal-day 20261130") ? [[page]] : []) as T;
  logseq.Editor.getBlock = (async (uuid: string) => {
    if (uuid !== "one" || !appends) return null;
    reads++;
    return { uuid, content: capture.text + "\nid:: one", page };
  }) as typeof logseq.Editor.getBlock;
  logseq.Editor.appendBlockInPage = (async (name: string, text: string) => {
    assert.equal(name, page.name);
    assert.equal(text, capture.text);
    appends++;
    return { uuid: "one", page };
  }) as unknown as typeof logseq.Editor.appendBlockInPage;
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/pending-captures/wait")) {
      if (++polls > 3) return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("stopped")), { once: true });
      });
      return Response.json({ value: { captures: [capture] } });
    }
    if (String(url).endsWith("/pending-captures/ack")) {
      acks.push(JSON.parse(String(init?.body)));
      return acks.length === 1 ? new Response("", { status: 503 }) : Response.json({ value: { acknowledged: acks.length === 3 } });
    }
    return Response.json({ value: { pendingCaptures: 0 } });
  };
  const publisher = installCatalogPublisher(async () => [], async () => undefined, { immediateDebounceMs: 5 });
  try {
    for (let n = 0; n < 100 && polls < 4; n++) await delay(10);
    assert.equal(polls, 4);
    assert.equal(appends, 1);
    const expected = { graphId: capture.graphId, captureId: capture.captureId, blockUuid: "one", pageName: page.name, journalDate: capture.journalDate };
    assert.deepEqual(acks, [expected, expected, expected]);
    assert.ok(reads >= 3, "verify the written block and recheck on replay");
  } finally {
    publisher.dispose();
    globalThis.fetch = previousFetch;
    await f.cleanup();
  }
});
