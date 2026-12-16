import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Window } from "happy-dom";
import { FocusAnchorController } from "../src/features/stage/focus-anchor.ts";
import { FreeNotesController } from "../src/features/stage/free-notes.ts";

function fixture() {
  const host = new Window({ url: "http://localhost/#/page/assembly" });
  const doc = host.document as unknown as Document;
  doc.body.innerHTML = '<main id="main-content-container"><div class="ls-block" blockid="source"><div class="editor-wrapper"><textarea>如果部署中止，先确认备份。</textarea></div></div></main><button id="elsewhere">别处</button>';
  const editor = doc.querySelector("textarea")!;
  const parent = { uuid: "free", content: "自由随记" };
  const notes: Array<{ uuid: string; content: string }> = [];
  const errors: unknown[] = [];
  const returns: Array<unknown> = [];
  const state = { graph: "A", page: "assembly", loseReply: false, readError: false, created: 0 };
  const prev = globalThis.logseq;
  let switchGraph = () => {};
  globalThis.logseq = {
    App: {
      getCurrentGraph: async () => ({ name: state.graph, url: "/g", path: "/g" }),
      registerCommandPalette: () => () => undefined,
      onRouteChanged: () => () => undefined,
      onCurrentGraphChanged: (callback: () => void) => { switchGraph = callback; return () => undefined; },
    },
    Editor: {
      getCurrentPage: async () => ({ name: state.page, uuid: state.page }),
      getPageBlocksTree: async () => {
        if (state.readError) throw new Error("未能读取原页");
        return [parent];
      },
      getBlock: async (uuid: string) => uuid === parent.uuid
        ? { ...parent, children: notes }
        : notes.find((r) => r.uuid === uuid) ?? null,
      appendBlockInPage: async () => { state.created++; return parent; },
      insertBlock: async (uuid: string, content: string, opts: { sibling: boolean; customUUID?: string }) => {
        assert.equal(uuid, "free");
        assert.equal(opts.sibling, false);
        const created = { uuid: opts.customUUID ?? "note-" + notes.length, content };
        notes.push(created);
        if (state.loseReply) throw new Error("写入后失去连接");
        return created;
      },
    },
  } as unknown as typeof logseq;
  const anchor = new FocusAnchorController(doc);
  let canRestore = true;
  anchor.returnToAnchor = async (a, beacon) => {
    returns.push([a, beacon]);
    if (!canRestore) return false;
    if (a?.start !== undefined) {
      if (!editor.isConnected) doc.querySelector(".editor-wrapper")!.appendChild(editor);
      editor.focus();
      editor.setSelectionRange(a.start, a.start);
    }
    return true;
  };
  const create = () => {
    const c = new FreeNotesController(anchor, (error) => errors.push(error));
    c.start();
    return c;
  };
  let controller = create();
  const key = (field: HTMLElement, key: string, ctrlKey = false) =>
    field.dispatchEvent(new host.KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true }) as unknown as KeyboardEvent);
  const start = (source = "source") => {
    editor.closest(".ls-block")!.setAttribute("blockid", source);
    editor.focus();
    editor.setSelectionRange(7, 7);
    key(editor, ".", true);
    return doc.querySelector<HTMLInputElement>(".tc-free-blind input")!;
  };
  return {
    doc, state, editor, errors, notes, key, start, returns,
    setCanRestore: (value: boolean) => { canRestore = value; },
    open: async (source = "source") => { const field = start(source); await delay(0); return field; },
    event: (field: HTMLElement, type: string) => field.dispatchEvent(new host.Event(type, { bubbles: true }) as unknown as Event),
    type: (field: HTMLInputElement, value: string) => {
      field.value = value;
      field.dispatchEvent(new host.Event("input", { bubbles: true }) as unknown as Event);
    },
    outside: () => doc.body.dispatchEvent(new host.PointerEvent("pointerdown", { bubbles: true }) as unknown as PointerEvent),
    restart: async () => { await controller.dispose(); controller = create(); },
    switchGraph: (next: string) => { state.graph = next; switchGraph(); },
    dispose: async () => {
      await controller.dispose();
      anchor.dispose();
      globalThis.logseq = prev;
      await host.close();
    },
  };
}

