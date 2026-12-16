import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { Window } from "happy-dom";
import {
  createReflectionView, reflectToday, type ReflectionAction, type ReflectionSnapshot,
} from "@task-copilot/stage-runtime";

const day = "2026-12-16";
const nextDay = "2026-12-17";
const journal = (date = day, graphId = "G"): ReflectionSnapshot => reflectToday({
  date, graphId, journal: { graphId, blocks: [{ blockUuid: "row", text: "这是参考，不应进正文" }] },
});

function fixture() {
  const win = new Window({ url: "http://localhost/" });
  const doc = win.document as unknown as Document;
  const drafts = new Map<string, string>();
  const dates: string[] = [];
  const posts: ReflectionAction[] = [];
  const targets: unknown[] = [];
  const state = {
    send: async (action: ReflectionAction): Promise<boolean | { pending: boolean }> => Boolean(action.type),
    read: async () => [{ blockUuid: "free", text: "<原话> 需要核对", title: "切换", at: Date.parse(day + "T13:00:00") }],
  };
  const mount = () => {
    const view = createReflectionView(doc, {
      drafts, onDateChange: (date: string) => { dates.push(date); },
      dispatch: async (action) => { posts.push(action); return state.send(action); },
      readProjectFreeNotes: () => state.read(),
      onOpen: async (target) => { targets.push(target); },
    });
    doc.body.replaceChildren(view.element);
    return view;
  };
  const view = mount();
  view.update(journal());
  const field = () => doc.querySelector<HTMLTextAreaElement>(".tcs-reflection-editor")!;
  const emit = (type: string) => field().dispatchEvent(new win.Event(type, { bubbles: true }) as unknown as Event);
  const type = (value: string) => { field().value = value; emit("input"); };
  const submit = () => doc.querySelector<HTMLFormElement>("[data-rf-note]")!
    .dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
  const click = (selector: string) => doc.querySelector<HTMLButtonElement>(selector)!.click();
  const receipt = () => doc.querySelector("[data-rf-receipt]")?.textContent ?? "";
  return { doc, dates, posts, targets, state, mount, view, field, emit, type, submit, click, receipt, dispose: () => win.close() };
}

test("23:59 open, 00:05 edit, failed retry and graph switching keep exactly the original Journal date and text", async () => {
  const f = fixture();
  try {
    f.view.update(journal(nextDay));
    f.type("   ");
    f.submit();
    assert.equal(f.posts.length, 0);
    const text = "  先留两行。\n\n第二行  ";
    f.type(text);
    f.state.send = async () => { throw new Error("离线"); };
    f.submit(); f.submit();
    await delay(0);
    const first = f.posts[0];
    assert.ok(first?.type === "save-evening-note");
    assert.equal(first.date, day);
    assert.equal(first.graphId, "G");
    assert.equal(first.text, text);
    assert.equal(f.posts.length, 1);
    assert.equal(f.field().value, text);
    assert.match(f.receipt(), /未能确认写入/);
    f.view.update(journal(nextDay, "other"));
    assert.equal(f.field().value, "");
    f.submit();
    assert.equal(f.posts.length, 1);
    f.view.update(journal(nextDay));
    assert.equal(f.field().value, text);
    const restored = f.mount();
    restored.update(journal(nextDay), true);
    assert.equal(f.field().value, text);
    assert.equal(f.dates.at(-1), day);
    f.state.send = async () => true;
    f.submit();
    await delay(0);
    assert.deepEqual(f.posts, [first, first]);
    assert.equal(f.field().value, "");
    assert.match(f.receipt(), /12\s*月\s*16\s*日/);
    assert.doesNotMatch(f.receipt(), /今天/);
    const blank = f.mount();
    blank.update(journal(nextDay), true);
    assert.equal(f.dates.at(-1), nextDay);
    assert.equal(f.field().value, "");
  } finally { await f.dispose(); }
});

test("writing is blank until asked, IME is uninterrupted, no trace/question/AI text is ever dispatched", async () => {
  const f = fixture();
  try {
    assert.equal(f.doc.querySelector("[data-rf-trace]"), null);
    assert.equal(f.doc.querySelector("[data-rf-idea]"), null);
    f.click("[data-rf-reveal]");
    await delay(0);
    f.click('[data-rf-follow="project:free"]');
    assert.equal(f.field().value, "");
    assert.equal(f.doc.activeElement, f.field());
    assert.equal(f.doc.querySelector("aside")?.hidden, true, "drop the list behind the one reference");
    assert.match(f.doc.querySelector("[data-rf-companion]")?.textContent ?? "", /<原话>/);
    f.click("[data-rf-ask]");
    f.emit("compositionstart");
    f.type("自己的");
    f.submit();
    f.view.update({ ...journal(), traces: [] });
    assert.equal(f.posts.length, 0);
    assert.equal(f.doc.activeElement, f.field());
    f.emit("compositionend");
    f.type("自己的手记");
    f.click('[data-rf-open="project:free"]');
    assert.equal(f.targets.length, 1);
    f.submit();
    await delay(0);
    assert.deepEqual(f.posts.map((e) => e.text), ["自己的手记"]);
    assert.equal(f.doc.querySelector<HTMLElement>("[data-rf-question]")?.hidden, true);
    assert.equal(f.doc.querySelector<HTMLElement>("[data-rf-companion]")?.hidden, true);
  } finally { await f.dispose(); }
});

