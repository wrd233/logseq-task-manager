import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Window } from "happy-dom";
import type { StageSnapshot } from "@task-copilot/stage-runtime";
import { FocusAnchorController } from "../src/features/stage/focus-anchor.ts";
import { QuietFocusCapsule } from "../src/features/stage/focus-capsule.ts";
import { FreeNotesController } from "../src/features/stage/free-notes.ts";
import { NativeEditorHost } from "../src/host/native-editor.ts";

function deferred<T>() {
  let release!: (value: T) => void;
  const result = new Promise<T>(resolve => { release = resolve; });
  return { result, release };
}

function host() {
  const pageUuid = "11111111-1111-4111-a111-111111111111";
  const win = new Window({ url: "http://localhost/#/page/assembly" });
  const doc = win.document as unknown as Document;
  const previous = { window: globalThis.window, document: globalThis.document, logseq: globalThis.logseq };
  const state = {
    graph: "first", page: pageUuid, replaceDuring: "", created: 0, graphReads: 0, leaseReads: 0, edits: 0,
    rows: [] as string[], editing: false as string | boolean,
  };
  const main = doc.createElement("main");
  main.id = "main-content-container";
  doc.body.append(main);
  const editor = (uuid: string, text: string) => {
    const row = doc.createElement("div");
    row.className = "ls-block";
    row.setAttribute("blockid", uuid);
    row.innerHTML = '<div class="editor-wrapper block-editor"><textarea></textarea></div>';
    main.append(row);
    const field = row.querySelector("textarea")!;
    field.value = text;
    return field;
  };
  const source = editor("source", "原文还在这里，等我继续。");
  const other = editor("other", "自由随记");
  const heading = editor("free", "自由随记");
  const child = editor("pending", "");
  const changes = new Set<() => void>();
  const errors: unknown[] = [];
  Object.assign(globalThis, { window: win, document: doc, logseq: {
    App: {
      getCurrentGraph: async () => { state.graphReads++; return { name: state.graph, url: "/g" }; },
      onCurrentGraphChanged: (cb: () => void) => { changes.add(cb); return () => changes.delete(cb); },
      registerCommandPalette: () => () => undefined,
    },
    Editor: {
      getCurrentPage: async () => ({ id: 1, name: "assembly", uuid: state.page }),
      getPageBlocksTree: async (page: string) => {
        assert.equal(page, pageUuid);
        await Promise.resolve();
        if (state.replaceDuring === "tree") state.page = "replacement-id";
        return [];
      },
      checkEditing: async () => { state.leaseReads++; return state.editing; },
      editBlock: async (uuid: string) => {
        assert.equal(uuid, "source");
        state.edits++;
        source.focus();
        state.editing = uuid;
      },
      appendBlockInPage: async (page: string, title: string, opts: { focus: boolean }) => {
        assert.equal(page, pageUuid);
        assert.equal(title, "自由随记");
        assert.equal(opts.focus, false);
        state.created++;
        if (state.replaceDuring === "heading") state.page = "replacement-id";
        if (state.replaceDuring === "missing") return null;
        const owner = state.replaceDuring === "wrong-parent" ? 2 : 1;
        return { uuid: "free", content: title, parent: { id: owner }, page: { id: owner } };
      },
      insertBlock: async (parent: string, content: string, opts: { focus: boolean; customUUID: string }) => {
        assert.equal(parent, "free");
        assert.equal(opts.focus, false);
        state.rows.push(content);
        child.closest(".ls-block")!.setAttribute("blockid", opts.customUUID);
        child.value = content;
        return { uuid: opts.customUUID, content };
      },
    },
  } });
  const anchor = new FocusAnchorController(doc);
  const blind = new FreeNotesController(anchor, err => errors.push(err));
  blind.start();
  const event = (el: HTMLElement, name: string) =>
    el.dispatchEvent(new win.Event(name, { bubbles: true }) as unknown as Event);
  const key = (el: HTMLElement, key: string, ctrlKey = false) =>
    el.dispatchEvent(new win.KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true }) as unknown as Event);
  const capture = () => {
    source.focus();
    source.setSelectionRange(7, 7);
    key(source, ".", true);
    const field = doc.querySelector<HTMLInputElement>(".tc-free-blind input")!;
    assert.ok(field && field === doc.activeElement, "capture accepts input in the shortcut turn");
    assert.equal(state.graphReads, 1, "the anchor and blind capture share the keypress lookup");
    field.value = "下一步核对蓝图";
    event(field, "input");
    return field;
  };
  return {
    doc, source, other, heading, child, errors, state, event, key, capture,
    changeGraph: () => { for (const change of changes) change(); },
    async close() {
      await blind.dispose();
      anchor.dispose();
      Object.assign(globalThis, previous);
      await win.close();
    },
  };
}

