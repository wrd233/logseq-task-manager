#!/usr/bin/env node
/* global requestAnimationFrame, document, innerWidth, NodeFilter, getComputedStyle */
/**
 * 真实 Chromium / GlobalStageOverlay，纯内存假图谱。无需启动 Logseq 或 Companion。
 * 在仓库根使用 Node 20；测试工具单装在仓库外，不改现有依赖：
 * lab=$(mktemp -d)
 * npm install --prefix "$lab" --no-save playwright@1.62.1 pngjs@7.0.0
 * "$lab/node_modules/.bin/playwright" install chromium
 * QA_NODE_MODULES="$lab/node_modules" node packages/stage-runtime/tests/closure-browser.mjs
 * 若已安装 Chrome，可跳过 install chromium，另传 QA_CHROME=/path/to/chrome。
 */
import assert from "node:assert/strict";
import console from "node:console";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

assert.equal(process.versions.node.split(".")[0], "20");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const require = createRequire(import.meta.url);
const external = name => require(process.env.QA_NODE_MODULES ? resolve(process.env.QA_NODE_MODULES, name) : name);
const { chromium } = external("playwright");
const { PNG } = external("pngjs");
const out = await mkdtemp(join(tmpdir(), "task-copilot-closure-"));
console.log("Evidence:", out);

// Serialized into a throw-away page. Dispatches, Journal writes and catalog reads
// stay inside the fixture. The real window-capture keyboard handler remains intact.
function install({ GlobalStageOverlay, StageEngine, TimeEngine, workKey, reflectToday }) {
  const date = "2026-12-16", now = new Date(2026, 11, 16, 8, 35).getTime(), graphId = "graph:/closure-sandbox";
  const areas = ["主桥", "北岸", "值班", "家中", "旧相册"];
  const stage = new StageEngine(), time = new TimeEngine();
  const works = Array.from({ length: 26 }, (_, i) => ({
    title: i === 0 ? "南厅投屏应急小抄" : "第 " + i + " 处信标 · 交接",
    workRef: { kind: "logseq", graphId, rootUuid: "test-" + i, sourceKind: "page" },
    objectType: "Project", lifecycleState: i === 0 ? "done" : "active", updatedAt: now - i * 60000,
    location: "测试 / " + areas[i % areas.length],
  }));
  const catalog = [{ schemaVersion: 1, graphId, graphName: "港湾", refreshedAt: now, works }];
  const proposal = stage.proposeAreas({ agent: "qa", catalog, areas: areas.map((name, i) => ({
    name, domain: i >= 3 ? "life" : "work", focusRole: ["main", "side", "maintenance", "maintenance", "parked"][i],
    quarterGoal: "整理交接记录", antiGoal: "不把周末排满", weeklyMinimum: "留一段时间",
    workKeys: works.filter((_, j) => j % areas.length === i).map(w => workKey(w.workRef)),
  })) }, now);
  stage.resolveProposals([{ proposalId: proposal.id, action: "accept" }], now);
  const done = time.addWeekMove({ weekKey: "2026-12-14", title: works[0].title, workRef: works[0].workRef }, now);
  time.toggleWeekMoveState(done.id, "done", now);
  for (let i = 0; i < 12; i++) time.placeDayItem({
    title: "核对交接 · " + (i + 1), date, slotId: ["morning", "afternoon", "evening"][i % 3], overflowMode: "stack",
  }, now);
  if (document.body.hasAttribute("data-load-test")) {
    // Mixed line lengths deliberately cross the line-break threshold when
    // the pocket opens, including the container-relative padding at 1160px.
    for (let i = 0; i < 60; i++) time.placeDayItem({
      title: "第" + i + "号泊位 · " + "核对潮位记录与交班签字，查验水尺照片".slice(0, 8 + i % 10),
      date, slotId: "morning", overflowMode: "stack",
    }, now);
  }
  const inbox = ["答应阿铭今天回电", "试试把值班卡放在门边"].map((text, i) => ({
    id: "test-" + i, status: "new", text, createdAt: now - 100, updatedAt: now,
    sourceType: i ? "ios-shortcut" : "journal", sourceLabel: i ? "随口记" : "日记", pocketHint: i ? "sweep" : "commit",
  }));
  const blocks = [{ blockUuid: "test", text: "昨夜停了雨，桥下新添一道水痕。", at: now }];
  const snapshot = () => {
    const clock = time.buildSnapshot(now);
    return stage.buildSnapshot(catalog, inbox, now, undefined, undefined, clock, {
      reflection: reflectToday({ graphId, date, voice: inbox, journal: { graphId, blocks } }),
    });
  };
  const overlay = new GlobalStageOverlay({
    remote: { stageState: async () => snapshot(), stageAnchor: async () => snapshot(),
      stageAction: async () => { throw new Error("Read-only audit cannot write"); } },
    readGraphId: async () => graphId, readLocalCatalog: async () => catalog[0],
    readLocalTodayJournal: async () => ({ date, graphId, blocks }), readProjectFreeNotes: async () => [],
    openProject() {}, promoteTodo() {}, openExternalUrl() {}, notify() {},
  });
  document.querySelector("button").onclick = () => overlay.open();
}

