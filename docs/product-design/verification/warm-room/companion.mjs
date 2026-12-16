/* global URL, document, fetch, setTimeout, clearTimeout */
/** Run with Node 20 from the repository root after npm run build.
 * No account, user profile, real calendar, iCloud, or model credentials.
 * Set PW_MODULE and CHROME_BIN to an existing external Playwright and Chromium.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve, join, dirname } from "node:path";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { setTimeout as pause } from "node:timers/promises";
import process from "node:process";
import assert from "node:assert/strict";
import console from "node:console";

assert.equal(process.versions.node.split(".")[0], "20", "use Node 20");
assert.ok(process.env.PW_MODULE && process.env.CHROME_BIN, "provide absolute PW_MODULE and CHROME_BIN");
const { chromium } = await import(pathToFileURL(resolve(process.env.PW_MODULE)).href);
const repo = process.cwd();
await access(join(repo, "apps/logseq-plugin/dist/workspace.mjs"));
const out = await realpath(await mkdtemp(join(tmpdir(), "tc-warm-checks-")));
const home = join(out, "sandbox");
await mkdir(home, { mode: 0o700 });
const env = {
  PATH: dirname(process.execPath) + ":/usr/bin:/bin:/opt/homebrew/bin",
  HOME: home, CFFIXED_USER_HOME: home, TMPDIR: home,
  LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", TASK_COPILOT_DISABLE_APPLE_CALENDAR: "1",
  DEEPSEEK_EXECUTOR_ENABLED: "false", VERIFY_PORT: "0",
};
const child = spawn("npm", ["run", "verify:companion"], { cwd: repo, env, stdio: ["ignore","pipe","pipe"] });
const close = once(child, "close");
const output = createInterface({ input: child.stdout });
const errors = [];
let issue = "", page, browser, url, stateDir;
child.stderr.on("data", (chunk) => { issue = (issue + chunk).slice(-500); });
const sanitize = text => text.replaceAll(home, "[test-home]").replaceAll(repo, "[repo]").replace(/\/Users\/[^\s]+/gu,"[test path]");
const receipt = { node: process.version, started: new Date().toISOString(), command: "VERIFY_PORT=0 npm run verify:companion",
  traffic: [], runs: [], errors, liveProviders: false, profiles: "temporary", tempRemoved: false };
console.log("Companion evidence:", out);
try {
  const line = new Promise((yes, no) => {
    const timer = setTimeout(() => no(new Error("dashboard startup timeout")), 30000);
    output.on("line", msg => {
      if (!msg.startsWith("{")) return;
      const value = JSON.parse(msg);
      if (value.status === "ready") { clearTimeout(timer); yes(value); }
    });
    output.once("close", () => { clearTimeout(timer); no(new Error("dashboard stopped: " + sanitize(issue))); });
  });
  const started = await line;
  assert.match(started.url, /^http:\/\/127\.0\.0\.1:\d+$/u);
  assert.ok(started.isolatedStateDir.startsWith(home + "/tc-companion-verify-"));
  url = started.url;
  stateDir = started.isolatedStateDir;
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, headless: true, env, args: ["--disable-background-networking"] });
  receipt.browser = browser.version();
  page = await browser.newPage({ viewport: { width: 1330, height: 980 }, locale: "zh-CN" });
  const actual = new URL(url);
  await page.route("**/*", route => new URL(route.request().url()).origin === actual.origin ? route.continue() : route.abort());
  page.on("pageerror", error => errors.push(sanitize(error.message)));
  page.on("response", response => {
    if (response.url().endsWith("/check")) receipt.traffic.push({ route:new URL(response.url()).pathname, status:response.status() });
  });
  await page.goto(url, { waitUntil: "domcontentloaded" });
  const run = async (phase, button, section, count) => {
    await page.locator('[data-tab="' + phase + '"]').click();
    await page.locator("#" + button).click();
    await page.waitForFunction(({button,section,count}) => {
      return !document.getElementById(button).disabled && document.querySelectorAll("#"+section+" .check:is(.pass,.fail)").length === count;
    }, {button,section,count}, {timeout: 105000});
    const result = await page.locator("#"+section+" .check").evaluateAll(cards => cards.map(node => ({
      id: node.id, passed: node.classList.contains("pass"), verdict: node.querySelector(".pill")?.textContent,
      summary: node.querySelector(".check-summary")?.textContent
    })));
    for (const row of result) if (row.summary) row.summary = sanitize(row.summary);
    await page.locator("#"+section).screenshot({path:join(out,phase+".png")});
    receipt.runs.push({phase,result});
    console.log(phase, result.map(r=>r.id+":"+r.passed).join(", "));
    assert.equal(result.length,count);
    assert.ok(result.every(r => r.passed), JSON.stringify(result));
  };
  await run("phase3","btnRunAllTidy","tidyCheckList",4);
  await run("phase2","btnRunAllMcp","mcpCheckList",5);
  assert.equal(receipt.traffic.length,9);
  assert.ok(receipt.traffic.every(x => x.status===200));
  assert.deepEqual(errors,[]);
} finally {
  // Close only the server whose URL arrived from this freshly spawned process.
  if (url && child.exitCode === null) {
    let clicked = false;
    try {
      if (page && await page.locator("#btnShutdown").isVisible()) {
        page.once("dialog", d => d.type()==="confirm" && d.message().includes("临时隔离目录") ? d.accept() : d.dismiss());
        const shutdown = page.waitForResponse(url+"/api/shutdown",{timeout:2600});
        await page.locator("#btnShutdown").click({timeout:2500});
        clicked = (await shutdown).ok();
      }
    } catch { /* Owned fallback below. */ }
    if (!clicked) await fetch(url+"/api/shutdown",{method:"POST",headers:{"content-type":"application/json"},body:"{}"}).catch(()=>{});
  } else if (child.exitCode===null) child.kill("SIGTERM");
  await browser?.close();
  const ended=await Promise.race([close,pause(9500,null,{ref:false})]);
  receipt.exit = ended?.[0] ?? null;
  if (stateDir) receipt.tempRemoved = await access(dirname(stateDir)).then(()=>false,e=>e.code==="ENOENT");
  receipt.finished = new Date().toISOString();
  await writeFile(join(out,"checks.json"), JSON.stringify(receipt,null,2)+"\n");
}
assert.equal(receipt.exit, 0);
assert.ok(receipt.tempRemoved);
console.log("All 9 checks passed; test server stopped and its state removed.");
