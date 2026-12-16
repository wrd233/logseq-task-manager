import test from "node:test";
import assert from "node:assert/strict";
import type { PageEntity } from "@logseq/libs/dist/LSPlugin";
import { Window } from "happy-dom";
import { FreeNotesStore } from "../src/features/stage/free-notes.ts";
import {
  appendEveningNote,
  collectJournalFootprints,
  writeEveningJournalBlock,
} from "../src/features/stage/evening-journal.ts";

test("collectJournalFootprints uses native journal day and retains verbatim user text", () => {
  const now = new Date("2026-11-26T17:42:00").getTime();
  const page = { "journal?": true, "journal-day": 20261126 };
  const result = collectJournalFootprints(
    [
      { uuid: "today", content: "自己的两段\nid:: today\n\n第二段", "updated-at": now, page },
      { uuid: "older", content: "旧日记", page: { "journal?": true, "journal-day": 20261125 } },
      { uuid: "outside", content: "普通笔记", page: { ...page, "journal?": false } },
    ],
    now,
  );
  assert.deepEqual(result, {
    date: "2026-11-26",
    blocks: [{ blockUuid: "today", text: "自己的两段\n\n第二段", at: now }],
  });
});

test("writeEveningJournalBlock writes verbatim user text and is idempotent on retry", async () => {
  const input = {
    uuid: "once",
    text: "  第一段\n\n  第二段  ",
    fileGraph: true,
    page: { id: 1, name: "journal", "journal?": true } as PageEntity,
  };
  const written: Array<{ name: string; text: string; uuid: string }> = [];
  const port = {
    read: async (uuid: string) => (written.some((row) => row.uuid === uuid) ? { uuid, page: { id: 1 } } : null),
    append: async (
      name: string,
      text: string,
      options: { customUUID: string; properties: Record<string, string>; focus: boolean },
    ) => {
      assert.equal(options.focus, false);
      assert.deepEqual(options.properties, { id: "once" });
      written.push({ name, text, uuid: options.customUUID });
      return { uuid: options.customUUID };
    },
  };
  assert.equal(await writeEveningJournalBlock(input, port), "once");
  assert.equal(await writeEveningJournalBlock(input, port), "once");
  assert.deepEqual(written, [{ name: "journal", text: input.text, uuid: "once" }]);
});

test("appendEveningNote resolves native journal title after creation on file graphs and rejects graph switch", async () => {
  const previous = globalThis.logseq;
  let created = false;
  let stored = false;
  const input = {
    uuid: "note-1",
    text: "第一段\n\n第二段",
    journalDate: "2026-11-26",
    graphId: "lab:/graph",
    pages: [] as PageEntity[],
  };
  globalThis.logseq = {
    App: { getCurrentGraph: async () => ({ name: "lab", url: "/graph", path: "/graph" }) },
    Editor: {
      createJournalPage: async () => {
        throw new Error("Not existed method #createJournalPage");
      },
      createPage: async (date: string, properties: object, options: object) => {
        assert.equal(date, input.journalDate);
        assert.deepEqual(properties, {});
        assert.deepEqual(options, { redirect: false, createFirstBlock: false, journal: true });
        created = true;
        return null;
      },
      getAllPages: async () =>
        created
          ? [{ id: 1, name: "nov 26th, 2026", originalName: "Nov 26th, 2026", "journal?": true, journalDay: 20261126 }]
          : [],
      getBlock: async () => stored ? { uuid: input.uuid, content: input.text, page: { id: 1 } } : null,
      appendBlockInPage: async (name: string, text: string) => {
        assert.equal(name, "Nov 26th, 2026");
        assert.equal(text, input.text);
        stored = true;
        return { uuid: input.uuid };
      },
    },
  } as unknown as typeof logseq;

  try {
    assert.deepEqual(await appendEveningNote(input), {
      blockUuid: input.uuid,
      pageName: "Nov 26th, 2026",
      journalDate: input.journalDate,
    });
    await assert.rejects(
      () => appendEveningNote({ ...input, graphId: "other:/graph" }),
      /图谱已切换/,
    );
  } finally {
    globalThis.logseq = previous;
  }
});

