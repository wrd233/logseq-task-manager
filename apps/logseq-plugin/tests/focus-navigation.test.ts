import { test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { QuietFocusCapsule } from "../src/features/stage/focus-capsule.ts";
import type { ActiveFocusSession, StageSnapshot } from "@task-copilot/stage-runtime";
import { FocusAnchorController, jumpToBlockWithBeacon } from "../src/features/stage/focus-anchor.ts";

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const graph = { name: "A", url: "file:///synthetic-a", path: "/synthetic-a" };
const page = { id: 101, uuid: "project", originalName: "港口 / 回滚", name: "港口 / 回滚" };
const initial = { ...page, id: 102, uuid: "journal", name: "日记", originalName: "日记" };
const workRef = { kind: "logseq", graphId: "A:file:///synthetic-a", sourceKind: "page", rootUuid: page.uuid } as const;
const target = { workRef, title: page.name };
const rows = [
  { uuid: "props", content: "PARA:: Projects\nAreas:: [[交付]]\nstate:: active" },
  { uuid: "body", content: "值班同事确认，先核查告警。" },
  { uuid: "last", content: "上周写到这里。" },
];
const session: ActiveFocusSession = {
  id: "f", title: page.name, workRef, lastBlockUuid: "last",
  status: "paused", date: "2026-12-16", slotId: "morning", roleLabel: "主线",
  startedAt: 1000, resumedAt: 1000, accumulatedSeconds: 0,
};

function fixture() {
  const host = new Window({ url: "http://localhost/#/page/日记" });
  const doc = host.document as unknown as Document;
  doc.body.innerHTML = '<main id="main-content-container"></main><aside id="right-sidebar"></aside>';
  const events: string[] = [];
  const previousHost = globalThis.logseq;
  function mount(uuid: string, side = false) {
    const block = doc.createElement("div");
    block.className = "ls-block";
    block.setAttribute("blockid", uuid);
    block.innerHTML = '<div class="editor-wrapper"><textarea>写到这里，核实原始请求</textarea></div>';
    doc.querySelector(side ? "aside" : "main")!.append(block);
    return block.querySelector("textarea")!;
  }
  const state = {
    graph: { ...graph }, page: { ...initial }, rows: structuredClone(rows),
    edit: "accept", render: true, routeDelay: 0, renderingDelay: 0, lookupDelay: 0,
  };
  function route(name: string) {
    const next = name === page.name ? page : { ...initial, uuid: name, name };
    state.page = next;
    host.location.hash = "#/page/" + encodeURIComponent(name);
    doc.querySelector("main")!.replaceChildren();
    if (!state.render) return;
    const paint = () => {
      if (state.page === next) for (const row of state.rows) mount(row.uuid);
    };
    if (state.renderingDelay) setTimeout(paint, state.renderingDelay);
    else paint();
  }
  const editor = {
    getPage: async (id: string | number) => {
      if (state.lookupDelay) await delay(state.lookupDelay);
      return [page.id, page.name, page.uuid].includes(id) ? page : null;
    },
    getBlock: async (uuid: string) => {
      const row = state.rows.find(x => x.uuid === uuid);
      return row ? { ...row, page: { id: page.id } } : null;
    },
    getCurrentPage: async () => state.page,
    getPageBlocksTree: async () => state.rows,
    editBlock: async (uuid: string, options?: { pos: number }) => {
      events.push("edit:" + uuid);
      if (state.edit === "reject") throw Error("read-only");
      if (state.edit === "silent") return;
      const input = doc.querySelector<HTMLTextAreaElement>('main [blockid="' + uuid + '"] textarea')!;
      input.focus();
      const offset = state.edit === "wrong" ? 0 : options?.pos ?? input.value.length;
      input.setSelectionRange(offset, offset);
    },
  };
  globalThis.logseq = {
    App: {
      getCurrentGraph: async () => state.graph,
      pushState: (_kind: string, { name }: { name: string }) => {
        events.push("route:" + name);
        if (state.routeDelay) setTimeout(() => route(name), state.routeDelay);
        else route(name);
      },
    },
    Editor: editor,
  } as unknown as typeof logseq;
  const focus = new FocusAnchorController(doc);
  return { doc, state, host, events, route, mount, focus, editor, async close() {
    focus.dispose();
    globalThis.logseq = previousHost;
    await host.close();
  } };
}

test("editBlock throwing cannot mean success, even with a visible block", async t => {
  const f = fixture(); t.after(f.close);
  f.mount("body");
  assert.equal(await jumpToBlockWithBeacon(f.doc, { uuid: "body" }, async () => { throw Error("rejected"); }), false);
  f.state.edit = "reject";
  assert.equal(await f.focus.openTarget({ ...target, lastBlockUuid: "body" }), false);
});

test("resume goes to the source before waiting for the block, never to a sidebar copy", async t => {
  const f = fixture(); t.after(f.close);
  const side = f.mount("last", true);
  f.state.routeDelay = 25;
  f.state.renderingDelay = 35;
  const result = await f.focus.navigateFocusWork(session, { uuid: "last", start: 5 });
  assert.equal(result.status, "edited");
  assert.deepEqual(f.events, ["route:" + page.name, "edit:last"]);
  assert.notEqual(f.doc.activeElement, side);
  assert.equal((f.doc.activeElement as HTMLTextAreaElement).selectionStart, 5);
  assert.equal(f.doc.activeElement?.closest(".ls-block")?.classList.contains("tc-beacon"), true);
});

test("writing skips property blocks, prefers a valid controlled stop and never edits a stale title match", async t => {
  const f = fixture(); t.after(f.close);
  assert.equal((await f.focus.navigateTarget(target)).status, "edited");
  assert.equal(f.events.at(-1), "edit:body");
  f.state.rows.unshift({ uuid: "controlled", content: "上次停点 · 接着写\ntc-stop-anchor:: last" });
  assert.equal((await f.focus.navigateTarget(target)).status, "edited");
  assert.equal(f.events.at(-1), "edit:last");
  f.events.length = 0;
  assert.equal((await f.focus.navigateTarget({ ...target, workRef: { ...workRef, rootUuid: "deleted-id" } })).status, "missing");
  assert.deepEqual(f.events, []);
});

test("deleted and off-page anchors do not silently fall back to another paragraph", async t => {
  const f = fixture(); t.after(f.close);
  f.mount("deleted", true);
  const result = await f.focus.navigateTarget({ ...target, lastBlockUuid: "deleted" });
  assert.equal(result.status, "page-only");
  assert.match(result.message ?? "", /原段没找到，已打开原页/);
  assert.deepEqual(f.events, ["route:" + page.name]);
  f.state.rows = [rows[0]!];
  assert.equal((await f.focus.navigateTarget(target)).status, "page-only");
  assert.equal((await f.focus.navigateTarget({ ...target, lastBlockUuid: "props" })).status, "page-only");
  assert.deepEqual(f.events, ["route:" + page.name]);
});

test("visible is not editable: rejected IPC, unchanged focus and wrong caret all degrade to located", async t => {
  const f = fixture(); t.after(f.close);
  for (const mode of ["reject", "silent", "wrong"]) {
    f.state.edit = mode;
    const result = await f.focus.navigateFocusWork(session, { uuid: "last", start: 5 });
    assert.equal(result.status, "located", mode);
    assert.equal(result.message, "已定位这一段");
  }
});

test("late lookup cannot navigate after another command, manual page change, graph switch, IME or disposal", async () => {
  for (const change of ["new-command", "route", "graph", "compose", "dispose"]) {
    const f = fixture();
    try {
      f.state.lookupDelay = 50;
      const pending = f.focus.navigateFocusWork(session);
      await delay(5);
      if (change === "new-command") {
        f.state.lookupDelay = 0;
        await f.focus.navigateTarget({ ...target, lastBlockUuid: "body" });
      } else if (change === "route") f.route("另一页");
      else if (change === "graph") f.state.graph = { ...graph, url: "file:///other" };
      else if (change === "dispose") f.focus.dispose();
      else for (const name of ["compositionstart", "compositionend"]) {
        f.doc.dispatchEvent(new f.host.Event(name) as unknown as Event);
      }
      assert.equal((await pending).status, "aborted", change);
      assert.deepEqual(f.events, change === "new-command" ? ["route:" + page.name, "edit:body"] : [], change);
    } finally { await f.close(); }
  }
});

test("a graph switch or new typing while waiting for render cancels edit and beacon", async () => {
  for (const change of ["graph", "typing"]) {
    const f = fixture();
    try {
      f.state.renderingDelay = 80;
      const pending = f.focus.navigateFocusWork(session);
      await delay(30);
      if (change === "graph") f.state.graph = { ...graph, url: "file:///other" };
      else f.doc.dispatchEvent(new f.host.KeyboardEvent("keydown", { key: "k" }) as unknown as Event);
      assert.equal((await pending).status, "aborted");
      assert.deepEqual(f.events, ["route:" + page.name]);
      assert.equal(f.doc.querySelector(".tc-beacon"), null);
    } finally { await f.close(); }
  }
});

function capsuleFixture(start: ActiveFocusSession) {
  const host = new Window({ url: "http://localhost/" });
  const doc = host.document as unknown as Document;
  const previous = { document: globalThis.document, window: globalThis.window };
  Object.assign(globalThis, { window: host, document: doc });
  const notes: string[] = [];
  const actions: string[] = [];
  const state = {
    active: start as ActiveFocusSession | null, restored: false, offline: false, stored: true, called: 0,
    composition: false, navAttempts: 0, anchor: "last",
  };
  let inbox = [{ id: "a", text: "请核对次日到货单", pocket: "sweep" }, { id: "b", text: "第二件", pocket: "sweep" }];
  function snap() {
    return { inbox,
      version: 1, generatedAt: Date.now(), time: { activeFocus: state.active } } as unknown as StageSnapshot;
  }
  const capsule = new QuietFocusCapsule({
    fetchSnapshot: async () => snap(), onOpenStage: () => undefined,
    dispatch: async action => {
      if (state.offline) throw Error("OFFLINE");
      if (action.type === "sweep-complete") inbox = inbox.filter(entry => entry.id !== action.inboxId);
      if (action.type === "time") {
        actions.push(action.action.type);
        if (action.action.type === "pause-focus") state.active = {
          ...state.active!, status: "paused", ...(action.action.stopNote ? { stopNote: action.action.stopNote } : {}),
        };
        if (action.action.type === "finish-focus") state.active = null;
        if (action.action.type === "resume-focus") state.active = { ...state.active!, status: "running" };
      }
      return snap();
    },
    async onNavigateWork() { state.navAttempts++; return false; },
    async onReturnToAnchor(anchor, current) {
      assert.equal(current?.id, session.id);
      assert.equal(anchor?.uuid, "last");
      state.called++;
      return { status: "page-only", message: "原段没找到，已打开原页" };
    },
    onExitFocusMode: async () => { await delay(1); return state.restored; },
    onCaptureAnchor: () => ({ uuid: state.anchor }),
    onSaveStop: async () => state.stored,
    notify: message => notes.push(message),
    isComposing: () => state.composition,
  });
  capsule.syncFromSnapshot(snap());
  const click = async (key: string) => {
    const btn = doc.querySelector<HTMLButtonElement>("[data-fc-" + key + "]");
    assert.ok(btn, "button exists: " + key);
    btn.click();
    await delay(15);
  };
  return { doc, state, notes, actions, snap, capsule, click, async close() {
    capsule.dispose();
    Object.assign(globalThis, previous);
    await host.close();
  } };
}

test("resume shows the verified source result; offline resume never jumps or claims success", async t => {
  const f = capsuleFixture(session); t.after(f.close);
  f.state.offline = true;
  await f.click("resume");
  assert.equal(f.state.called, 0);
  assert.equal(f.capsule.activeSession?.status, "paused");
  f.state.offline = false;
  await f.click("resume");
  assert.equal(f.state.called, 1);
  assert.match(f.notes.at(-1)!, /原段没找到，已打开原页/);
});

test("finish awaits the host and reports a restored scene only on confirmed true", async () => {
  for (const restored of [false, true]) {
    const f = capsuleFixture(session);
    try {
      f.state.restored = restored;
      f.state.offline = true;
      await f.click("finish");
      assert.doesNotMatch(f.notes.join(""), /专注已结束|已结束专注|已恢复/);
      f.state.offline = false;
      await f.click("finish");
      assert.equal(f.notes.at(-1), restored ? "专注已结束，已恢复专注前现场" : "专注已结束");
    } finally { await f.close(); }
  }
});

test("pause text stays editable on offline and unconfirmed native writes; only read-back success closes it", async t => {
  const f = capsuleFixture({ ...session, status: "running" }); t.after(f.close);
  await f.click("pause");
  const input = () => f.doc.querySelector<HTMLTextAreaElement>("[data-fc-stop-input]");
  input()!.value = "最后核对两处超时";
  f.state.offline = true;
  await f.click("save-stop");
  assert.equal(input()?.value, "最后核对两处超时");
  f.state.offline = false;
  f.state.stored = false;
  await f.click("save-stop");
  assert.equal(input()?.value, "最后核对两处超时");
  assert.doesNotMatch(f.notes.join(""), /已写入|并写入/);
  f.state.stored = true;
  await f.click("save-stop");
  assert.equal(input(), null);
  assert.match(f.notes.at(-1)!, /写入/);
});

test("an unsuccessful or IME-cancelled pending navigation is not reissued by background polling", async () => {
  for (const composing of [false, true]) {
    const f = capsuleFixture({ ...session, status: "running" });
    try {
      f.state.active = { ...session, status: "running", pendingNavigationAt: 100 };
      f.state.composition = composing;
      f.capsule.syncFromSnapshot(f.snap());
      await delay(5);
      f.state.composition = false;
      f.capsule.syncFromSnapshot(f.snap());
      await delay(5);
      assert.equal(f.state.navAttempts, composing ? 0 : 1);
      assert.deepEqual(f.actions, []);
    } finally { await f.close(); }
  }
});

test("blind return restores the exact native caret locally, but not after leaving the capture route", async t => {
  const f = fixture(); t.after(f.close);
  f.route(page.name);
  const ta = f.doc.querySelector<HTMLTextAreaElement>('main [blockid="body"] textarea')!;
  ta.focus(); ta.setSelectionRange(6, 6);
  const anchor = f.focus.captureAnchor()!;
  ta.blur();
  assert.equal(await f.focus.returnToAnchor(anchor, false), true);
  assert.equal(ta.selectionStart, 6);
  assert.equal(f.doc.querySelector(".tc-beacon"), null);
  f.route("不同原页");
  assert.equal(await f.focus.returnToAnchor(anchor, false), false);
  assert.deepEqual(f.events, [], "an intact editor needs no IPC or route; after a route change the capture is stale");
});

test("a block-zoom session permits its own descendants but not a neighbour in the same page", async t => {
  const f = fixture(); t.after(f.close);
  const root = { uuid: "branch", content: "本周交付", page: { id: page.id }, children: [rows[2]!] };
  const read = f.editor.getBlock;
  f.editor.getBlock = async uuid => uuid === root.uuid ? root : read(uuid);
  const scope = { ...workRef, sourceKind: "block" as const, rootUuid: root.uuid };
  const result = await f.focus.navigateTarget({ ...target, workRef: scope, lastBlockUuid: "last" });
  assert.equal(result.status, "edited");
  assert.deepEqual(f.events, ["route:branch", "edit:last"]);
  assert.equal((await f.focus.navigateTarget({ ...target, workRef: scope, lastBlockUuid: "body" })).status, "page-only");
  assert.deepEqual(f.events, ["route:branch", "edit:last"]);
});

test("an explicit witness survives page rename and high load without editing a property or a hidden replica", async t => {
  const f = fixture(); t.after(f.close);
  const original = f.editor.getPageBlocksTree;
  const many = Array.from({ length: 4000 }, (_, i) => ({ uuid: "p-" + i, content: "state:: active" }));
  f.editor.getPageBlocksTree = async () => [...many, ...await original()];
  const durable = { ...target, workRef: { ...workRef, rootUuid: "props" }, title: "旧名" };
  const result = await f.focus.navigateTarget(durable);
  assert.equal(result.status, "edited");
  assert.deepEqual(f.events, ["route:" + page.name, "edit:body"]);
});

test("a verified page with no mounted source never edits the right column or claims the paragraph", async t => {
  const f = fixture(); t.after(f.close);
  f.mount("last", true);
  f.state.render = false;
  const result = await f.focus.navigateFocusWork(session);
  assert.equal(result.status, "page-only");
  assert.match(result.message ?? "", /原段还没有显示/);
  assert.deepEqual(f.events, ["route:" + page.name]);
});

test("a leading page property remains first, and a later controlled update preserves private extra lines", async t => {
  const f = fixture(); t.after(f.close);
  const editor = f.editor as unknown as Record<string, unknown>;
  Object.assign(globalThis.logseq.App, { checkCurrentIsDbGraph: async () => true });
  editor.insertBlock = async (uuid: string, content: string, options: { sibling: boolean; before: boolean }) => {
    assert.equal(uuid, "props");
    assert.equal(options.sibling, true);
    assert.equal(options.before, false);
    const row = { uuid: "controlled", content };
    f.state.rows.splice(1, 0, row);
    return row;
  };
  editor.updateBlock = async (uuid: string, content: string) => { f.state.rows.find(row => row.uuid === uuid)!.content = content; };
  assert.equal(await f.focus.saveControlledStopBlock(session, "先复查", { uuid: "last" }), true);
  assert.equal(f.state.rows[0]?.uuid, "props");
  f.state.rows[1]!.content += "\nid:: controlled\n自己加上的补充说明";
  assert.equal(await f.focus.saveControlledStopBlock(session, "再交接", { uuid: "body" }), true);
  assert.equal(f.state.rows[1]!.content, "上次停点 · 再交接\ntc-stop-anchor:: body\nid:: controlled\n自己加上的补充说明");
  assert.equal(f.state.rows.length, 4);
});

test("rest offers at most one item on request and does not feed another one after check-off", async t => {
  const f = capsuleFixture({ ...session, status: "running" }); t.after(f.close);
  await f.click("breathe");
  assert.doesNotMatch(f.doc.body.textContent ?? "", /请核对|第二件/);
  await f.click("peek");
  assert.equal(f.doc.querySelectorAll("[data-fc-sweep-done]").length, 1);
  assert.doesNotMatch(f.doc.body.textContent ?? "", /第二件/);
  await f.click("sweep-done");
  assert.doesNotMatch(f.doc.body.textContent ?? "", /请核对|第二件/);
  assert.match(f.notes.at(-1)!, /日记原文保留/);
});

test("a transient post-route editor is rechecked; re-edit once only after native teardown, never after new input", async () => {
  for (const userTookOver of [false, true]) {
    const f = fixture();
    try {
      const oldEdit = f.editor.editBlock;
      f.editor.editBlock = async (uuid, options) => {
        await oldEdit(uuid, options);
        if (f.events.filter(item => item === "edit:last").length > 1) return;
        setTimeout(() => {
          const input = f.doc.querySelector<HTMLTextAreaElement>('main [blockid="last"] textarea')!;
          input.blur();
          if (userTookOver) {
            f.doc.dispatchEvent(new f.host.KeyboardEvent("keydown", { key: "k" }) as unknown as Event);
            f.doc.querySelector<HTMLTextAreaElement>('main [blockid="body"] textarea')!.focus();
          } else {
            input.replaceWith(f.doc.createElement("textarea"));
          }
        }, 145);
      };
      const result = await f.focus.navigateFocusWork(session);
      await delay(180);
      assert.equal(result.status, userTookOver ? "aborted" : "edited");
      assert.equal(f.doc.activeElement?.closest(".ls-block")?.getAttribute("blockid"), userTookOver ? "body" : "last");
      assert.equal(f.events.filter(item => item === "edit:last").length, userTookOver ? 1 : 2);
    } finally { await f.close(); }
  }
});

test("a navigation intent covers catalog lookup but stays live across its own route command", async t => {
  const f = fixture(); t.after(f.close);
  const old = f.focus.beginNavigationIntent();
  const fresh = f.focus.beginNavigationIntent();
  assert.equal(old(), false);
  assert.equal(fresh(), true);
  f.route("日记二");
  assert.equal(fresh(), false);
  const began = f.focus.beginNavigationIntent();
  f.doc.dispatchEvent(new f.host.KeyboardEvent("keydown", { key: "k" }) as unknown as Event);
  assert.equal(began(), false);
  const active = f.focus.beginNavigationIntent();
  assert.equal((await f.focus.navigateTarget(target)).status, "edited");
  assert.equal(active(), true);
  f.focus.dispose();
  assert.equal(active(), false);
});

test("the single pause line can wrap but never submits during composition or erases a pasted paragraph", async t => {
  const f = capsuleFixture({ ...session, status: "running" }); t.after(f.close);
  await f.click("pause");
  const field = f.doc.querySelector<HTMLTextAreaElement>("textarea[data-fc-stop-input]")!;
  assert.ok(field);
  field.value = "先检查时间\n再回报";
  await f.click("save-stop");
  assert.equal(field.value, "先检查时间\n再回报");
  assert.deepEqual(f.actions, []);
  field.value = "先检查时间，再回报";
  f.state.composition = true;
  field.dispatchEvent(new f.doc.defaultView!.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await delay(5);
  assert.deepEqual(f.actions, []);
  f.state.composition = false;
  field.dispatchEvent(new f.doc.defaultView!.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await delay(10);
  assert.deepEqual(f.actions, ["pause-focus"]);
});

test("rest can recover an unchanged native textarea after host focus loss without replacing the editor", async t => {
  const f = fixture(); t.after(f.close);
  f.route(page.name);
  const textarea = f.doc.querySelector<HTMLTextAreaElement>('main [blockid="body"] textarea')!;
  textarea.focus();
  textarea.setSelectionRange(7, 7);
  const captured = f.focus.captureAnchor()!;
  textarea.blur();
  textarea.setSelectionRange(0, 0);
  f.state.edit = "silent";
  const result = await f.focus.navigateToAnchor(captured);
  assert.equal(result.status, "edited");
  assert.equal(f.doc.activeElement === textarea, true);
  assert.equal(textarea.selectionStart, 7);
  assert.equal(textarea.selectionEnd, 7);
});

test("a stale outline listing a deleted source is insufficient authority to write a stop", async t => {
  const f = fixture(); t.after(f.close);
  const editor = f.editor as unknown as Record<string, unknown>;
  Object.assign(globalThis.logseq.App, { checkCurrentIsDbGraph: async () => true });
  editor.getBlock = async () => null;
  let writes = 0;
  editor.insertBlock = async () => { writes++; return null; };
  assert.equal(await f.focus.saveControlledStopBlock(session, "保留输入", { uuid: "last" }), false);
  assert.equal(writes, 0);
});

test("the ribbon names the work without a ticking clock; secondary controls wait behind a disclosure", async t => {
  const f = capsuleFixture({ ...session, status: "running" }); t.after(f.close);
  const bar = f.doc.querySelector<HTMLElement>(".tcs-lsq-focus-bar")!;
  assert.equal(bar.querySelector("[data-fc-title]")?.textContent, page.name);
  assert.doesNotMatch(bar.textContent!, /已进行|分钟/);
  assert.ok(bar.querySelector(":scope > [data-fc-pause]"));
  assert.ok(bar.querySelector(":scope > [data-fc-breathe]"));
  assert.ok(bar.querySelector("details:not([open]) [data-fc-zoom]"));
  assert.ok(bar.querySelector("details:not([open]) [data-fc-paragraph]"));
});

test("a pause draft belongs to the original page and paragraph; reuse is explicit, not a silent paste", async t => {
  const f = capsuleFixture({ ...session, status: "running" }); t.after(f.close);
  const location = f.doc.defaultView!.location;
  const point = () => f.doc.querySelector<HTMLTextAreaElement>("[data-fc-stop-input]")!;
  const reuse = () => f.doc.querySelector<HTMLButtonElement>("[data-fc-reuse]");
  const note = "等夜班确认潮位灯编号";
  const enter = (draft: string) => {
    point().value = draft;
    point().dispatchEvent(new f.doc.defaultView!.Event("input", { bubbles: true }));
  };
  location.hash = "#/page/" + encodeURIComponent("栈桥切换方案");
  await f.click("pause");
  enter(note);
  await f.click("return");
  location.hash = "#/page/" + encodeURIComponent("潮位灯巡检");
  f.state.anchor = "working";
  await f.click("pause");
  assert.equal(point().value, "");
  assert.match(reuse()?.textContent ?? "", /沿用.*栈桥切换方案/);
  assert.match(reuse()?.textContent ?? "", /等夜班确认潮位灯编号/);
  f.state.composition = true;
  await f.click("reuse");
  assert.equal(point().value, "");
  f.state.composition = false;
  await f.click("reuse");
  assert.equal(point().value, note);
  enter("这里另记");
  await f.click("return");
  f.state.anchor = "different";
  await f.click("pause");
  assert.equal(point().value, "");
  assert.match(reuse()?.textContent ?? "", /这里另记/);
  await f.click("return");
  location.hash = "#/page/" + encodeURIComponent("栈桥切换方案");
  f.state.anchor = "last";
  await f.click("pause");
  assert.equal(point().value, note);
  assert.equal(reuse(), null);
  assert.deepEqual(f.actions, []);
});

test("leaving the page while a pause slip is open tucks its draft without moving focus or saving it", async t => {
  const f = capsuleFixture({ ...session, status: "running" }); t.after(f.close);
  const win = f.doc.defaultView!;
  win.location.hash = "#/page/" + encodeURIComponent("栈桥切换方案");
  await f.click("pause");
  const source = f.doc.querySelector<HTMLTextAreaElement>("[data-fc-stop-input]")!;
  source.value = "另比一轮靠泊记录";
  source.dispatchEvent(new win.Event("input", { bubbles: true }));
  win.location.hash = "#/page/" + encodeURIComponent("潮位灯巡检");
  win.dispatchEvent(new win.Event("hashchange"));
  assert.equal(source.isConnected, false);
  assert.equal(f.state.called, 0);
  assert.deepEqual(f.actions, []);
  await f.click("pause");
  assert.equal(f.doc.querySelector<HTMLTextAreaElement>("[data-fc-stop-input]")!.value, "");
  assert.match(f.doc.querySelector("[data-fc-reuse]")?.textContent ?? "", /栈桥切换方案.*另比一轮靠泊记录/);
});

test("the first minute is not labelled zero minutes of work", async t => {
  const f = capsuleFixture({ ...session, status: "running", resumedAt: Date.now() }); t.after(f.close);
  await f.click("breathe");
  assert.equal(f.doc.querySelector(".tcs-lsq-slip-meta")?.textContent, "刚开始计时");
});

test("a 503px comparison pane leaves both papers inside the writing column, including after resize", async t => {
  const f = capsuleFixture({ ...session, status: "running" }); t.after(f.close);
  const doc = f.doc;
  const host = doc.defaultView!;
  Object.defineProperty(host, "innerWidth", { value: 1400, configurable: true });
  const main = doc.createElement("main");
  main.id = "main-content-container";
  doc.body.prepend(main);
  doc.body.classList.add("tc-sidebar-docked");
  let sidebar = 503;
  doc.documentElement.style.setProperty("--tc-sidebar-width", sidebar + "px");
  main.getBoundingClientRect = () => new host.DOMRect(188, 48, 1400 - sidebar - 188, 852);
  for (const kind of ["breathe", "pause"]) {
    await f.click(kind);
    const slip = doc.querySelector<HTMLElement>(".tcs-lsq-focus-slip")!;
    for (const width of [503, 384]) {
      sidebar = width;
      doc.documentElement.style.setProperty("--tc-sidebar-width", width + "px");
      host.dispatchEvent(new host.Event("resize"));
      const rightInset = Number.parseFloat(slip.style.right);
      assert.ok(rightInset >= width, "must not sit behind " + width + "px of iframe");
      assert.ok(1400 - rightInset - 410 >= 188, "must stay to the right of the left sidebar");
    }
    await f.click("return");
  }
});

test("manual timer follows its own verified pause across pages, never its label or an unrelated block", async t => {
  const f = fixture(); t.after(f.close);
  const manual = { ...session, workRef: null, title: "另一个同名项目", stopNote: "明天核对两轮靠泊" };
  const stop = { uuid: "controlled", content: "上次停点 · 明天核对两轮靠泊\ntc-stop-anchor:: last" };
  f.state.rows.unshift(stop);
  f.focus.rememberAnchor({ graphId: workRef.graphId, kind: "page", routeName: page.name, uuid: page.uuid }, "last");
  const res = await f.focus.navigateFocusWork(manual, { uuid: "last" });
  assert.equal(res.status, "edited");
  assert.deepEqual(f.events, ["route:" + page.name, "edit:last"]);
  f.route(initial.name);
  f.events.length = 0;
  for (const bad of [
    { ...manual, stopNote: "另一处停点" },
    { ...manual, projectWorkKey: "unresolved" },
    { ...manual, lastBlockUuid: "body" },
  ]) assert.equal((await f.focus.navigateFocusWork(bad, { uuid: "last" })).status, "missing");
  f.state.graph = { ...graph, url: "file:///other" };
  assert.equal((await f.focus.navigateFocusWork(manual)).status, "missing");
  f.state.graph = graph;
  f.state.rows.unshift({ ...stop, uuid: "second" });
  assert.equal((await f.focus.navigateFocusWork(manual)).status, "missing");
  f.state.rows.splice(0, 2);
  assert.equal((await f.focus.navigateFocusWork(manual)).status, "missing");
  assert.deepEqual(f.events, []);
});

test("DSH and native writes resolve a live page UUID or its durable witness, never a same-titled page", async t => {
  const f = fixture(); t.after(f.close);
  const scope = { graphId: workRef.graphId, kind: "page", rootUuid: page.uuid, pageName: page.name };
  assert.deepEqual(await f.focus.resolveStageSource({ ...target, title: "原来的名称" }), scope);
  assert.deepEqual(await f.focus.resolveStageSource({ ...target, workRef: { ...workRef, rootUuid: "body" } }), scope);
  assert.equal(await f.focus.resolveStageSource({ ...target, workRef: { ...workRef, rootUuid: "removed" } }), null);
  assert.equal(await f.focus.resolveStageSource({ ...target, workKey: "different" }), null);
  f.state.graph = { ...graph, url: "file:///other" };
  assert.equal(await f.focus.resolveStageSource(target), null);
});

test("an explicit block remains the destination when its first child is also writable", async t => {
  const f = fixture(); t.after(f.close);
  const root = { uuid: "branch", content: "这才是目标", page: { id: page.id }, children: [rows[2]!] };
  f.state.rows.push(root);
  const scope = { ...workRef, sourceKind: "block" as const, rootUuid: root.uuid };
  const result = await f.focus.navigateTarget({ ...target, workRef: scope });
  assert.equal(result.status, "edited");
  assert.deepEqual(f.events, ["route:branch", "edit:branch"]);
});

test("a routed journal add-line control survives Desktop's second paint without taking over from the writer", async () => {
  for (const userTookOver of [false, true]) {
    const f = fixture();
    try {
      const now = new Date();
      const day = now.getFullYear() * 10000 + (now.getMonth() + 1) * 100 + now.getDate();
      const journal = { ...page, "journal?": true, journalDay: day };
      Object.assign(f.editor, {
        getPage: async () => journal,
        getCurrentPage: async () => f.state.page.uuid === journal.uuid ? journal : initial,
      });
      const add = () => {
        const field = f.doc.createElement("div");
        field.className = "add-button-link-wrap"; field.tabIndex = 0;
        f.doc.querySelector("main")!.append(field);
        return field;
      };
      const frame = f.doc.createElement("iframe");
      frame.tabIndex = 0;
      frame.id = "task-copilot-vnext_iframe";
      f.doc.body.append(frame);
      frame.focus();
      assert.equal(f.doc.activeElement === frame, true);
      const pending = f.focus.navigateJournal(workRef.graphId, day, journal.uuid);
      await delay(35);
      const past = add();
      await delay(140);
      past.remove();
      const live = add();
      if (userTookOver) {
        f.doc.dispatchEvent(new f.host.KeyboardEvent("keydown", { key: "x" }) as unknown as Event);
        f.doc.querySelector<HTMLTextAreaElement>('main [blockid="body"] textarea')!.focus();
      }
      const result = await pending;
      assert.equal(f.doc.activeElement === live, !userTookOver);
      assert.equal(result.status, userTookOver ? "aborted" : "page-only");
      assert.deepEqual(f.events, ["route:" + page.name]);
    } finally { await f.close(); }
  }
});

test("a full journal offers the native new-line control instead of editing the last imported note", async t => {
  const f = fixture(); t.after(f.close);
  const now = new Date();
  const day = now.getFullYear() * 10000 + (now.getMonth() + 1) * 100 + now.getDate();
  const journal = { ...page, "journal?": true, journalDay: day };
  Object.assign(f.editor, {
    getPage: async () => journal,
    getCurrentPage: async () => f.state.page.uuid === journal.uuid ? journal : initial,
  });
  f.state.rows.push({ uuid: "managed", content: "**[想法]** 桥洞 （来自 栈桥演练）" });
  f.route(page.name);
  const add = f.doc.createElement("div");
  add.className = "add-button-link-wrap"; add.tabIndex = 0;
  f.doc.querySelector("main")!.append(add);
  add.addEventListener("click", () => f.events.push("create"));
  const res = await f.focus.navigateJournal(workRef.graphId, day, journal.uuid);
  assert.deepEqual(f.events, [], "opening the journal must not alter an existing row or insert a blank");
  assert.equal(f.doc.activeElement, add);
  assert.match(res.message ?? "", /Enter/u);
  add.remove();
  assert.equal((await f.focus.navigateJournal(workRef.graphId, day, journal.uuid)).status, "page-only");
  assert.deepEqual(f.events, []);
});

test("journal handoff verifies the day's native editor, skips metadata and never creates placeholder text", async t => {
  const f = fixture(); t.after(f.close);
  const now = new Date();
  const day = now.getFullYear() * 10000 + (now.getMonth() + 1) * 100 + now.getDate();
  const journal = { ...page, "journal?": true, journalDay: day };
  Object.assign(f.editor, {
    getPage: async () => journal,
    getCurrentPage: async () => f.state.page.uuid === journal.uuid ? journal : initial,
  });
  f.state.rows.push({ uuid: "blank", content: "" }, { uuid: "free", content: "自由随记" });
  const result = await f.focus.navigateJournal(workRef.graphId, day, journal.uuid);
  assert.equal(result.status, "edited");
  assert.deepEqual(f.events, ["route:" + page.name, "edit:blank"]);
  assert.equal(f.doc.activeElement?.closest(".ls-block")?.getAttribute("blockid"), "blank");
  assert.equal((await f.focus.navigateJournal(workRef.graphId, day - 1, journal.uuid)).status, "missing");
  assert.equal(f.events.length, 2);
});