test("first blind write protects the source across separate heading and child focus steals", async () => {
  for (const timings of [[0], [12, 45], [45, 62]]) {
    const f = host();
    try {
      f.key(f.capture(), "Enter");
      await delay(0);
      assert.equal(f.state.created, 1);
      for (const [index, ms] of timings.entries()) {
        setTimeout(() => {
          const native = index ? f.child : f.heading;
          native.focus();
          native.setSelectionRange(4, 4);
        }, ms);
      }
      await delay(110);
      assert.equal(f.doc.activeElement === f.source, true, "caret moved to the generated note: " + timings.join(","));
      assert.equal(f.source.selectionStart, 7);
      f.source.setRangeText("续", f.source.selectionStart, f.source.selectionEnd, "end");
      assert.equal(f.source.value, "原文还在这里，续等我继续。");
      assert.deepEqual(f.state.rows, ["下一步核对蓝图"]);
      assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
  }
});

test("actual user input, IME, a click or a different native editor revokes delayed blind return", async () => {
  for (const event of ["pointerdown", "compositionstart", "beforeinput", "other"]) {
    const f = host();
    try {
      f.key(f.capture(), "Enter");
      await delay(0);
      const selected = event === "other" ? f.other : f.heading;
      selected.focus();
      if (event !== "other") f.event(selected, event);
      if (event === "compositionstart") f.event(selected, "compositionend");
      selected.setSelectionRange(2, 2);
      await delay(85);
      assert.equal(f.doc.activeElement === selected, true, event);
      assert.equal(selected.selectionStart, 2);
      assert.deepEqual(f.state.rows, ["下一步核对蓝图"]);
      assert.deepEqual(f.errors, []);
    } finally { await f.close(); }
  }
});

test("a same-named replacement page, graph switch or A-B-A notification cannot receive an old draft", async () => {
  for (const kind of ["new-uuid", "tree", "heading", "missing", "wrong-parent", "graph", "aba"]) {
    const f = host();
    try {
      const field = f.capture();
      await delay(0);
      f.state.replaceDuring = kind;
      if (kind === "new-uuid") f.state.page = "replacement-id";
      if (kind === "graph") f.state.graph = "second";
      if (kind === "aba") { f.changeGraph(); f.changeGraph(); }
      f.key(field, "Enter");
      await delay(0);
      assert.equal(f.state.created, ["heading", "missing", "wrong-parent"].includes(kind) ? 1 : 0);
      assert.deepEqual(f.state.rows, []);
      if (kind !== "aba") {
        assert.equal(f.errors.length, 1, "report rejected destination");
        assert.equal(field.value, "下一步核对蓝图");
        assert.equal(field.readOnly, false);
      }
    } finally { await f.close(); }
  }
});

test("a steady native editor keeps the route safety window without frame-by-frame IPC", async t => {
  const f = host();
  const native = new NativeEditorHost(() => {});
  t.after(async () => { native.dispose(); await f.close(); });
  const opened = native.open("source", "assembly", () => true, async () => true, true);
  await delay(15);
  for (let i = 0; i < 40; i++) f.doc.querySelector("main")!.append(f.doc.createElement("span"));
  await opened;
  assert.equal(f.doc.activeElement === f.source, true);
  assert.equal(f.state.edits, 1);
  assert.ok(f.state.leaseReads <= 5, "unrelated outline changes must not wake the lease poll");
});

test("composition starting and ending during a pending verification still cancels native editing", async t => {
  const f = host();
  const native = new NativeEditorHost(() => {});
  t.after(async () => { native.dispose(); await f.close(); });
  const started = deferred<void>(), read = deferred<boolean>();
  const pending = native.open("source", "assembly", () => true, () => {
    started.release();
    return read.result;
  }, true);
  await started.result;
  f.other.focus();
  f.event(f.other, "compositionstart");
  f.event(f.other, "compositionend");
  read.release(true);
  await assert.rejects(pending, /NATIVE_/u);
  assert.equal(f.state.edits, 0);
  assert.equal(f.doc.activeElement === f.other, true);
});

test("the capsule shares polling, preserves unchanged controls, and retires stale in-flight work", async t => {
  const f = host();
  const snapshot = (title: string, version: number, status = "paused") => ({
    version, generatedAt: 1000 + version, inbox: [{ id: title + version, pocket: "sweep", text: title }],
    time: { activeFocus: { id: "same-session", title, status, startedAt: 1000, resumedAt: 1000, accumulatedSeconds: 0 } },
  }) as unknown as StageSnapshot;
  const oldRead = deferred<StageSnapshot>(), oldWrite = deferred<StageSnapshot>();
  let reads = 0, writes = 0;
  const capsule = new QuietFocusCapsule({
    fetchSnapshot: () => { reads++; return oldRead.result; },
    dispatch: () => { writes++; return oldWrite.result; },
    onOpenStage: () => {}, onNavigateWork: async () => false, notify: () => {},
  });
  t.after(async () => { capsule.dispose(); await f.close(); });
  const polls = [capsule.pollNow(), capsule.pollNow()];
  assert.equal(reads, 1);
  capsule.syncFromSnapshot(snapshot("当前现场", 2));
  const button = f.doc.querySelector<HTMLButtonElement>("[data-fc-resume]")!;
  capsule.syncFromSnapshot(snapshot("当前现场", 3));
  assert.equal(f.doc.querySelector("[data-fc-resume]") === button, true);
  oldRead.release(snapshot("迟到的读", 90));
  await Promise.all(polls);
  assert.equal(capsule.activeSession?.title, "当前现场");
  button.click();
  assert.equal(writes, 1);
  capsule.resetForGraphChange();
  assert.equal(f.doc.querySelector(".tcs-lsq-focus-bar"), null);
  capsule.syncFromSnapshot(snapshot("新图谱", 1));
  oldWrite.release(snapshot("迟到的写", 91, "running"));
  await delay(0);
  assert.equal(capsule.activeSession?.title, "新图谱");
  button.click();
  assert.equal(writes, 1, "a detached old control must not mutate a new graph");
});
