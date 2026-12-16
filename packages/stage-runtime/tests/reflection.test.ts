import test from "node:test";
import assert from "node:assert/strict";
import { dateKeyFromMs, growIdea, reflectToday } from "../src/index.ts";

test("reflectToday collects objective records and degrades cleanly when journal is unavailable", () => {
  const now = new Date("2026-11-26T17:42:00").getTime();
  const date = dateKeyFromMs(now);

  assert.deepEqual(reflectToday({ date }), {
    date,
    journalAvailable: false,
    traces: [],
    ideas: [],
    pendingNoteIds: [],
  });

  const snapshot = reflectToday({
    date,
    graphId: "graph-main",
    focus: [
      {
        id: "focus-1",
        title: "核对样本",
        slotId: "morning",
        date,
        weekKey: date,
        startedAt: now - 10 * 60_000,
        endedAt: now,
        durationMinutes: 10,
        stopNote: "还差两条边界数据",
      },
    ],
    voice: [
      {
        id: "voice-1",
        sourceType: "ios-shortcut",
        status: "open",
        text: "原话第一行\n原话第二行",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "voice-old",
        sourceType: "ios-shortcut",
        status: "open",
        text: "昨天的语音",
        createdAt: now - 86_400_000,
        updatedAt: now,
      },
    ],
    ledger: [
      {
        id: "sweep-1",
        inboxId: "work",
        text: "清了核对工单",
        sourceType: "manual",
        sourceLabel: "手记",
        fromPocket: "sweep",
        destination: "sweep-done",
        destinationLabel: "办完划掉",
        at: now,
      },
    ],
    journal: {
      graphId: "graph-main",
      blocks: [{ blockUuid: "journal-blk-1", text: "今天直接写的原文" }],
    },
  });

  assert.equal(snapshot.journalAvailable, true);
  assert.deepEqual(
    snapshot.traces.map((t) => t.label),
    ["日记", "专注", "清扫", "随口记"],
  );
  assert.equal(snapshot.traces[1]?.original, "核对样本\n还差两条边界数据");
  assert.equal(snapshot.traces[3]?.original, "原话第一行\n原话第二行");
  assert.equal(snapshot.traces[0]?.workRef?.kind, "logseq");
});

test("growIdea appends dated entries idempotently and rejects unknown ideaId", () => {
  const first = growIdea([], { id: "thread-1", date: "2026-11-25", text: "第一句想法" });
  const next = growIdea(first, { ideaId: "thread-1", id: "entry-2", date: "2026-11-26", text: "今天再补一句" });
  assert.deepEqual(next[0]?.entries, [
    { id: "thread-1", date: "2026-11-25", text: "第一句想法" },
    { id: "entry-2", date: "2026-11-26", text: "今天再补一句" },
  ]);
  assert.equal(
    growIdea(next, { ideaId: "thread-1", id: "entry-2", date: "2026-11-26", text: "今天再补一句" }),
    next,
  );
  assert.throws(
    () => growIdea(next, { ideaId: "missing", id: "entry-3", date: "2026-11-26", text: "不存在" }),
    /找不到这个想法/,
  );
});

test("a mismatched journal never appears as a trace of the live graph", () => {
  const snapshot = reflectToday({
    date: "2026-12-16", graphId: "current",
    journal: { graphId: "stale", blocks: [{ blockUuid: "x", text: "另一图谱的文字" }] },
  });
  assert.equal(snapshot.journalAvailable, false);
  assert.deepEqual(snapshot.traces, []);
});
