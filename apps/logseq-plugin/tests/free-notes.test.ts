import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { Window } from "happy-dom";
import {
  clearTodayJournalCache,
  FloatingNotesBuffer,
  FreeNotesController,
  FreeNotesStore,
  matchesFreeNotesShortcut,
  type FreeNotesPort,
} from "../src/features/stage/free-notes.ts";
import { FocusAnchorController } from "../src/features/stage/focus-anchor.ts";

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
  return { parents, children, writes, activeEditors, port, store: new FreeNotesStore(port) };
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

test("FreeNotesController on Journals home incurs zero IPC when no 自由随记 DOM block exists and mounts cleanly without :has()", async () => {
  const host = new Window({ url: "http://localhost/#/" });
  const doc = host.document as unknown as Document;
  doc.body.innerHTML = `
    <main id="main-content-container">
      <div class="ls-block" blockid="ord-1">
        <div class="block-main-container"><div class="block-content">普通日记段落</div></div>
      </div>
    </main>
  `;

  let getAllPagesCalls = 0;
  let getPageBlocksTreeCalls = 0;
  let getCurrentPageCalls = 0;
  let getBlockCalls = 0;
  const prevLogseq = globalThis.logseq;
  globalThis.logseq = {
    settings: {},
    App: {
      getCurrentGraph: async () => ({ name: "G", url: "file:///g", path: "/g" }),
      registerCommandPalette: () => () => undefined,
      onRouteChanged: () => () => undefined,
      onCurrentGraphChanged: () => () => undefined,
    },
    Editor: {
      getAllPages: async () => { getAllPagesCalls++; return []; },
      getPageBlocksTree: async () => { getPageBlocksTreeCalls++; return []; },
      getCurrentPage: async () => { getCurrentPageCalls++; return null; },
      getBlock: async (uuid: string) => {
        getBlockCalls++;
        if (uuid === "free-dom-1") return { uuid, content: "自由随记", properties: {} };
        return null;
      },
      checkEditing: async () => false,
    },
    DB: {
      datascriptQuery: async () => [],
    },
  } as unknown as typeof logseq;

  clearTodayJournalCache();
  const focusAnchor = new FocusAnchorController(doc);
  const controller = new FreeNotesController(focusAnchor, () => undefined);
  try {
    controller.start();
    const main = doc.querySelector("#main-content-container")!;
    for (let i = 0; i < 6; i++) {
      const div = doc.createElement("div");
      div.className = "ls-block";
      div.setAttribute("blockid", `ord-extra-${i}`);
      div.innerHTML = '<div class="block-main-container"><div class="block-content">日常编辑记录</div></div>';
      main.appendChild(div);
    }
    await delay(340);
    assert.equal(getAllPagesCalls, 0, "must never call getAllPages on Journals home DOM churn");
    assert.equal(getPageBlocksTreeCalls, 0, "must never call getPageBlocksTree when no 自由随记 block exists");
    assert.equal(getCurrentPageCalls, 0, "must not call getCurrentPage during passive refreshTools");
    assert.equal(getBlockCalls, 0, "must not call getBlock when no 自由随记 block exists");

    // Verify style sheet has zero :has() rules
    const css = doc.getElementById("tc-free-notes-style")?.textContent ?? "";
    assert.equal(css.includes(":has("), false, "free-notes CSS must replace :has() with .tc-free-parent");

    // Now mount a real 自由随记 DOM block -> mounts tools once with 1 getBlock check & .tc-free-parent class
    const freeEl = doc.createElement("div");
    freeEl.className = "ls-block";
    freeEl.setAttribute("blockid", "free-dom-1");
    freeEl.innerHTML = '<div class="block-main-container"><div class="block-content"><span>自由随记</span></div></div>';
    main.appendChild(freeEl);
    await delay(340);

    assert.equal(getBlockCalls, 1);
    assert.equal(getAllPagesCalls, 0);
    assert.equal(getPageBlocksTreeCalls, 0);
    assert.equal(freeEl.classList.contains("tc-free-parent"), true);
    assert.ok(freeEl.querySelector(".tc-free-tools"));

    // Subsequent unrelated DOM churn does not re-fetch getBlock
    const another = doc.createElement("div");
    another.className = "ls-block";
    another.setAttribute("blockid", "ord-after");
    another.innerHTML = '<div class="block-main-container"><div class="block-content">后续段落</div></div>';
    main.appendChild(another);
    await delay(340);
    assert.equal(getBlockCalls, 1, "already-mounted tools must skip redundant getBlock IPC");
  } finally {
    await controller.dispose();
    focusAnchor.dispose();
    globalThis.logseq = prevLogseq;
    await host.close();
  }
});

