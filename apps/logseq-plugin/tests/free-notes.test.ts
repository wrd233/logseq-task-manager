import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import {
  FloatingNotesBuffer,
  FreeNotesStore,
  matchesFreeNotesShortcut,
  type FreeNotesPort,
} from "../src/features/stage/free-notes.ts";

const scope = {
  kind: "block",
  uuid: "work-1",
  routeName: "work-1",
  graphId: "graph-1",
  title: "当前工作",
} as const;

function makeFixture() {
  const parents: Array<{ uuid: string; content: string }> = [];
  const children: Array<{ uuid: string; content: string }> = [];
  const writes: string[] = [];
  const activeEditors = new Set<string>();
  const port: FreeNotesPort = {
    roots: async () => structuredClone(parents),
    children: async () => structuredClone(children),
    createParent: async () => {
      const parent = { uuid: "free-parent", content: "自由随记" };
      parents.push(parent);
      return parent;
    },
    append: async (_parent, content) => {
      const block = { uuid: `note-${children.length}`, content };
      children.push(block);
      writes.push(`append:${content}`);
      return block;
    },
    update: async (uuid, content) => {
      const found = children.find((block) => block.uuid === uuid);
      if (found) found.content = content;
      writes.push(`update:${content}`);
    },
    isEditing: async (uuid) => activeEditors.has(uuid),
    checkGraph: async () => undefined,
  };
  return { parents, children, writes, activeEditors, store: new FreeNotesStore(port) };
}

test("matchesFreeNotesShortcut matches default ctrl+. and custom mod+./alt+. accurately", () => {
  const mkEvent = (overrides: Partial<KeyboardEvent>) =>
    ({
      key: ".",
      code: "Period",
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      ...overrides,
    }) as KeyboardEvent;

  assert.equal(matchesFreeNotesShortcut(mkEvent({ ctrlKey: true }), undefined), true);
  assert.equal(matchesFreeNotesShortcut(mkEvent({ metaKey: true }), undefined), false);
  assert.equal(matchesFreeNotesShortcut(mkEvent({ ctrlKey: true, key: "。" }), "ctrl+."), true);
  assert.equal(matchesFreeNotesShortcut(mkEvent({ metaKey: true }), "mod+."), true);
  assert.equal(matchesFreeNotesShortcut(mkEvent({ ctrlKey: true }), "mod+."), true);
  assert.equal(matchesFreeNotesShortcut(mkEvent({ altKey: true }), "alt+."), true);
  assert.equal(matchesFreeNotesShortcut(mkEvent({}), "ctrl+."), false);
});

test("concurrent blind captures create exactly one native parent and preserve submission order", async () => {
  const { parents, children, store } = makeFixture();
  await Promise.all([store.append(scope, "第一句想法"), store.append(scope, "第二句想法")]);
  assert.deepEqual(parents.map((b) => b.content), ["自由随记"]);
  assert.deepEqual(children.map((b) => b.content), ["第一句想法", "第二句想法"]);

  // Adding agent-ready:: true property must still match the same native parent block
  parents[0]!.content += "\nagent-ready:: true";
  await store.append(scope, "第三句想法");
  assert.equal(parents.length, 1);
  assert.equal(children.at(-1)?.content, "第三句想法");
});

test("FloatingNotesBuffer debounces edits and flushes cleanly without keystroke-by-keystroke writes", async () => {
  const { store, writes, children } = makeFixture();
  await store.append(scope, "原句");
  writes.length = 0;

  const rows = await store.read(scope, "free-parent");
  const outcomes: boolean[] = [];
  const buffer = new FloatingNotesBuffer(
    () => store.sync(scope, "free-parent", rows),
    (forked) => outcomes.push(forked),
    (err) => assert.fail(String(err)),
    20,
  );

  rows[0]!.value = "改";
  buffer.changed();
  rows[0]!.value = "改完";
  buffer.changed();
  assert.deepEqual(writes, []);

  await delay(45);
  assert.deepEqual(writes, ["update:改完"]);
  assert.equal(children[0]?.uuid, "note-0");

  rows[0]!.value = "贴回页内";
  buffer.changed();
  await buffer.flush();
  await delay(28);
  assert.deepEqual(writes, ["update:改完", "update:贴回页内"]);
  assert.deepEqual(outcomes, [false, false]);
});

test("anti-concurrent-overwrite appends a new child block when native block changed or is actively edited", async () => {
  const { store, children, activeEditors, writes } = makeFixture();
  await store.append(scope, "原句");
  const rows = await store.read(scope, "free-parent");

  // External native edit happened after pad opened
  children[0]!.content = "页内改过的原句";
  rows[0]!.value = "悬浮窗里的修改";
  const [first, second] = await Promise.all([
    store.sync(scope, "free-parent", rows),
    store.sync(scope, "free-parent", rows),
  ]);
  assert.equal(first, true);
  assert.equal(second, false);
  assert.deepEqual(children.map((b) => b.content), ["页内改过的原句", "悬浮窗里的修改"]);

  // Subsequent floating edits update only the appended block
  rows[0]!.value = "悬浮窗续写";
  await store.sync(scope, "free-parent", rows);
  assert.deepEqual(children.map((b) => b.content), ["页内改过的原句", "悬浮窗续写"]);

  // Actively being edited in Logseq -> append rather than clobber
  activeEditors.add("note-1");
  rows[0]!.value = "编辑中未保存时的悬浮稿";
  assert.equal(await store.sync(scope, "free-parent", rows), true);
  assert.equal(children[1]?.content, "悬浮窗续写");
  assert.equal(writes.at(-1), "append:编辑中未保存时的悬浮稿");
});