test("a matching UUID alone is not evidence of the same note, nor proof the write survived", async () => {
  const input = { uuid: "old-id", text: "  本人写下的一句\n\n第二句  ", fileGraph: true, page: { id: 7, name: "日记" } as PageEntity };
  let saved: { uuid: string; content: string; page: {id: number} } | null = null;
  let writes = 0;
  const host = {
    read: async () => saved,
    append: async () => { writes++; return { uuid: "old-id" }; },
  };
  await assert.rejects(() => writeEveningJournalBlock(input, host), /核对|读回|没有写入/);
  saved = { uuid: "old-id", content: "另一句话", page: { id: 7 } };
  await assert.rejects(() => writeEveningJournalBlock(input, host), /原文|内容/);
  saved = { ...saved, content: input.text + "\nid:: old-id" };
  assert.equal(await writeEveningJournalBlock(input, host), "old-id");
  saved = { ...saved, page: { id: 8 } };
  await assert.rejects(() => writeEveningJournalBlock(input, host), /其他日记/);
  assert.equal(writes, 1);
});

test("evening note rejects an invalid calendar day, blank text, absent page or a graph changing mid-read", async () => {
  const previous = globalThis.logseq;
  let graph = "A";
  let creations = 0;
  let appends = 0;
  const input = { uuid: "id", graphId: "A:/g", text: "想留的一句", journalDate: "2026-11-30", pages: [] as PageEntity[] };
  globalThis.logseq = {
    App: { getCurrentGraph: async () => ({ name: graph, url: "/g", path: "/g" }) },
    Editor: {
      createPage: async () => { creations++; return null; },
      getAllPages: async () => [],
      getBlock: async () => { graph = "B"; return null; },
      appendBlockInPage: async () => { appends++; return { uuid: "id" }; },
    },
  } as unknown as typeof logseq;
  try {
    await assert.rejects(() => appendEveningNote({ ...input, journalDate: "2026-02-29" }), /日期/);
    await assert.rejects(() => appendEveningNote({ ...input, text: "\n  " }), /空/);
    assert.equal(creations, 0);
    await assert.rejects(() => appendEveningNote(input), /日记/);
    assert.equal(creations, 1);
    const page = { id: 3, name: "11月30日", "journal?": true, "journal-day": 20261130 } as unknown as PageEntity;
    await assert.rejects(() => appendEveningNote({ ...input, pages: [page] }), /图谱/);
    assert.equal(creations, 1);
    assert.equal(appends, 0);
  } finally { globalThis.logseq = previous; }
});

test("project notes use native local-day child blocks, not journal items or adjacent loose text; recheck the graph", async () => {
  const previous = globalThis.logseq;
  const { readProjectFreeNotes } = await import("../src/features/stage/evening-journal.ts");
  const start = new Date("2026-11-30T00:00:00").getTime();
  const end = new Date("2026-12-01T00:00:00").getTime();
  let graph = "A";
  let change = false;
  const input = { graphId: "A:/g", date: "2026-11-30" };
  const item = {
    uuid: "ptr", content: "先在备机演练\nid:: ptr", "updated-at": start,
    page: { "original-name": "切换方案" }, parent: { content: "自由随记\nagent-ready:: true" },
  };
  globalThis.logseq = {
    App: { getCurrentGraph: async () => ({ name: graph, url: "/g" }) },
    DB: {
      datascriptQuery: async (query: string) => {
        if (change) graph = "B";
        assert.ok(query.includes(String(start)) && query.includes(String(end)) && query.includes(":block/parent"));
        return [
          [item], [item],
          [{ ...item, uuid: "next", "updated-at": end }],
          [{ ...item, uuid: "prev", "updated-at": start - 1 }],
          [{ ...item, uuid: "other", parent: { content: "自由随记的草稿" } }],
          [{ ...item, uuid: "journal", page: { "journal?": true } }],
          [{ ...item, uuid: "end", content: "  保留缩进", "updated-at": end - 1 }],
        ];
      },
    },
  } as unknown as typeof logseq;
  try {
    assert.deepEqual(await readProjectFreeNotes(input), [
      { blockUuid: "end", text: "  保留缩进", title: "切换方案", at: end - 1 },
      { blockUuid: "ptr", text: "先在备机演练", title: "切换方案", at: start },
    ]);
    change = true;
    await assert.rejects(() => readProjectFreeNotes(input), /图谱/);
  } finally { globalThis.logseq = previous; }
});