test("pending is not saved and a delayed reply cannot clear later typing", async () => {
  const f = fixture();
  try {
    f.state.send = async (action) => {
      if (action.type === "save-evening-note") f.view.update({ ...journal(), pendingNoteIds: [action.requestId] });
      return true;
    };
    f.type("先排队");
    f.submit();
    await delay(0);
    assert.match(f.receipt(), /等待|待写入/);
    assert.doesNotMatch(f.receipt(), /已存|已写入/);
    assert.equal(f.field().value, "先排队");
    f.submit();
    assert.equal(f.posts.length, 1);
    f.view.update(journal());
    assert.equal(f.field().value, "先排队", "an empty pending list is not evidence of persistence");
    const queued = f.posts[0];
    assert.ok(queued?.type === "save-evening-note");
    f.view.update({ ...journal(), acknowledgedNoteIds: [queued.requestId] });
    assert.equal(f.field().value, "");
    let finish!: (value: boolean) => void;
    f.state.send = () => new Promise((resolve) => { finish = resolve; });
    f.type("写了一句");
    f.submit();
    await delay(0);
    f.type("还在继续写");
    finish(true);
    await delay(0);
    assert.equal(f.field().value, "还在继续写");
    assert.doesNotMatch(f.receipt(), /已存|已写入/);
  } finally { await f.dispose(); }
});

test("a late private project note does not reappear in the next graph; no automatic wrong-graph post", async () => {
  const f = fixture();
  try {
    let finish!: (rows: Awaited<ReturnType<typeof f.state.read>>) => void;
    f.state.read = () => new Promise((resolve) => { finish = resolve; });
    f.click("[data-rf-reveal]");
    await delay(0);
    f.view.update(journal(day, "other"));
    finish([{ blockUuid: "late", text: "别的图谱不可见", title: "旧项目", at: Date.parse(day + "T15:59") }]);
    await delay(0);
    assert.doesNotMatch(f.doc.body.textContent ?? "", /别的图谱不可见/);
    f.type("切图谱之后");
    f.submit();
    assert.equal(f.posts.length, 0);
  } finally { await f.dispose(); }
});

test("when the user leaves the paper while saving, the transport result still distinguishes pending from written", async () => {
  const f = fixture();
  try {
    f.type("等原页确认");
    f.state.send = async () => ({ pending: true });
    f.submit();
    await delay(0);
    assert.equal(f.field().value, "等原页确认");
    assert.match(f.receipt(), /等待/);
    const note = f.posts[0];
    assert.ok(note?.type === "save-evening-note");
    f.view.update({ ...journal(nextDay), acknowledgedNoteIds: ["other"] });
    assert.equal(f.field().value, "等原页确认");
    f.view.update({ ...journal(nextDay), acknowledgedNoteIds: [note.requestId] });
    assert.equal(f.field().value, "");
    assert.match(f.receipt(), /12月16日/);
  } finally { await f.dispose(); }
});

test("the final characters of a composition stay with the graph where input began", async () => {
  const f = fixture();
  try {
    f.field().focus();
    f.emit("compositionstart");
    f.type("暂存中");
    f.view.update(journal(day, "other"));
    f.type("暂存中文输入");
    f.emit("compositionend");
    assert.equal(f.posts.length, 0);
    assert.equal(f.field().value, "");
    f.view.update(journal());
    assert.equal(f.field().value, "暂存中文输入");
  } finally { await f.dispose(); }
});

test("a busy day shows five references first, keeps a project note in sight and never drops older originals", async () => {
  const f = fixture();
  try {
    const at = Date.parse(day + "T13:00:00");
    f.state.read = async () => Array.from({ length: 32 }, (_, i) =>
      ({ blockUuid: "p" + i, text: "切换步骤 " + i, title: "栈桥", at: at - i * 1000 }));
    const snapshot = reflectToday({
      date: day, graphId: "G", journal: { graphId: "G", blocks: Array.from({ length: 8 }, (_, i) =>
        ({ blockUuid: "j" + i, text: "下午补记 " + i, at: at + 1000 * (i + 1) })) },
    });
    f.view.update(snapshot);
    f.type("留在手记里的原话");
    f.click("[data-rf-reveal]");
    await delay(0);
    const mounted = () => Array.from(f.doc.querySelectorAll<HTMLElement>("[data-rf-trace]"), row => row.dataset.rfTrace);
    assert.deepEqual(mounted(), ["journal:j7", "journal:j6", "journal:j5", "journal:j4", "project:p0"]);
    f.click("[data-rf-more]");
    f.view.update(snapshot);
    assert.equal(mounted().length, 17);
    f.view.update(journal(nextDay));
    f.click("[data-rf-more]");
    assert.equal(mounted().length, 29);
    f.click("[data-rf-more]");
    assert.equal(new Set(mounted()).size, 40);
    assert.equal(f.doc.querySelector("[data-rf-more]"), null);
    f.click('[data-rf-follow="project:p31"]');
    assert.equal(f.field().value, "留在手记里的原话");
    assert.equal(f.dates.at(-1), day);
    f.click('[data-rf-open="project:p31"]');
    assert.deepEqual(f.targets, [{
      title: "切换步骤 31", workRef: { graphId: "G", rootUuid: "p31", kind: "logseq", sourceKind: "block" },
    }]);
    assert.equal(f.posts.length, 0);
  } finally { await f.dispose(); }
});
