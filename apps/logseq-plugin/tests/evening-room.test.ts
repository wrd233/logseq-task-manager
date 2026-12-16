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
    open: (): void | Promise<void> => undefined,
    send: async (action: ReflectionAction): Promise<boolean | { pending: boolean }> => Boolean(action.type),
    read: async () => [{ blockUuid: "free", text: "<原话> 需要核对", title: "切换", at: Date.parse(day + "T13:00:00") }],
  };
  const mount = () => {
    const view = createReflectionView(doc, {
      drafts, onDateChange: (date: string) => { dates.push(date); },
      dispatch: async (action) => { posts.push(action); return state.send(action); },
      readProjectFreeNotes: () => state.read(),
      onOpen: (target) => { targets.push(target); return state.open(); },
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
  return { win, doc, dates, posts, targets, state, mount, view, field, emit, type, submit, click, receipt, dispose: () => win.close() };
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

test("evening desk opens to a blank paper; keyboard browsing and a pinned original leave the exact selection and text alone", async () => {
  const f = fixture();
  try {
    const margin = f.doc.querySelector<HTMLElement>("[data-closure-overview]")!;
    const paper = f.doc.querySelector<HTMLElement>("[data-closure-focus]")!;
    const editor = f.field();
    assert.equal(paper.querySelector("textarea"), editor);
    assert.equal(margin.querySelector("textarea"), null);
    assert.equal(editor.placeholder, "");
    assert.match(paper.textContent ?? "", /手记正文/);
    assert.match(margin.textContent ?? "", /今日脚印与项目随记.*日记 1.*正在养的想法/s);
    const original = "<img> 真实参考，不要抄进日记。\n".repeat(8);
    let reads = 0;
    f.state.read = async () => {
      reads++;
      return [{ blockUuid: "note", text: original, title: "灯下", at: Date.parse(day + "T14:01:00") }];
    };
    const text = "  自己写的。\n\n还没决定。  ";
    f.type(text);
    editor.focus();
    editor.setSelectionRange(3, 6);
    f.view.update(journal(), true);
    assert.equal(f.field(), editor);
    assert.equal(reads, 0);
    const toggle = margin.querySelector<HTMLButtonElement>("[data-rf-reveal]")!;
    toggle.focus();
    toggle.click();
    await delay(0);
    assert.equal(reads, 1);
    assert.match(margin.querySelector("[data-rf-count]")!.textContent!, /项目随记 1/);
    const move = (key: string) => f.doc.activeElement?.dispatchEvent(
      new f.win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }) as unknown as Event,
    );
    const selected = () => (f.doc.activeElement as HTMLElement).dataset.rfFollow;
    move("ArrowDown");
    assert.equal(selected(), "project:note");
    move("ArrowDown");
    assert.equal(selected(), "journal:row");
    move("ArrowUp");
    assert.equal(selected(), "project:note");
    f.click('[data-rf-toggle-original="project:note"]');
    assert.equal(f.view.back(), true);
    assert.equal(margin.querySelector<HTMLElement>("aside")!.hidden, false);
    assert.equal(margin.querySelector<HTMLElement>("[data-rf-original]")!.hidden, true);
    f.click('[data-rf-follow="project:note"]');
    assert.equal(f.doc.activeElement, editor);
    assert.deepEqual([editor.selectionStart, editor.selectionEnd], [3, 6]);
    assert.equal(margin.querySelector("blockquote")!.textContent, original);
    assert.equal(margin.querySelector("img"), null);
    assert.equal(paper.textContent?.includes("真实参考"), false);
    f.click("[data-rf-ask]");
    f.submit();
    await delay(0);
    assert.deepEqual(f.posts.map(row => row.text), [text]);
    assert.equal(f.view.hasDraft(), false);
    assert.match(margin.querySelector("[data-rf-count]")!.textContent!, /日记 1/);
  } finally { await f.dispose(); }
});

test("back peels off one reading layer and soft return preserves the exact paper, selection, reference and scroll", async () => {
  const f = fixture();
  try {
    f.type("半句话");
    f.click("[data-rf-reveal]");
    await delay(0);
    f.click('[data-rf-follow="journal:row"]');
    f.click("[data-rf-reveal]");
    await delay(0);
    const margin = f.doc.querySelector<HTMLElement>("[data-closure-overview]")!;
    margin.scrollTop = 79;
    f.field().setSelectionRange(1, 1);
    f.view.element.remove();
    f.doc.body.append(f.view.element);
    f.view.update(journal(), true);
    assert.equal(f.field().selectionStart, 1);
    assert.equal(f.field().value, "半句话");
    assert.equal(margin.scrollTop, 79);
    assert.equal(margin.querySelector('[data-rf-follow="journal:row"]')!.getAttribute("aria-pressed"), "true");
    assert.equal(f.view.back(), true);
    assert.equal(margin.querySelector<HTMLElement>("aside")!.hidden, true);
    assert.equal(margin.querySelector<HTMLElement>("[data-rf-companion]")!.hidden, false);
    assert.equal(f.view.back(), false);
    assert.equal(f.view.hasDraft(), true);
    assert.equal(f.posts.length, 0);
  } finally { await f.dispose(); }
});

test("idea drafts survive folding and reopening per graph, preserve retry identity and never leak into the Journal", async () => {
  const f = fixture();
  try {
    const field = () => f.doc.querySelector<HTMLInputElement>('[data-rf-idea=""] input')!;
    const idea = (s: string) => {
      field().value = s;
      field().dispatchEvent(new f.win.Event("input", { bubbles: true }) as unknown as Event);
    };
    f.click("[data-rf-show-ideas]");
    idea('一条独立的想法 "过桥"');
    assert.equal(f.view.hasDraft(), true, "even without a Journal draft");
    assert.equal(f.view.back(), true);
    assert.equal(f.view.back(), false);
    f.type("只写入日记这一句。");
    const blank = f.mount();
    blank.update(journal(day, "G2"), true);
    f.click("[data-rf-show-ideas]");
    assert.equal(field().value, "");
    assert.equal(f.field().value, "");
    assert.equal(blank.hasDraft(), false);
    const restored = f.mount();
    restored.update(journal(), true);
    f.click("[data-rf-show-ideas]");
    assert.equal(field().value, '一条独立的想法 "过桥"');
    assert.equal(f.field().value, "只写入日记这一句。");
    assert.equal(f.posts.length, 0);
    f.state.send = async () => false;
    f.click('[data-rf-idea=""] button');
    await delay(0);
    assert.equal(field().value, '一条独立的想法 "过桥"');
    let finish!: (ok: boolean) => void;
    f.state.send = () => new Promise(resolve => { finish = resolve; });
    f.click('[data-rf-idea=""] button');
    f.click('[data-rf-idea=""] button');
    await delay(0);
    assert.equal(f.posts.length, 2);
    assert.equal(f.posts[0]?.type, "append-idea-note");
    assert.deepEqual(f.posts[1], f.posts[0]);
    idea("后写的想法不能被清掉");
    finish(true);
    await delay(0);
    assert.equal(field().value, "后写的想法不能被清掉");
    f.state.send = async () => true;
    f.submit();
    await delay(0);
    assert.equal(f.posts[2]?.type, "save-evening-note");
    assert.equal(f.posts[2]?.text, "只写入日记这一句。");
    assert.equal(restored.hasDraft(), true);
    const again = f.mount();
    again.update(journal(), true);
    f.click("[data-rf-show-ideas]");
    assert.equal(field().value, "后写的想法不能被清掉");
    assert.equal(f.field().value, "");
  } finally { await f.dispose(); }
});

test("reading a project is not an empty result, and an unavailable source cannot claim there were no traces", async () => {
  const f = fixture();
  try {
    f.view.update(reflectToday({ date: day, graphId: "G", journal: { graphId: "G", blocks: [] } }));
    const margin = f.doc.querySelector<HTMLElement>("[data-closure-overview]")!;
    f.state.read = async () => { throw new Error("not connected"); };
    f.click("[data-rf-reveal]");
    assert.doesNotMatch(margin.textContent!, /没有留下脚印|项目随记 0/);
    await delay(0);
    assert.match(margin.textContent!, /暂时读不到/);
    assert.doesNotMatch(margin.textContent!, /没有留下脚印|项目随记 0/);
    f.state.read = async () => [];
    f.click("[data-rf-project-retry]");
    await delay(0);
    assert.match(margin.textContent!, /没有留下脚印/);
    assert.match(margin.textContent!, /项目随记 0/);
    assert.equal(f.posts.length, 0);
  } finally { await f.dispose(); }
});

test("IME inside an idea keeps the original draft during refresh; no unbound post and no ambiguous new-year Journal destination", async () => {
  const f = fixture();
  try {
    const view = f.mount();
    view.update(journal("2026-12-31"), true);
    f.type("岁末");
    f.click("[data-rf-show-ideas]");
    const field = f.doc.querySelector<HTMLInputElement>('[data-rf-idea=""] input')!;
    field.focus();
    const compose = (type: string) => field.dispatchEvent(new f.win.Event(type, { bubbles: true }) as unknown as Event);
    compose("compositionstart");
    field.value = "草稿";
    compose("input");
    view.update(journal("2027-01-01"));
    field.dispatchEvent(new f.win.KeyboardEvent("keydown", { bubbles: true, key: "Enter" }) as unknown as Event);
    assert.equal(view.back(), true);
    assert.equal(f.doc.activeElement, field);
    field.value = "草稿已补全";
    compose("compositionend");
    assert.equal(f.posts.length, 0);
    assert.match(f.doc.querySelector(".tcs-rf-save-btn")!.textContent!, /2026年12月31日/);
    view.back();
    f.click("[data-rf-show-ideas]");
    assert.equal(f.doc.querySelector<HTMLInputElement>('[data-rf-idea=""] input')!.value, "草稿已补全");
    const unbound = f.mount();
    unbound.update(reflectToday({ date: day }), true);
    f.click("[data-rf-show-ideas]");
    const other = f.doc.querySelector<HTMLInputElement>('[data-rf-idea=""] input')!;
    other.value = "没有图谱，不应自动落盘";
    f.click('[data-rf-idea=""] button');
    await delay(0);
    assert.equal(f.posts.length, 0);
    assert.equal(other.value, "没有图谱，不应自动落盘");
  } finally { await f.dispose(); }
});

test("an unavailable original leaves both the draft and project retry available; a late lookup cannot blame a different reference", async () => {
  const f = fixture();
  try {
    f.type("仍在写");
    f.state.open = () => { throw new Error("missing"); };
    f.state.read = async () => { throw new Error("not connected"); };
    f.click("[data-rf-reveal]");
    await delay(0);
    f.click('[data-rf-trace] [data-rf-open="journal:row"]');
    assert.match(f.doc.querySelector("[data-rf-link-status]")!.textContent!, /找不到原记录/);
    assert.ok(f.doc.querySelector("[data-rf-project-retry]"));
    f.state.read = async () => [{ blockUuid: "p", text: "浮桥", title: "图志", at: Date.parse(day + "T16:30:00") }];
    f.click("[data-rf-project-retry]");
    await delay(0);
    f.click('[data-rf-follow="project:p"]');
    let fail!: () => void;
    f.state.open = () => new Promise<void>((_resolve, reject) => { fail = () => reject(new Error("stale")); });
    f.click("[data-rf-source]");
    f.click("[data-rf-reveal]");
    f.click('[data-rf-follow="journal:row"]');
    fail();
    await delay(0);
    assert.equal(f.doc.querySelector("[data-rf-open-status]")!.textContent, "");
    assert.equal(f.field().value, "仍在写");
    assert.equal(f.posts.length, 0);
  } finally { await f.dispose(); }
});