test("timestamp-less file graphs: bookmark only confirmed writes, reread current text and reject moved or stale notes", async (t) => {
  const { readProjectFreeNotes } = await import("../src/features/stage/evening-journal.ts");
  const previous = globalThis.logseq;
  const win = new Window({ url: "http://localhost/" });
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { value: win, configurable: true });
  let now = new Date("2026-11-30T23:59:50").getTime();
  t.mock.method(Date, "now", () => now);
  const id = (n: number) => "12345678-1111-4123-8abc-" + String(n).padStart(12, "0");
  const scope = { graphId: "A:/g", kind: "page", uuid: id(1), routeName: "切换方案", title: "切换方案" } as const;
  const parent = { uuid: id(2), content: "自由随记", parent: { uuid: id(1) } };
  const page = { uuid: id(1), "original-name": "切换方案", "journal?": false };
  let graph = "A";
  let moved = false;
  let changed = false;
  let oldDate = false;
  const input = { graphId: scope.graphId, date: "2026-11-30" };
  const live = [{ uuid: id(3), content: "当时写下一句" }];
  const calls: string[] = [];
  globalThis.logseq = {
    App: { getCurrentGraph: async () => ({ name: graph, url: "/g" }) },
    DB: { datascriptQuery: async (query: string) => {
      if (!query.includes("#uuid")) return [];  // file graph: no native :block/updated-at
      calls.push(query);
      if (changed) graph = "B";
      return [
        [{ uuid: id(3), content: "原处已改过\nid:: " + id(3), page,
          parent: moved ? { ...parent, parent: { uuid: id(7) } } : parent,
          ...(oldDate ? { "updated-at": now - 86400_000 } : {}) }],
        [{ uuid: id(4), content: "无日期的旧随记", parent, page }],
      ];
    } },
  } as unknown as typeof logseq;
  const store = new FreeNotesStore({
    roots: async () => [parent], createParent: async () => parent,
    children: async () => live, checkGraph: async () => undefined,
    isEditing: async () => false,
    append: async () => live[0]!,
    update: async (_, text) => { live[0]!.content = text; },
  });
  try {
    assert.deepEqual(await readProjectFreeNotes(input), []);
    await store.append(scope, live[0]!.content);
    const stamp = now;
    now += 20_000;
    assert.deepEqual(await readProjectFreeNotes({ ...input, date: "2026-12-01" }), []);
    const first = await readProjectFreeNotes(input);
    assert.equal(first[0]?.blockUuid, id(3));
    assert.equal(first[0]?.at, stamp);
    assert.equal(first.length, 1);
    assert.equal(first[0]!.text, "原处已改过");
    assert.ok(calls.some(query => query.includes('#uuid "' + id(3) + '"')));
    assert.equal(win.localStorage.length, 1);
    const saved = win.localStorage.getItem(win.localStorage.key(0)!)!;
    assert.ok(saved.includes(id(3)));
    assert.doesNotMatch(saved, /当时写下|切换方案|原处已改过/u);
    moved = true;
    assert.deepEqual(await readProjectFreeNotes(input), []);
    moved = false;
    const rows = await store.read(scope, parent.uuid);
    rows[0]!.value = "翌日续写";
    await store.sync(scope, parent.uuid, rows);
    oldDate = true;
    const tomorrow = { ...input, date: "2026-12-01" };
    assert.deepEqual(await readProjectFreeNotes(tomorrow), []);
    oldDate = false;
    assert.equal((await readProjectFreeNotes(tomorrow))[0]?.at, now);
    changed = true;
    await assert.rejects(() => readProjectFreeNotes(tomorrow), /图谱/);
    graph = "A";
    changed = false;
    now += 4 * 86400_000;
    assert.deepEqual(await readProjectFreeNotes(tomorrow), []);
  } finally {
    globalThis.logseq = previous;
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else Reflect.deleteProperty(globalThis, "window");
    await win.close();
  }
});