test("Ctrl+. outside/Esc only tuck a non-empty draft away for the same graph, project and source", async () => {
  const f = fixture();
  try {
    const idea = "  先在备用环境核对时间差  ";
    f.type(await f.open(), idea);
    f.outside();
    await delay(0);
    assert.equal(f.doc.querySelector(".tc-free-blind"), null);
    const other = await f.open("different");
    assert.equal(other.value, "");
    f.key(other, "Escape");
    await delay(0);
    f.state.page = "another";
    const project = await f.open();
    assert.equal(project.value, "");
    f.key(project, "Escape");
    await delay(0);
    f.state.page = "assembly";
    f.switchGraph("B");
    const graph = await f.open();
    assert.equal(graph.value, "");
    f.switchGraph("A");
    await delay(0);
    const recovered = await f.open();
    assert.equal(recovered.value, idea);
    assert.match(f.doc.querySelector(".tc-free-blind-hint")?.textContent ?? "", /未提交/);
    f.key(recovered, "Escape");
    await delay(0);
    await f.restart();
    assert.equal(f.notes.length, 0);
    assert.equal((await f.open()).value, idea);
  } finally { await f.dispose(); }
});

test("IME keeps its field; a real Enter persists a native child once and returns to the exact original offset", async () => {
  const f = fixture();
  try {
    f.event(f.editor, "compositionstart");
    f.key(f.editor, ".", true);
    assert.equal(f.doc.querySelector(".tc-free-blind"), null);
    f.event(f.editor, "compositionend");
    const capture = await f.open();
    f.event(capture, "compositionstart");
    f.type(capture, "  现场核对  ");
    f.key(capture, "Enter");
    f.outside();
    await delay(0);
    assert.equal(f.doc.activeElement, capture);
    assert.equal(f.notes.length, 0);
    f.event(capture, "compositionend");
    // A rerender unmounted the source; the host's verified editBlock path must restore it.
    f.editor.remove();
    f.key(capture, "Enter");
    f.key(capture, "Enter");
    await delay(110);
    assert.deepEqual(f.notes.map((b) => b.content), ["  现场核对  "]);
    assert.deepEqual(f.returns, [[{ uuid: "source", start: 7 }, false]]);
    assert.equal(f.doc.activeElement, f.editor);
    assert.equal(f.editor.selectionStart, 7);
    assert.equal((await f.open()).value, "");
  } finally { await f.dispose(); }
});

test("read failure never creates a duplicate parent; retry after a lost append reply never inserts twice", async () => {
  const f = fixture();
  try {
    const capture = await f.open();
    f.type(capture, "晚点看一下图表");
    f.state.readError = true;
    f.key(capture, "Enter");
    await delay(10);
    assert.equal(f.state.created, 0);
    assert.equal(f.notes.length, 0);
    assert.equal(f.doc.querySelector<HTMLInputElement>(".tc-free-blind input")?.value, capture.value);
    f.state.readError = false;
    f.state.loseReply = true;
    f.key(capture, "Enter");
    await delay(10);
    assert.equal(f.notes.length, 1);
    f.state.loseReply = false;
    await f.restart();
    const retry = await f.open();
    assert.equal(retry.value, "晚点看一下图表");
    f.key(retry, "Enter");
    await delay(110);
    assert.equal(f.notes.length, 1);
    assert.equal((await f.open()).value, "");
  } finally { await f.dispose(); }
});

test("late draft lookup cannot overwrite new typing; an intentional outside focus is left alone", async () => {
  const f = fixture();
  try {
    const original = await f.open();
    f.type(original, "稍后查端口");
    f.outside();
    f.doc.querySelector<HTMLButtonElement>("#elsewhere")!.focus();
    await delay(0);
    assert.equal(f.doc.activeElement?.id, "elsewhere");
    const fresh = f.start();
    f.type(fresh, "新的一笔");
    await delay(0);
    assert.equal(fresh.value, "新的一笔");
    f.key(fresh, "Enter");
    await delay(105);
    assert.deepEqual(f.notes.map((b) => b.content), ["新的一笔"]);
    assert.equal((await f.open()).value, "稍后查端口");
  } finally { await f.dispose(); }
});