const script = await build({
  stdin: { resolveDir: root, contents: `
    import { GlobalStageOverlay } from "./apps/logseq-plugin/src/features/stage/overlay.ts";
    import { StageEngine, TimeEngine, reflectToday } from "@task-copilot/stage-runtime";
    import { workKey } from "@task-copilot/contracts";
    (${install.toString()})({ GlobalStageOverlay, StageEngine, TimeEngine, reflectToday, workKey });
  ` },
  write: false, platform: "browser", bundle: true, format: "iife",
});

function geometry() {
  const desk = document.querySelector(".tcs-root");
  const all = [desk, ...desk.querySelectorAll("*")];
  const overflow = all.filter(n => n.clientWidth && n.scrollWidth > n.clientWidth + 1 &&
    !n.matches("textarea, input, select, svg, svg *") && (
      n.matches(".tcs-root, [data-closure-overview], [data-closure-focus], [data-tcs-stage]") ||
      /auto|scroll/.test(getComputedStyle(n).overflowX)));
  const scrolls = all.filter(n => n.scrollHeight > n.clientHeight).map(n => [n, n.scrollTop]);
  const elements = all.filter(n => n.matches("button, input, textarea, summary, select, [role=button], a[href]") &&
    !n.disabled && n.getBoundingClientRect().width &&
    n.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, visibilityProperty: true }));
  const misses = [];
  for (const control of elements) {
    control.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    const r = control.getBoundingClientRect();
    if (!control.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) {
      misses.push(control.outerHTML.slice(0, 120));
    }
  }
  for (const [n, top] of scrolls) n.scrollTop = top;
  return { width: desk.clientWidth, outer: document.documentElement.scrollWidth - innerWidth,
    overflow: overflow.map(n => n.className), controls: elements.length, misses };
}

// Instead of assuming a token is always drawn over the same colour, sample the
// actual background underneath the rendered glyphs, including gradients and chips.
function textSamples() {
  const desk = document.querySelector(".tcs-root");
  const samples = [];
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  function add(node, rect, text, placeholder = false) {
    if (!node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return;
    let { left, top, right, bottom } = rect;
    let opacity = 1;
    for (let n = node; n; n = n.parentElement) {
      const style = getComputedStyle(n);
      opacity *= Number(style.opacity);
      if (style.overflow !== "visible") {
        const box = n.getBoundingClientRect();
        left = Math.max(left, box.left); right = Math.min(right, box.right);
        top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom);
      }
    }
    if (right - left < 3 || bottom - top < 4) return;
    const style = getComputedStyle(node, placeholder ? "::placeholder" : null);
    if (placeholder) opacity *= Number(style.opacity);
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = style.color;
    ctx.fillRect(0, 0, 1, 1);
    const rgba = [...ctx.getImageData(0, 0, 1, 1).data];
    for (const f of [.15, .5, .85]) {
      const x = Math.floor(left + (right - left) * f), y = Math.floor((top + bottom) / 2);
      if (node.contains(document.elementFromPoint(x, y))) samples.push({ text: text.trim().slice(0, 45), x, y, opacity, rgba });
    }
  }
  const walker = document.createTreeWalker(desk, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const current = walker.currentNode;
    if (!current.textContent.trim() || current.parentElement.matches("textarea,option,style,script")) continue;
    const range = document.createRange();
    range.selectNodeContents(current);
    for (const rect of range.getClientRects()) add(current.parentElement, rect, current.textContent);
  }
  for (const input of desk.querySelectorAll("textarea,input")) {
    if (!input.value && !input.placeholder) continue;
    const rect = input.getBoundingClientRect();
    const top = rect.top + parseFloat(getComputedStyle(input).paddingTop);
    add(input, { left: rect.left, right: rect.right, top, bottom: Math.min(rect.bottom, top + 23) },
      input.value || input.placeholder, !input.value);
  }
  return samples;
}

