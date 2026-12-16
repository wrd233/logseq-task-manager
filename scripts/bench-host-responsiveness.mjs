// Run from either checkout: node --import tsx /candidate/scripts/bench-host-responsiveness.mjs [samples]
// Real controllers + synthetic SDK and DOM. No personal graph, Desktop IPC or compositor.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const samples = Number(process.argv[2] ?? 20);
assert(Number.isInteger(samples) && samples > 0);
const bridgeMs = 2;
const plugin = resolve("apps/logseq-plugin");
const source = path => import(pathToFileURL(resolve(plugin, "src", path)).href);
const { Window } = await import(pathToFileURL(createRequire(resolve(plugin, "package.json")).resolve("happy-dom")).href);
const { FocusAnchorController } = await source("features/stage/focus-anchor.ts");
const { FreeNotesController } = await source("features/stage/free-notes.ts");
const { NativeEditorHost } = await source("host/native-editor.ts");
const graph = { name: "bench", url: "file:///synthetic" };
const home = { id: 1, uuid: "11111111-1111-4111-a111-111111111111", name: "home" };
const page = { id: 2, uuid: "22222222-2222-4222-a222-222222222222", name: "target" };
const parent = { uuid: "33333333-3333-4333-a333-333333333333", content: "自由随记", parent: { id: home.id }, page: { id: home.id } };
const reference = { kind: "logseq", graphId: "bench:file:///synthetic", rootUuid: page.uuid, sourceKind: "page" };
const target = { title: page.name, workRef: reference, lastBlockUuid: "source" };
const note = "潮水未退，明早继续核对。";
const rows = Array.from({ length: 200 }, (_, i) => ({ uuid: i === 199 ? "source" : "line-" + i, content: note }));
const sum = counts => Object.values(counts).reduce((a, b) => a + b, 0);

async function run() {
  const win = new Window({ url: "http://localhost/#/page/home" });
  const doc = win.document;
  const main = doc.createElement("main");
  main.id = "main-content-container";
  doc.body.append(main);
  const previous = { logseq: globalThis.logseq, window: globalThis.window, document: globalThis.document };
  let counts = {}, mounted = home, heading = false, saved = 0, editing = false;
  const rpc = (method, fn) => async (...args) => {
    counts[method] = (counts[method] ?? 0) + 1;
    await delay(bridgeMs);
    return fn(...args);
  };
  const mount = () => {
    main.innerHTML = rows.map(r => '<div class="ls-block" blockid="' + r.uuid + '"><div class="block-main-container">' +
      (r.uuid === "source" ? '<div class="editor-wrapper block-editor"><textarea>' + note + "</textarea></div>" : note) + "</div></div>").join("");
    return main.querySelector("textarea");
  };
  let field = mount();
  Object.assign(globalThis, {
    document: doc, window: win,
    logseq: {
      App: {
        onCurrentGraphChanged: () => () => {}, registerCommandPalette: () => () => {},
        getCurrentGraph: rpc("graph", () => graph),
        pushState: rpc("route", (_, { name }) => {
          assert.equal(name, page.name);
          mounted = page;
          win.location.hash = "#/page/" + name;
          field = mount();
        }),
      },
      Editor: {
        getPage: rpc("page", id => id === page.uuid ? page : home),
        getCurrentPage: rpc("currentPage", () => mounted),
        getPageBlocksTree: rpc("tree", () => mounted === home && heading ? [...rows, parent] : rows),
        checkEditing: rpc("lease", () => editing),
        appendBlockInPage: rpc("parent", (name, title, options) => {
          assert([home.name, home.uuid].includes(name));
          assert.equal(title, parent.content);
          assert.equal(options.focus, false);
          assert.equal(heading, false);
          heading = true;
          return parent;
        }),
        insertBlock: rpc("child", (id, content, options) => {
          assert(heading && id === parent.uuid && content === note);
          assert.equal(options.focus, false);
          saved++;
          return { uuid: options.customUUID, content };
        }),
        editBlock: rpc("edit", (id, options) => {
          assert.equal(id, "source");
          field.focus();
          field.setSelectionRange(options?.pos ?? 3, options?.pos ?? 3);
          editing = id;
        }),
      },
    },
  });
  const errors = [];
  const anchor = new FocusAnchorController(doc);
  const blind = new FreeNotesController(anchor, error => errors.push(error));
  const native = new NativeEditorHost(() => {});
  const key = (el, key, ctrlKey = false) => el.dispatchEvent(new win.KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true }));
  const result = {};
  const now = () => performance.now();
  let focused;
  doc.addEventListener("focusin", event => { if (event.target === field) focused = now(); });
  try {
    blind.start();
    for (const name of ["first", "existing"]) {
      counts = {};
      field.focus();
      field.setSelectionRange(4, 4);
      const began = now();
      key(field, ".", true);
      const input = doc.activeElement;
      assert(input.closest(".tc-free-blind"));
      const open = now() - began;
      input.value = note;
      input.dispatchEvent(new win.Event("input", { bubbles: true }));
      focused = undefined;
      const submitted = now();
      key(input, "Enter");
      while (input.isConnected && !errors.length && now() - submitted < 2000) await delay(1);
      assert.deepEqual(errors, []);
      assert(!input.isConnected && doc.activeElement === field && focused !== undefined);
      assert.equal(field.selectionStart, 4);
      assert.equal(saved, name === "first" ? 1 : 2);
      result[name] = { open, caret: focused - submitted, ack: now() - submitted, ipc: sum(counts), counts };
      // Include a late first-parent paint guard, but not in acknowledgement latency.
      if (name === "first") await delay(90);
    }
    await blind.dispose();
    for (const name of ["routed", "same", "native"]) {
      counts = {};
      field.blur();
      if (name === "native") {
        editing = false;
        mounted = home;
        win.location.hash = "#/page/home";
        main.replaceChildren();
      }
      focused = undefined;
      const started = now();
      if (name === "native") await native.open("source", page.name, () => true, async () => true, true);
      else assert.equal((await anchor.navigateTarget(target, { uuid: "source", start: 3 })).status, "edited");
      assert(focused !== undefined && doc.activeElement === field && field.selectionStart === 3);
      result[name] = { caret: focused - started, confirmed: now() - started, ipc: sum(counts), counts };
    }
    return result;
  } finally {
    native.dispose();
    await blind.dispose();
    anchor.dispose();
    Object.assign(globalThis, previous);
    await win.close();
  }
}

const cold = await run();
const measured = [];
for (let i = 0; i < samples; i++) measured.push(await run());
const summary = {};
for (const name of Object.keys(cold)) {
  summary[name] = {};
  for (const metric of Object.keys(cold[name]).filter(k => k !== "counts")) {
    const values = measured.map(s => s[name][metric]).sort((a, b) => a - b);
    const p = q => Number(values[Math.ceil(samples * q) - 1].toFixed(2));
    summary[name][metric] = { p50: p(0.5), p95: p(0.95) };
  }
}
process.stdout.write(JSON.stringify({
  model: "synthetic desktop SDK (fixed delay per call), real controllers, happy-dom; ms, no compositor",
  node: process.version, samples, bridgeMs, rows: rows.length, cold, summary, measured,
}, null, 2) + "\n");