test("Logseq may keep the original editor mounted and ignore editBlock on the same UUID; restore that live caret directly", async () => {
  const f = fixture();
  try {
    const capture = await f.open();
    f.editor.setSelectionRange(0, 0);
    f.type(capture, "演练错峰");
    f.key(capture, "Enter");
    await delay(105);
    assert.equal(f.doc.activeElement, f.editor);
    assert.equal(f.editor.selectionStart, 7);
    assert.equal(f.editor.selectionEnd, 7);
    assert.equal(f.notes.length, 1);
    assert.equal(f.returns.length, 0, "do not rely on a same-block IPC call to focus an editor already mounted");
    assert.deepEqual(f.errors, []);
  } finally { await f.dispose(); }
});

test("editing a failed blind draft supersedes the old text instead of reviving it after submission", async () => {
  const f = fixture();
  try {
    const field = await f.open();
    f.state.readError = true;
    f.type(field, "核对旧方案");
    f.key(field, "Enter");
    await delay(10);
    f.state.readError = false;
    f.type(field, "核对当前方案");
    f.key(field, "Enter");
    await delay(110);
    assert.deepEqual(f.notes.map(r => r.content), ["核对当前方案"]);
    assert.equal((await f.open()).value, "");
  } finally { await f.dispose(); }
});

test("outside on blank paper, then Ctrl+. without refocus recovers only the same mounted editor and day", async (t) => {
  const f = fixture();
  let now = new Date("2026-12-16T19:30:00").getTime();
  t.mock.method(Date, "now", () => now);
  const noRefocus = async () => {
    assert.equal(f.doc.activeElement, f.doc.body);
    f.key(f.doc.body, ".", true);
    await delay(0);
    return f.doc.querySelector<HTMLInputElement>(".tc-free-blind input")!;
  };
  try {
    f.type(await f.open(), "对照那张桥图");
    f.outside();
    await delay(0);
    const reopened = await noRefocus();
    assert.equal(reopened.value, "对照那张桥图");
    f.key(reopened, "Escape");
    await delay(0);
    assert.equal(f.doc.activeElement, f.editor);
    assert.equal(f.editor.selectionStart, 7);
    for (const after of ["another-focus", "midnight", "unmounted"] as const) {
      const old = await f.open();
      assert.equal(old.value, "对照那张桥图");
      f.outside();
      await delay(0);
      if (after === "another-focus") {
        const button = f.doc.querySelector<HTMLButtonElement>("#elsewhere")!;
        button.focus();
        button.blur();
      } else if (after === "midnight") now += 86400_000;
      else f.editor.remove();
      assert.equal((await noRefocus()).value, "", after);
      const hint = f.doc.querySelector(".tc-free-blind-hint")?.textContent ?? "";
      if (after === "unmounted") assert.match(hint, /原段.*草稿/);
      else assert.doesNotMatch(hint, /草稿/);
      f.outside();
      await delay(0);
    }
    assert.equal(f.notes.length, 0);
  } finally { await f.dispose(); }
});

test("Ctrl+. first capture keeps the next character in the source, even when the new heading has the same offset", async () => {
  for (const offset of [4, 10]) {
    const f = fixture();
    try {
      const parent = { uuid: "free", content: "自由随记" };
      let created = false;
      const requests: Array<boolean | undefined> = [];
      const main = f.doc.querySelector("main")!;
      const title = f.doc.createElement("div");
      title.className = "ls-block";
      title.setAttribute("blockid", parent.uuid);
      title.innerHTML = '<div class="editor-wrapper"><textarea>自由随记</textarea></div>';
      const heading = title.querySelector("textarea")!;
      Object.assign(logseq.Editor, {
        getPageBlocksTree: async () => created ? [parent] : [],
        async appendBlockInPage(_page: string, _text: string, opts?: { focus?: boolean }) {
          created = true;
          requests.push(opts?.focus);
          main.append(title);
          // Desktop opens a native editor when focus is omitted on appendBlockInPage.
          if (opts?.focus !== false) {
            heading.focus();
            heading.setSelectionRange(4, 4);
          }
          return parent;
        },
      });
      f.editor.focus();
      f.editor.setSelectionRange(offset, offset);
      const original = f.editor.value;
      f.key(f.editor, ".", true);
      const capture = f.doc.querySelector<HTMLInputElement>(".tc-free-blind input")!;
      f.type(capture, "请对比新旧灯罩的宽度");
      f.key(capture, "Enter");
      await delay(120);
      const target = f.doc.activeElement as HTMLTextAreaElement;
      assert.equal(target?.closest(".ls-block")?.getAttribute("blockid"), "source");
      assert.deepEqual([target.selectionStart, target.selectionEnd], [offset, offset]);
      target.setRangeText("续", target.selectionStart, target.selectionEnd, "end");
      assert.equal(f.editor.value, original.slice(0, offset) + "续" + original.slice(offset));
      assert.equal(heading.value, "自由随记");
      assert.deepEqual(f.notes.map(n => n.content), ["请对比新旧灯罩的宽度"]);
      assert.deepEqual(requests, [false]);
    } finally { await f.dispose(); }
  }
});