function luminance(rgb) {
  return rgb.reduce((sum, value, i) => {
    const v = value / 255;
    return sum + [.2126, .7152, .0722][i] * (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  }, 0);
}

async function audit(page, name) {
  await page.mouse.move(0, 0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  });
  const geometryResult = await page.evaluate(geometry);
  const bytes = await page.screenshot({ animations: "disabled", scale: "css" });
  await writeFile(join(out, name + ".png"), bytes);
  const samples = await page.evaluate(textSamples);
  const background = PNG.sync.read(await page.screenshot({ animations: "disabled", scale: "css",
    style: ".tcs-root,.tcs-root *,.tcs-root *::placeholder{-webkit-text-fill-color:transparent!important;text-shadow:none!important;caret-color:transparent!important}",
  }));
  const ratios = samples.map(({ text, x, y, opacity, rgba }) => {
    const index = 4 * (y * background.width + x);
    const bg = Array.from(background.data.subarray(index, index + 3));
    const alpha = opacity * rgba[3] / 255;
    const fg = bg.map((c, j) => c * (1 - alpha) + rgba[j] * alpha);
    const a = luminance(fg), b = luminance(bg);
    return { ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05), text, x, y };
  });
  const worst = ratios.sort((a, b) => a.ratio - b.ratio)[0];
  const result = { name, ...geometryResult, samples: samples.length, worst };
  await writeFile(join(out, name + ".json"), JSON.stringify(result, null, 2));
  assert.ok(geometryResult.controls > 0 && samples.length > 4, name + " rendered");
  assert.equal(geometryResult.outer, 0, name);
  assert.deepEqual(geometryResult.overflow, [], name);
  assert.deepEqual(geometryResult.misses, [], name);
  assert.ok(worst.ratio >= 4.5, name + ": " + JSON.stringify(worst));
  return result;
}

