#!/usr/bin/env node
/* global Buffer, Response, performance, setInterval, clearInterval, structuredClone, document, window, MutationObserver, requestAnimationFrame, setTimeout, clearTimeout */
/**
 * From either clean checkout with its original lock installed:
 * node --import tsx /path/to/scripts/bench-warm-room-latency.mjs catalog [totalPages=2500] [rounds=3]
 * PW_PATH=/path/to/playwright CHROME=/path/to/chromium node --import tsx /path/to/scripts/bench-warm-room-latency.mjs overlay [samples=20] [works=30]
 * The bridge emulates SDK round trips, not Electron CPU or IPC throughput.
 * Use 3500 for 2,500 non-journal files plus 1,000 journal files.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as wait } from "node:timers/promises";
import { URL, pathToFileURL } from "node:url";

const cwd = process.cwd();
const fromRepo = createRequire(join(cwd, "package.json"));
const plugin = (path) => import(pathToFileURL(join(cwd, "apps/logseq-plugin", path)).href);
const round = n => Number(n.toFixed(2));
const integer = (arg, fallback, min) => {
  const n = Number(arg ?? fallback);
  assert.ok(Number.isSafeInteger(n) && n >= min && n <= 10000, "invalid benchmark size");
  return n;
};
const summary = samples => {
  const sorted = samples.slice().sort((a, b) => a - b);
  const p = q => round(sorted[Math.ceil(q * sorted.length) - 1]);
  return { n: sorted.length, p50: p(.5), p95: p(.95), max: p(1) };
};
const id = i => "00000000-0000-4000-8000-" + i.toString().padStart(12, "0");
const journals = 1000, groups = 50, siblings = 10;

async function corpus(dir, total) {
  const pages = [], blocks = [], parents = new Map(), recent = [], files = [];
  // Both the SDK view and actual temporary Markdown files come from these records.
  const add = (folder, title, body) => files.push([join(dir, folder, title + ".md"), body]);
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  for (let i = 0; i < total - journals; i++) {
    const page = { id: i + 1, uuid: id(i + 1), name: "压测页" + i, updatedAt: 1780000000000 + i,
      properties: i < groups ? { tags: ["project"], areas: ["工作"], state: "active" } : {} };
    pages.push(page);
    if (i >= groups) {
      add("pages", page.name, "- 自由随记 " + i + "\n");
      continue;
    }
    const parts = ["tags:: project", "areas:: [[工作]]", "state:: active", ""];
    let parent = page;
    for (const label of ["计划", "待办"]) {
      const key = 20000 + parents.size;
      const row = { id: key, uuid: id(key), content: label + i, parent: { id: parent.id }, page: { id: page.id } };
      parents.set(key, row);
      parts.push((parent === page ? "" : "\t") + "- " + row.content);
      parent = row;
    }
    for (let n = 0; n < siblings; n++) {
      const key = 30000 + blocks.length;
      const row = { id: key, uuid: id(key), content: "[事务] 核对 " + i + " / " + n, "updated-at": page.updatedAt,
        page: { id: page.id, name: page.name }, parent: { id: parent.id, uuid: parent.uuid } };
      blocks.push(row);
      parts.push("\t\t- " + row.content, "\t\t  id:: " + row.uuid);
    }
    add("pages", page.name, parts.join("\n") + "\n");
  }
  for (let i = 0; i < journals; i++) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    const iso = [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
    const key = 10001 + i;
    const page = { id: key, uuid: id(key), name: iso, "journal?": true, journalDay: Number(iso.replaceAll("-", "")) };
    pages.push(page);
    const b = { uuid: id(key + 30000), page, content: "TODO 回访 [[压测页0]] " + i, "updated-at": d.getTime() };
    if (i <= 30) recent.push(b);
    add("journals", iso.replaceAll("-", "_"), "- " + b.content + "\n  id:: " + b.uuid + "\n");
  }
  await Promise.all(["pages", "journals"].map(name => mkdir(join(dir, name))));
  for (let n = 0; n < files.length; n += 32) {
    await Promise.all(files.slice(n, n + 32).map(([path, body]) => writeFile(path, body)));
  }
  assert.equal((await readdir(join(dir, "pages"))).length, total - journals);
  assert.equal((await readdir(join(dir, "journals"))).length, journals);
  return { pages, blocks, parents, recent };
}

async function catalogRun(dir, graph) {
  const { contentFixture } = await plugin("tests/fixtures/content-writeback.ts");
  const { installCatalogPublisher } = await plugin("src/features/agent-workspace/catalog-publisher.ts");
  const { installWorkspaceContext } = await plugin("src/features/workspace-context/install.ts");
  const directories = "src/features/agent-workspace/catalog-directories.ts";
  const entry = await readFile(join(cwd, "apps/logseq-plugin/src/index.ts"), "utf8");
  const filter = entry.includes("catalogDirectoryCandidate(workspace.service.registry)")
    ? (await plugin(directories)).catalogDirectoryCandidate : null;
  const f = await contentFixture(), sdk = globalThis.logseq;
  const { pages, blocks, parents, recent } = graph;
  const savedFetch = globalThis.fetch;
  const wall = Date.now;
  // Advance the publisher's wall clock, not the monotonic timing source.
  const wallStart = new Date(); wallStart.setHours(10, 0, 0, 0);
  let offset = 0;
  Date.now = () => wallStart.getTime() + offset;
  const changed = structuredClone(blocks);
  let publish, listener, heartbeat, metrics, active = 0, last = 0, tally = 0;
  const errors = [];
  const dispatcher = async (kind, read) => {
    metrics.calls[kind] = (metrics.calls[kind] ?? 0) + 1;
    metrics.inFlightPeak = Math.max(++active, metrics.inFlightPeak);
    try {
      await wait(1);
      return structuredClone(await read());
    } finally { active--; last = performance.now(); }
  };
  const original = new Map();
  // Match index.ts: resolve through the real empty binding registry, never
  // substitute an always-false function for a directory authorization check.
  const workspace = installWorkspaceContext(async () => { throw Error("unexpected material read"); });
  const directoryCandidate = filter?.(workspace.service.registry);
  const info = { name: "合成库", path: dir, url: "file" };
  const descriptorPath = join(dir, "workspace-plugin.json");
  const descriptor = JSON.stringify({ schemaVersion: 1, instanceId: "tc-bench-isolated", baseUrl: "http://127.0.0.1:49999",
    token: "t".repeat(64), pluginToken: "p".repeat(64) });
  sdk.settings = { agentWorkspaceDescriptor: descriptorPath };
  sdk.App.getCurrentGraph = () => dispatcher("graph", () => info);
  sdk.App.checkCurrentIsDbGraph = () => dispatcher("graphMode", () => false);
  sdk.FileStorage = {
    getItem: key => dispatcher("storageRead", () => original.get(key) ?? null),
    setItem: (key, body) => dispatcher("storageWrite", () => { original.set(key, body); }),
  };
  f.browser.apis = { doAction: args => dispatcher("descriptor", () => {
    assert.deepEqual(args, ["readFile", descriptorPath]);
    return descriptor;
  }) };
  sdk.Editor.getAllPages = () => dispatcher("allPages", () => pages);
  sdk.Editor.getPage = key => dispatcher("onePage", () => pages.find(p => p.uuid === key || p.id === key || p.name === key) ?? null);
  sdk.Editor.getBlock = key => dispatcher("getBlock", () => parents.get(key) ?? changed.find(b => b.uuid === key || b.id === key) ?? null);
  sdk.DB.onChanged = fn => { listener = fn; return () => { listener = undefined; }; };
  sdk.DB.datascriptQuery = (query, ids) => {
    if (query.includes(":in $ [?b ...]")) {
      return dispatcher("parentBatch", () => ids.map(key => parents.get(key)).filter(Boolean).map(row => [row]));
    }
    if (query.includes(":block/journal-day")) return dispatcher("journal", () => recent.map(row => [row]));
    if (query.includes(":in $ [?p ...]")) {
      return dispatcher("markedOnPages", () => changed.filter(row => ids.includes(row.page.id)).map(row => [row]));
    }
    if (query.includes("clojure.string/includes?")) return dispatcher("marked", () => changed.map(row => [row]));
    errors.push("Unsupported query: " + query);
    throw Error(errors.at(-1));
  };
  const realInterval = f.browser.setInterval.bind(f.browser);
  f.browser.setInterval = (fn, delay, ...args) => {
    if (delay === 300000) heartbeat = fn;
    return realInterval(fn, delay, ...args);
  };
  const receive = async (url, init) => {
    const route = String(url).split("/plugin/")[1];
    if (route === "stage/pending-captures/wait") {
      return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(Error("disposed")), { once: true }));
    }
    last = performance.now();
    metrics.posts.push(route);
    metrics.postBytes += Buffer.byteLength(init.body);
    const body = JSON.parse(init.body);
    if (route === "catalog") {
      metrics.works = body.works.length;
      const rows = body.works.map(w => [w.workRef.rootUuid, w.location, w.title]).sort((a, b) => a[0].localeCompare(b[0]));
      metrics.digest = createHash("sha256").update(JSON.stringify(rows)).digest("hex");
      assert.equal(rows.length, (siblings + 1) * groups);
      assert.equal(new Set(rows.map(row => row[0])).size, rows.length);
      assert.equal(rows.filter(r => r[1].includes("计划") && r[1].includes("待办")).length, groups * siblings);
      if (changed[0].content.includes("已改")) assert.ok(rows.some(r => r[2].includes("已改")));
    }
    if (route === "stage/journal-signals") metrics.signals = body.signals.length;
    return new Response('{"value":{"pendingCaptures":0}}', { status: 200 });
  };
  globalThis.fetch = (url, init) => receive(url, init).catch(error => {
    if (!init.signal?.aborted) errors.push(error.message);
    throw error;
  });
  // The idle fence is outside the measured time; elapsed stops at the last
  // observed SDK/POST boundary. No fast-path completion hook in application code.
  async function phase(begin) {
    metrics = { calls: {}, inFlightPeak: 0, posts: [], postBytes: 0 };
    tally = 0;
    const start = last = performance.now();
    let tick = start; const gaps = [];
    const pulse = setInterval(() => {
      const t = performance.now();
      gaps.push([tick, t - tick]);
      tick = t;
    }, 1);
    try {
      begin();
      do {
        await wait(6);
        if (performance.now() - start > 30000) throw Error("catalog did not settle");
      } while (active || performance.now() - last < 240);
      assert.deepEqual(errors, []);
      const pulseGaps = gaps.filter(([at]) => at < last).map(([, gap]) => gap);
      const worst = pulseGaps.reduce((max, gap) => Math.max(max, gap), 0);
      return { ...metrics, sdkCalls: Object.values(metrics.calls).reduce((a, b) => a + b, 0),
        directories: tally, elapsedMs: round(last - start), maxTimerGapMs: round(worst),
        timerGapsOver16ms: pulseGaps.filter(gap => gap > 16).length, timerGapsOver50ms: pulseGaps.filter(gap => gap > 50).length };
    } finally { clearInterval(pulse); }
  }
  try {
    const cold = await phase(() => {
      publish = installCatalogPublisher(async () => [], async scope => {
        tally++;
        return (await workspace.api.resolve(scope))?.directory;
      },
        { immediateDebounceMs: 0, debounceMs: 0, cooldownMs: 0, heartbeatMs: 300000, directoryCandidate, onError: e => errors.push(String(e)) });
    });
    assert.ok(cold.signals >= 29 && cold.signals <= 31, JSON.stringify(cold));
    assert.equal(cold.works, (siblings + 1) * groups);
    assert.equal(typeof heartbeat, "function");
    const idle = await phase(() => { offset += 300000; heartbeat(); });
    assert.equal(idle.posts.length, 0, JSON.stringify(idle));
    const typing = await phase(() => {
      for (let i = 0; i < 40; i++) listener({ blocks: [{ uuid: id(70000), content: "随记" + i, page: { id: 100 } }] });
    });
    assert.equal(typing.posts.length, 0);
    const oneEdit = await phase(() => {
      changed[0].content += " 已改";
      changed[0]["updated-at"]++;
      listener({ blocks: [structuredClone(changed[0])] });
    });
    assert.deepEqual(oneEdit.posts, ["catalog"], JSON.stringify(oneEdit));
    assert.notEqual(oneEdit.digest, cold.digest);
    return { cold, idle, typing, oneEdit };
  } finally {
    publish?.dispose();
    workspace.dispose();
    Date.now = wall;
    globalThis.fetch = savedFetch;
    await f.cleanup();
  }
}

async function benchmarkCatalog(dir) {
  const total = integer(process.argv[3], 2500, 1100);
  const rounds = integer(process.argv[4], 3, 1);
  const graph = await corpus(dir, total);
  const runs = [];
  for (let i = 0; i < rounds; i++) runs.push(await catalogRun(dir, graph));
  const phases = {};
  for (const name of Object.keys(runs[0])) {
    phases[name] = Object.fromEntries(["sdkCalls", "elapsedMs", "maxTimerGapMs"].map(key => [key, summary(runs.map(run => run[name][key]))]));
  }
  return { total, ordinary: total - journals, journals, groups, siblings, parentLevels: 2, ipcDelayMs: 1,
    model: "Actual installCatalogPublisher; synthetic SDK, timer gaps and POST boundaries; real empty workspace registry; 5-minute simulated heartbeat; no formal works. Temporary corpus creation/idle fence outside timings.", phases, runs };
}

const tmp = await mkdtemp(join(tmpdir(), "tc-warm-"));
try {
  const scriptSha256 = createHash("sha256").update(await readFile(new URL(import.meta.url))).digest("hex");
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
  const modifiedSources = !!execFileSync("git", ["status", "--porcelain", "--", "apps/logseq-plugin/src"], { cwd, encoding: "utf8" }).trim();
  const mode = process.argv[2] ?? "catalog";
  assert.ok(["catalog", "overlay"].includes(mode));
  const result = mode === "catalog" ? await benchmarkCatalog(tmp) : await benchmarkOverlay(tmp);
  process.stdout.write(JSON.stringify({ head, modifiedSources, scriptSha256, node: process.version, mode, ...result }, null, 2) + "\n");
} finally { await rm(tmp, { recursive: true, force: true }); }

async function benchmarkOverlay(dir) {
  const { build } = fromRepo("esbuild");
  const { chromium } = fromRepo(process.env.PW_PATH || "playwright");
  const out = await build({
    stdin: { contents: [
      'export { GlobalStageOverlay } from "./apps/logseq-plugin/src/features/stage/overlay.ts";',
      'export { StageEngine, TimeEngine } from "@task-copilot/stage-runtime";',
    ].join("\n"), resolveDir: cwd },
    write: false, bundle: true, platform: "browser", format: "iife", globalName: "BenchStage",
  });
  const options = { headless: true, ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}),
    env: { ...process.env, HOME: dir, XDG_CONFIG_HOME: dir, XDG_CACHE_HOME: dir } };
  const browser = await chromium.launch(options);
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", route => route.fulfill({ status: 200, contentType: "text/html", body: '<!doctype html><html><body></body></html>' }));
    await page.goto("http://127.0.0.1:49999/");
    await page.addScriptTag({ content: out.outputFiles[0].text });
    const fixture = join(cwd, "docs/product-design/verification/lived-in-fixture/state-template");
    const load = async file => JSON.parse(await readFile(join(fixture, file + ".json"), "utf8"));
    const catalog = await load("work-catalog");
    const works = catalog.graphs[0].works;
    const count = integer(process.argv[4], works.length, works.length);
    for (let i = works.length; i < count; i++) {
      works.push({ ...works[0], title: "合成项目 " + i, workRef: { ...works[0].workRef, rootUuid: id(i), sourceKind: "page" } });
    }
    const data = await page.evaluate(uiMeasurements, {
      n: integer(process.argv[3], 20, 2), graphs: catalog.graphs, registry: await load("stage-areas"), schedule: await load("time-stage"),
    });
    assert.deepEqual(errors, []);
    const metrics = {};
    for (const [name, values] of Object.entries(data.timings)) {
      metrics[name] = summary(values);
      data.timings[name] = values.map(round);
    }
    const bundleSha256 = createHash("sha256").update(out.outputFiles[0].contents).digest("hex");
    return { chromium: browser.version(), bundleSha256, works: count, fixture: "lived-in-fixture",
      model: "Real overlay and shared renderer; fixture catalog/areas/time, synthetic remote. Injected delays plus StageEngine/TimeEngine work on writes. Feedback is a loading notice or real title; DOM requires title; frame is the next rAF, not display scanout.",
      ...data, metrics };
  } finally { await browser.close(); }
}

// Serialize this function into a real, isolated Chromium renderer. Do not use
// Date mocks, virtual timers, extra request interception, or production hooks.
async function uiMeasurements({ n, graphs, registry, schedule }) {
  const { StageEngine, TimeEngine, GlobalStageOverlay } = window.BenchStage;
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve(performance.now())));
  const check = (test, label) => { if (!test) throw Error(label); };
  const when = predicate => new Promise((resolve, reject) => {
    const done = () => {
      if (!predicate()) return;
      clearTimeout(timeout); observer.disconnect();
      resolve(performance.now());
    };
    const observer = new MutationObserver(done);
    const timeout = setTimeout(() => { observer.disconnect(); reject(Error("Missing visible state: " + predicate + " " + document.body.innerText.slice(0,550))); }, 3000);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    done();
  });
  check(!document.hidden, "inactive Chromium panel");
  const item = schedule.dayItems.find(row => row.slotId === "morning");
  const now = new Date(item.date + "T08:22:00").getTime(), title = item.title;
  const stage = new StageEngine(registry, now), time = new TimeEngine(schedule, now);
  stage.setViewport({ activeTab: "today" });
  const timings = { coldFeedback: [], coldDom: [], coldFrame: [], hotDom: [], hotFrame: [], actionDom: [], actionFrame: [], actionDuringRead: [] };
  const readDelay = 100, writeDelay = 5;
  let currentReadDelay = readDelay, reading = 0, version = 1, requests = 0, receipts = 0, sent = 0;
  const make = () => ({ ...stage.buildSnapshot(graphs, [], now, undefined, undefined, time.buildSnapshot(now)), version });
  let confirmed = make();
  check(confirmed.catalogCount === graphs[0].works.length, "catalog fixture missing");
  const stageState = async () => {
    requests++;
    reading++;
    try {
      const state = confirmed;
      await pause(currentReadDelay);
      return structuredClone(state);
    } finally { reading--; }
  };
  const fresh = () => new GlobalStageOverlay({
    readGraphId: async () => graphs[0].graphId,
    remote: { stageState, stageAnchor: stageState, stageAction: async action => {
      sent++;
      await pause(writeDelay);
      check(action.type === "time", "unexpected action");
      time.applyAction(action.action, now);
      version++;
      confirmed = make();
      return { snapshot: structuredClone(confirmed), archivedInboxIds: [] };
    } },
    readLocalCatalog: async () => { throw Error("unexpected catalog fallback"); },
    onSnapshot: () => { receipts++; },
    notify: message => { throw Error(message); },
  });
  const toggle = () => document.querySelector('[data-drop-slot="morning"] [data-day-toggle]');
  const visible = () => {
    const control = document.querySelector('[data-drop-slot="morning"] .tcs-paper-row-title');
    return control && control.getClientRects().length && control.textContent.includes(title);
  };
  const chooseToggle = () => {
    if (!toggle().getClientRects().length) document.querySelector('[data-drop-slot="morning"] [data-more-tools]').click();
    check(toggle().getClientRects().length, "day toggle is hidden");
    toggle().click();
  };
  let overlay = fresh();
  const record = async (cold = false) => {
    const start = performance.now();
    const pending = overlay.open();
    // Distinguish a visible loading notice from an actual actionable item.
    const feedback = cold ? when(() => document.querySelector("[data-tcs-refreshing]")?.getClientRects().length || visible()) : null;
    const dom = await when(visible);
    const drawn = await frame();
    check(visible(), "empty shell counted as meaningful frame");
    await pending;
    if (feedback) timings.coldFeedback.push((await feedback) - start);
    return { dom: dom - start, frame: drawn - start };
  };
  try {
    for (let i = 0; i < n; i++) {
      if (i) {
        overlay.dispose();
        overlay = fresh();
      }
      const { dom, frame: shown } = await record(true);
      timings.coldDom.push(dom);
      timings.coldFrame.push(shown);
    }
    for (let i = 0; i < n; i++) {
      overlay.close();
      const { dom, frame: shown } = await record();
      timings.hotDom.push(dom);
      timings.hotFrame.push(shown);
    }
    // Repeat opens against an unchanged view exercise the active revalidation
    // path. Count actual replacement, not serialization or onSnapshot calls.
    const startReceipts = receipts, startReads = requests;
    let replacements = 0;
    currentReadDelay = 1;
    for (let i = 0; i < n; i++) {
      const previous = toggle();
      await overlay.open();
      if (previous !== toggle()) replacements++;
    }
    const unchanged = { attempts: n, requests: requests - startReads, callbacks: receipts - startReceipts, replacements };
    for (let i = 0; i < n; i++) {
      const control = toggle(), label = control.textContent, before = sent;
      const start = performance.now();
      chooseToggle();
      const dom = await when(() => visible() && toggle().textContent !== label);
      const drawn = await frame();
      check(sent === before + 1, "expected exactly one real renderer dispatch");
      timings.actionDom.push(dom - start);
      timings.actionFrame.push(drawn - start);
    }
    currentReadDelay = readDelay;
    for (let i = 0; i < n; i++) {
      // Do not join the overlay's periodic poll halfway through its budget.
      while (reading) await pause(2);
      const before = sent, oldRequests = requests, label = toggle().textContent;
      const pending = overlay.open();
      await pause(10);
      check(reading && requests > oldRequests, "no revalidation in flight");
      const start = performance.now();
      chooseToggle();
      const dom = await when(() => visible() && toggle().textContent !== label);
      timings.actionDuringRead.push(dom - start);
      await pending;
      check(sent === before + 1 && toggle().textContent !== label, "write lost, duplicated or overwritten by stale read");
    }
    check(!document.hidden && version === 1 + 2 * n && sent === 2 * n, "incomplete interactive sequence");
    return { timings, unchanged, n, readDelay, writeDelay, sent, version, requests };
  } finally { overlay.dispose(); }
}