test("a writer's pointer on blank paper during the append cancels even a pending body-focus return", async () => {
  const f = fixture();
  try {
    const append = logseq.Editor.insertBlock;
    Object.assign(logseq.Editor, {
      async insertBlock(...args: Parameters<typeof append>) {
        f.outside();
        (f.doc.activeElement as HTMLElement)?.blur();
        return append(...args);
      },
    });
    const field = await f.open();
    f.type(field, "留在手边");
    f.key(field, "Enter");
    await delay(115);
    assert.equal(f.notes.length, 1);
    assert.equal(f.doc.activeElement === f.doc.body, true);
    assert.equal(f.returns.length, 0);
    assert.equal(f.doc.querySelector("[data-free-return]"), null);
  } finally { await f.dispose(); }
});

test("a host tear-down that focuses the main element still offers recovery, without a user click", async t => {
  const f = fixture(); t.after(f.dispose);
  const field = await f.open();
  f.type(field, "核对停航公告");
  f.editor.remove();
  f.setCanRestore(false);
  const main = f.doc.querySelector("main")!;
  main.tabIndex = -1;
  const insert = globalThis.logseq.Editor.insertBlock;
  Object.assign(globalThis.logseq.Editor, {
    insertBlock: async (...args: Parameters<typeof insert>) => {
      const block = await insert(...args);
      main.focus();
      return block;
    },
  });
  f.key(field, "Enter");
  await delay(110);
  assert.equal(f.notes.length, 1);
  assert.equal(f.doc.querySelector("[data-free-return]")?.textContent, "回原段");
});

test("an unverified blind return offers a one-click retry without a second append", async () => {
  const f = fixture();
  try {
    const field = await f.open();
    f.type(field, "先复核旧灯罩");
    f.editor.remove();
    f.setCanRestore(false);
    f.key(field, "Enter");
    await delay(110);
    const retry = f.doc.querySelector<HTMLButtonElement>("[data-free-return]");
    assert.equal(retry?.textContent, "回原段");
    assert.equal(f.notes.length, 1);
    f.setCanRestore(true);
    retry!.click();
    await delay(15);
    assert.equal(f.doc.activeElement === f.editor, true);
    assert.deepEqual([f.editor.selectionStart, f.editor.selectionEnd], [7, 7]);
    assert.equal(f.notes.length, 1);
    assert.equal(f.doc.querySelector("[data-free-return]"), null);
  } finally { await f.dispose(); }
});

test("Desktop focuses the main document and removes the editor on blank paper: reopen the same source draft, not the page draft", async () => {
  const f = fixture();
  try {
    const main = f.doc.querySelector("main")!;
    main.tabIndex = -1;
    const field = await f.open();
    f.type(field, "先看受潮的接头");
    f.outside();
    f.editor.remove();
    main.focus();
    await delay(5);
    assert.equal(f.doc.activeElement === main, true);
    f.key(main, ".", true);
    await delay(5);
    const reopened = f.doc.querySelector<HTMLInputElement>(".tc-free-blind input")!;
    assert.equal(reopened.value, "先看受潮的接头");
    f.key(reopened, "Enter");
    await delay(100);
    assert.equal(f.notes.length, 1);
    assert.equal(f.doc.activeElement === f.editor, true);
    assert.equal(f.editor.selectionStart, 7);
  } finally { await f.dispose(); }
});