const browser = await chromium.launch({ executablePath: process.env.QA_CHROME, headless: true });
const results = [];
try {
  for (const [width, height] of [[1280, 800], [1160, 740], [760, 620]]) {
    const page = await browser.newPage({
      viewport: { width, height }, locale: "zh-CN", timezoneId: "Asia/Shanghai", colorScheme: "dark", reducedMotion: "reduce",
    });
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.clock.setFixedTime(new Date("2026-12-16T08:35:00+08:00"));
    await page.route("**/*", route => route.request().url() === "https://isolated.invalid/"
      ? route.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><html lang=zh-CN data-wb-theme=dark>
         <style>body { margin:0; background:#191816; font-family:system-ui,sans-serif; }</style><button>打开</button>` })
      : route.abort());
    await page.goto("https://isolated.invalid/");
    await page.addScriptTag({ content: script.outputFiles[0].text });
    await page.click("button");
    const mode = async name => {
      await page.click("[data-cadence=" + name + "]");
      await page.locator("[data-cadence=" + name + "][aria-current=page]").waitFor({ state: "attached" });
    };
    const close = () => page.click("[data-close-reflect]");
    await page.waitForSelector("[data-closure-overview]");
    for (const name of ["morning", "shutdown", "reflect", "weekend", "quarter"]) {
      await mode(name);
      const id = width + "-" + name;
      if (name === "reflect") {
        assert.equal(await page.locator("#tcs-reflection-editor").inputValue(), "");
        results.push(await audit(page, id));
        await page.click("[data-rf-reveal]");
        results.push(await audit(page, id + "-side"));
        await page.keyboard.press("Escape");
        assert.equal(await page.getAttribute("[data-cadence][aria-current=page]", "data-cadence"), "reflect");
        assert.equal(await page.locator(".tcs-reflection-traces").isVisible(), false);
        await close();
        assert.equal(await page.getAttribute("[data-cadence][aria-current=page]", "data-cadence"), "shutdown");
        continue;
      }
      const list = page.locator("[data-closure-overview]");
      assert.equal(await list.isVisible(), true);
      assert.equal(await page.locator("[data-closure-focus]").isVisible(), width >= 860);
      if (name === "quarter") assert.equal(await list.locator("[data-closure-id]").count(), 5);
      if (name === "weekend") {
        const done = list.locator("[data-closure-id]").filter({ hasText: "南厅投屏应急小抄" });
        assert.equal(await done.count(), 1);
        assert.match(await done.getAttribute("data-closure-id"), /^review:/u);
      }
      results.push(await audit(page, id));
      if (width < 860) {
        await page.click("[data-show-pane=focus]");
        results.push(await audit(page, id + "-focus"));
        await page.keyboard.press("Escape");
        await list.waitFor();
      }
      await mode("reflect");
      await page.keyboard.down("Escape");
      await page.keyboard.down("Escape");
      await page.keyboard.up("Escape");
      assert.equal(await page.getAttribute("[data-cadence][aria-current=page]", "data-cadence"), name);
    }
    await page.click("[data-tcs-toggle-inbox]");
    assert.equal(await page.locator("[data-tcs-inbox-pane]").isVisible(), true);
    if (width < 860) assert.equal(await page.locator(".tcs-stage-wrap").isVisible(), false);
    results.push(await audit(page, width + "-inbox"));
    await page.keyboard.press("Escape");
    await page.click("[data-tcs-close]");
    assert.equal(await page.locator(".tcs-root").count(), 0);
    // A same-item return is not enough: an offscreen selected row is a lost position.
    await page.reload();
    await page.evaluate(() => document.body.setAttribute("data-load-test", ""));
    await page.addScriptTag({ content: script.outputFiles[0].text });
    await page.click("body > button");
    const inventory = page.locator("[data-closure-overview]");
    await inventory.waitFor();
    assert.ok(await inventory.locator("[data-closure-id]").count() >= 72, "full length inventory");
    const position = () => inventory.evaluate(async pane => {
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      const row = pane.querySelector("[data-closure-id][aria-pressed=true]");
      const rect = row.getBoundingClientRect(), box = pane.getBoundingClientRect();
      return { id: row.dataset.closureId, offset: pane.scrollTop, visible: rect.top >= box.top && rect.bottom <= box.bottom };
    });
    await inventory.locator('[data-closure-id][tabindex="0"]').focus();
    await page.keyboard.press("End");
    const end = await position();
    assert.ok(end.offset > 100 && end.visible, "End reaches a visible last row");
    await mode("reflect");
    await close();
    assert.deepEqual(await position(), end, "journal return keeps the last visible row");
    await page.click("[data-tcs-toggle-inbox]");
    await page.locator("[data-tcs-inbox-pane]").waitFor();
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    // At the instant keyboard control returns, the paper must already have
    // its final width. A transient width can clamp a long list's scrollTop.
    await inventory.evaluate(pane => {
      document.querySelector("[data-tcs-toggle-inbox]").addEventListener("focus", () => {
        pane.dataset.widthOnReturn = String(pane.clientWidth);
      }, { once: true });
    });
    await page.keyboard.press("Escape");
    const widthOnReturn = Number(await inventory.getAttribute("data-width-on-return"));
    assert.deepEqual(await position(), end, "closing the drawer preserves the exact inventory offset");
    console.log({ width, widthOnReturn, settled: await inventory.evaluate(p => p.clientWidth), offset: end.offset });
    assert.equal(widthOnReturn, await inventory.evaluate(pane => pane.clientWidth), "no intermediate drawer width");
    await page.click("[data-tcs-close]");
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log({ screens: results.length, controls: results.reduce((sum, r) => sum + r.controls, 0),
    samples: results.reduce((sum, r) => sum + r.samples, 0), minimum: Math.min(...results.map(r => r.worst.ratio)) });
} finally {
  await browser.close();
}