test("floating notes edit only the prose; native properties and drawers round-trip byte for byte", async () => {
  const { store, children } = makeFixture();
  const id = "id:: b2377e44-464f-454d-b454-7f70c0d188f6";
  const drawer = ":PROPERTIES:\n:ID: 元标识\n:END:";
  await store.append(scope, "第一行\n" + id + "\n  由谁复核:: [[许工]]  \n第二行");
  await store.append(scope, drawer + "\n今晚先交接\nagent-ready:: true");
  await store.append(scope, "末班车\r\n" + id);
  const rows = await store.read(scope, "free-parent");
  assert.deepEqual(rows.map(r => r.value), ["第一行\n第二行", "今晚先交接", "末班车"]);
  assert.deepEqual(rows.map(r => r.saved), rows.map(r => r.value));
  rows[0]!.value = "交接：第一行\n第二行\n第三行";
  rows[1]!.value = "明早再交接";
  rows[2]!.value = "首班车";
  await store.sync(scope, "free-parent", rows);
  assert.deepEqual(children.map(r => r.content), [
    "交接：第一行\n" + id + "\n  由谁复核:: [[许工]]  \n第二行\n第三行",
    drawer + "\n明早再交接\nagent-ready:: true",
    "首班车\r\n" + id,
  ]);
  assert.deepEqual((await store.read(scope, "free-parent")).map(r => r.value), rows.map(r => r.value));
});

test("a changed native property forks only plain prose; pasted properties cannot replace the original identity", async () => {
  const { store, children } = makeFixture();
  await store.append(scope, "交接\nid:: native\nowner:: 甲");
  const rows = await store.read(scope, "free-parent");
  children[0]!.content = "交接\nid:: native\nowner:: 乙";
  rows[0]!.value = "明早" + rows[0]!.value;
  assert.equal(await store.sync(scope, "free-parent", rows), true);
  assert.deepEqual(children.map(r => r.content), ["交接\nid:: native\nowner:: 乙", "明早交接"]);
  rows[0]!.value = "明早交接\nid:: other";
  await assert.rejects(store.sync(scope, "free-parent", rows), /属性/);
  assert.equal(children[1]!.content, "明早交接");
  assert.equal(rows[0]!.saved, "明早交接");
});

test("a failed native readback is not an acknowledgement and cannot rebase over somebody else's text", async () => {
  const { store, children, port } = makeFixture();
  await store.append(scope, "旧的\nid:: native");
  const rows = await store.read(scope, "free-parent");
  rows[0]!.value = "我的";
  port.update = async () => { children[0]!.content = "别人的\nid:: native"; };
  await assert.rejects(store.sync(scope, "free-parent", rows), /核对|确认/);
  assert.equal(rows[0]!.saved, "旧的");
  assert.equal(await store.sync(scope, "free-parent", rows), true);
  assert.deepEqual(children.map(r => r.content), ["别人的\nid:: native", "我的"]);
});

test("opening and re-opening a floating pad put focus on the blank line and never expose the native id", async () => {
  const host = new Window({ url: "http://localhost/#/page/assembly" });
  const doc = host.document as unknown as Document;
  doc.body.innerHTML = '<main id="main-content-container"><div class="ls-block" blockid="free"><div class="block-main-container"><div class="block-content">自由随记</div></div></div></main>';
  const parent = { uuid: "free", content: "自由随记", children: [{ uuid: "note", content: "留一条回路\nid:: note" }] };
  const prev = globalThis.logseq;
  globalThis.logseq = {
    App: {
      getCurrentGraph: async () => ({ name: "G", url: "file:///g", path: "/g" }),
      registerCommandPalette: () => () => undefined,
    },
    Editor: {
      getCurrentPage: async () => ({ name: "assembly", uuid: "assembly" }),
      getPageBlocksTree: async () => [parent],
      getBlock: async () => parent,
      checkEditing: async () => false,
      updateBlock: async (uuid: string, content: string) => { parent.children[0] = { uuid, content }; },
    },
  } as unknown as typeof logseq;
  const anchor = new FocusAnchorController(doc);
  const errors: unknown[] = [];
  const controller = new FreeNotesController(anchor, e => errors.push(e));
  try {
    controller.start();
    await delay(300);
    const open = doc.querySelector<HTMLButtonElement>('[data-free-action="float"]')!;
    const blank = () => doc.querySelector<HTMLTextAreaElement>('[aria-label="补一条随记"]')!;
    const first = () => doc.querySelector<HTMLTextAreaElement>('[aria-label="编辑随记"]')!;
    open.click();
    await delay(5);
    assert.equal(doc.activeElement === blank(), true);
    assert.equal(first().value, "留一条回路");
    first().focus();
    first().value = "交接：" + first().value;
    first().dispatchEvent(new host.Event("input", { bubbles: true }) as unknown as Event);
    open.click();
    await delay(5);
    assert.equal(doc.activeElement === blank(), true);
    doc.querySelector<HTMLButtonElement>('[data-free-action="dock"]')!.click();
    await delay(5);
    assert.equal(parent.children[0]?.content, "交接：留一条回路\nid:: note");
    open.click();
    await delay(5);
    assert.equal(first().value, "交接：留一条回路");
    assert.equal(doc.activeElement === blank(), true);
    assert.deepEqual(errors, []);
  } finally {
    await controller.dispose();
    anchor.dispose();
    globalThis.logseq = prev;
    await host.close();
  }
});
