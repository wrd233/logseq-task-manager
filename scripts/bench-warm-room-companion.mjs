// Compare both revisions using this exact script, with cwd at each checkout.
// node --import tsx /path/to/scripts/bench-warm-room-companion.mjs
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const cli = file => import(pathToFileURL(resolve("apps/task-copilot-cli/src", file)).href);
const { startWorkspaceServer } = await cli("workspace-server.ts");
const { AppleCalendarBridge } = await cli("apple-calendar.ts");
const fixture = resolve("docs/product-design/verification/lived-in-fixture");
const root = await realpath(await mkdtemp(join(tmpdir(), "tc-07b-companion-")));
const graph = join(root, "graph");
const inboxDirectory = join(root, "personal");
const icloudInboxDirectory = join(graph, "mock-icloud-inbox");
const metrics = { node: process.version, fixture: "lived-in-fixture", unit: "ms" };
const rounded = n => Number(n.toFixed(3));
const summarize = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = p => rounded(sorted[Math.ceil(p * sorted.length) - 1]);
  return { n: values.length, p50: percentile(0.5), p95: percentile(0.95), max: percentile(1) };
};
const timeout = () => Object.assign(new Error("OSASCRIPT_TIMEOUT"), { code: "ETIMEDOUT" });

async function start(name, runOsascript, works = 0) {
  const stateDirectory = join(root, name);
  await mkdir(stateDirectory, { mode: 0o700 });
  const template = join(fixture, "state-template");
  for (const file of await readdir(template)) {
    if (!file.endsWith(".json")) continue;
    let raw = (await readFile(join(template, file), "utf8")).replaceAll("__GRAPH_PATH__", graph);
    if (file === "work-catalog.json" && works) {
      const data = JSON.parse(raw);
      const list = data.graphs[0].works;
      for (let i = list.length; i < works; i++) {
        list.push({ ...list[0], title: "合成项目 " + i,
          workRef: { ...list[0].workRef, sourceKind: "page", rootUuid: "synthetic-" + i } });
      }
      raw = JSON.stringify(data);
    }
    await writeFile(join(stateDirectory, file), raw, { mode: 0o600 });
  }
  const reads = { lists: 0, files: 0 };
  const server = await startWorkspaceServer({
    stateDirectory, inboxDirectory, icloudInboxDirectory, watchIcloud: false,
    icloudFsOps: {
      readdir: (...args) => { reads.lists++; return readdir(...args); },
      readFile: (...args) => { reads.files++; return readFile(...args); },
    },
    appleCalendar: { platform: "darwin", disabled: false, runOsascript },
  });
  const { baseUrl, token, instanceId } = server.descriptor;
  async function post(path = "/stage/state", body = {}) {
    const t = performance.now();
    const response = await globalThis.fetch(baseUrl + path, {
      method: "POST", body: JSON.stringify(body),
      headers: { "content-type": "application/json", authorization: "Bearer " + token,
        "x-workspace-instance": instanceId },
    });
    const bytes = await response.arrayBuffer();
    const wireMs = performance.now() - t;
    assert.equal(response.status, 200);
    const { value } = JSON.parse(new globalThis.TextDecoder().decode(bytes));
    const elapsed = performance.now() - t;
    return { value, elapsed, wireMs, bytes: bytes.byteLength };
  }
  return { post, reads, close: server.close };
}

async function coldReads() {
  const times = [], wire = [];
  let calls = 0, pending = 0;
  for (let i = 0; i < 20; i++) {
    // Each cold sample has a distinct server and cache. Release the uncompleted
    // runner on teardown. The separate concurrent-probe case really waits 10 s.
    let reject;
    const stalled = new Promise((_, fail) => { reject = fail; });
    const server = await start("cold-" + i, () => { calls++; return stalled; });
    try {
      const { value, elapsed, wireMs } = await server.post();
      assert.equal(value.time.calendarDiagnostics.availability, "unconnected");
      assert.equal(value.time.calendarDiagnostics.throughDate, undefined);
      pending++;
      times.push(elapsed);
      wire.push(wireMs);
    } finally {
      reject(timeout());
      await server.close();
    }
  }
  assert.equal(calls, times.length);
  return { cold: summarize(times), coldWire: summarize(wire), calls, pending };
}

