import assert from "node:assert/strict";
import test from "node:test";
import type { ActiveFocusSession } from "@task-copilot/stage-runtime";
import { FocusAnchorController, parseControlledStopBlock } from "../src/features/stage/focus-anchor.ts";

const session: ActiveFocusSession = {
  id: "one", title: "切换方案", slotId: "morning", roleLabel: "主线", date: "2026-12-16",
  status: "running", startedAt: 1, resumedAt: 1, accumulatedSeconds: 0,
  workRef: { kind: "logseq", graphId: "A:/g", sourceKind: "page", rootUuid: "project" },
};

function installGraph() {
  const prev = globalThis.logseq;
  const controller = new FocusAnchorController(null);
  const page = { uuid: "project", id: 1, name: "切换方案" };
  const rows = [
    { uuid: "private", content: "上次停点 · 这是自己写的句子" },
    { uuid: "source", content: "回滚要同时核对两处超时。" },
  ];
  const state = { graph: "A", creates: 0, updates: 0, failRead: false, dropWrites: false };
  globalThis.logseq = {
    App: {
      getCurrentGraph: async () => ({ name: state.graph, url: "/g", path: "/g" }),
      checkCurrentIsDbGraph: async () => true,
    },
    Editor: {
      getCurrentPage: async () => page,
      getPage: async () => page,
      getBlock: async (uuid: string) => {
        const row = rows.find((b) => b.uuid === uuid);
        return row ? { ...row, page } : null;
      },
      getPageBlocksTree: async (name: string) => {
        assert.equal(name, page.name);
        if (state.failRead) throw new Error("读取超时");
        return structuredClone(rows.map((b) => ({ ...b, page })));
      },
      prependBlockInPage: async (name: string, content: string) => {
        assert.equal(name, page.name);
        const row = { uuid: "saved-" + ++state.creates, content };
        if (!state.dropWrites) rows.unshift(row);
        return row;
      },
      updateBlock: async (uuid: string, content: string) => {
        const row = rows.find((b) => b.uuid === uuid)!;
        assert.ok(row);
        state.updates++;
        if (!state.dropWrites) row.content = content;
      },
    },
  } as unknown as typeof logseq;
  return { controller, rows, state, dispose: () => { controller.dispose(); globalThis.logseq = prev; } };
}

test("burst saves keep one controlled stop, latest line wins without touching lookalikes or the source", async () => {
  const { controller, rows, state, dispose } = installGraph();
  try {
    const texts = ["对照回滚", "复核工单", "先问值班人"];
    const replies = await Promise.all(texts.map((s) => controller.saveControlledStopBlock(session, s, { uuid: "source" })));
    assert.equal(replies.at(-1), true);
    assert.equal(state.creates, 1);
    const stops = rows.map(parseControlledStopBlock).filter(Boolean);
    assert.deepEqual(stops, [{ uuid: "saved-1", text: "先问值班人", anchor: "source" }]);
    assert.equal(await controller.saveControlledStopBlock(session, "改完只差核对", null), true);
    assert.equal(state.creates, 1);
    assert.deepEqual(rows.map(parseControlledStopBlock).filter(Boolean),
      [{ uuid: "saved-1", text: "改完只差核对", anchor: "source" }]);
    assert.equal(rows.find((r) => r.uuid === "private")?.content, "上次停点 · 这是自己写的句子");
    assert.equal(rows.find((r) => r.uuid === "source")?.content, "回滚要同时核对两处超时。");
  } finally { dispose(); }
});

test("blank, missing source, stale graph and failed reads cannot create an unrelated stop", async () => {
  const { controller, state, dispose } = installGraph();
  const attempt = (uuid = "source") => controller.saveControlledStopBlock(session, "换一条", { uuid }).catch(() => false);
  try {
    assert.equal(await controller.saveControlledStopBlock(session, "   ", null), false);
    assert.equal(await attempt("deleted"), false);
    state.graph = "B";
    assert.equal(await attempt(), false);
    state.graph = "A";
    state.failRead = true;
    assert.equal(await attempt(), false);
    assert.equal(state.creates, 0);
    assert.equal(state.updates, 0);
  } finally { dispose(); }
});

test("a host returning a block id or resolving an update without persisting the line is not success", async () => {
  const { controller, state, dispose } = installGraph();
  const attempt = (line: string) => controller.saveControlledStopBlock(session, line, { uuid: "source" }).catch(() => false);
  try {
    state.dropWrites = true;
    assert.equal(await attempt("只返回标识"), false);
    state.dropWrites = false;
    assert.equal(await attempt("实际写入"), true);
    state.dropWrites = true;
    assert.equal(await attempt("没有改动"), false);
  } finally { dispose(); }
});