async function timeoutProbe() {
  let started;
  const launched = new Promise(resolveStarted => { started = resolveStarted; });
  let calls = 0;
  const server = await start("timeout", async () => {
    calls++;
    started();
    await delay(10_000);
    throw timeout();
  });
  try {
    const probe = server.post("/stage/calendar-status");
    await launched;
    const duringProbe = await server.post();
    const status = await probe;
    const settled = await server.post();
    assert.equal(status.value.availability, "error");
    assert.equal(settled.value.time.calendarDiagnostics.availability, "error");
    assert.equal(calls, 1);
    return { configuredDelay: 10_000, duringProbe: rounded(duringProbe.elapsed),
      duringAvailability: duringProbe.value.time.calendarDiagnostics.availability,
      probe: rounded(status.elapsed), final: settled.value.time.calendarDiagnostics.availability, calls };
  } finally { await server.close(); }
}

async function circuit() {
  let calls = 0;
  const bridge = new AppleCalendarBridge({ platform: "darwin", disabled: false, errorBackoffMs: 1_000,
    runOsascript: async () => { calls++; throw timeout(); },
  });
  const attempts = [];
  for (let i = 0; i <= 15; i++) {
    const before = calls;
    await bridge.readHardEvents({ startDate: "2026-12-14", endDate: "2026-12-25",
      footprintCalendarName: "足迹", footprintCalendarEnabled: false, now: 100_000 + i * 1_000 });
    await delay(0);
    if (calls > before) attempts.push(i);
  }
  return { simulatedSeconds: 15, initialBackoff: 1_000, attempts, calls };
}

async function stage(name, works) {
  const server = await start(name, async () => "[]", works);
  const times = [], wire = [], action = [], actionWire = [];
  try {
    const first = await server.post();
    if (works) assert.equal(first.value.catalogCount, works);
    assert.equal(first.value.inboxDiagnostics.icloud.itemCount, 7);
    for (let i = 0; i < 5; i++) await server.post();
    const before = { ...server.reads };
    for (let i = 0; i < 50; i++) {
      const step = await server.post();
      assert.equal(step.value.catalogCount, first.value.catalogCount);
      times.push(step.elapsed);
      wire.push(step.wireMs);
    }
    const beforeAction = { ...server.reads };
    for (let i = 0; i < 20; i++) {
      const activeTab = i % 2 ? "today" : "week";
      const step = await server.post("/stage/action", { action: {
        type: "set-viewport", viewport: { activeTab, zoomLevel: 0 }, source: "standalone" } });
      assert.equal(step.value.snapshot.viewport.activeTab, activeTab);
      action.push(step.elapsed);
      actionWire.push(step.wireMs);
    }
    return { works: first.value.catalogCount, bytes: first.bytes, hot: summarize(times), hotWire: summarize(wire),
      action: summarize(action), actionWire: summarize(actionWire), hotVoiceReads: beforeAction.files - before.files,
      actionVoiceReads: server.reads.files - beforeAction.files, actionDirScans: server.reads.lists - beforeAction.lists };
  } finally { await server.close(); }
}

try {
  await cp(join(fixture, "graph"), graph, { recursive: true });
  await rename(join(graph, "graph-config"), join(graph, "logseq"));
  await mkdir(inboxDirectory, { mode: 0o700 });
  metrics.calendar = { ...await coldReads(), timeout: await timeoutProbe(), circuit: await circuit() };
  metrics.stage = await stage("lived-in", 0);
  metrics.heavyStage = await stage("large-catalog", 2_500);
  process.stdout.write(JSON.stringify(metrics, null, 2) + "\n");
} finally {
  await rm(root, { force: true, recursive: true });
}
