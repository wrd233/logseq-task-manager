import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Window } from "happy-dom";
import type { StageUserAction } from "@task-copilot/stage-runtime";
import { StageHub } from "../../task-copilot-cli/src/stage-hub.ts";
import { GlobalStageOverlay } from "../src/features/stage/overlay.ts";

const text = "退潮前复核闸门压力";
const card = "voice";
const toast = () => document.querySelector("[data-tcs-toast]")?.textContent ?? "";
const click = (selector: string) => {
  const el = document.querySelector<HTMLButtonElement>(selector);
  assert.ok(el, "missing " + selector);
  el.click();
};

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await delay(10);
  }
  assert.fail("等待界面超时：" + check.toString() + "；" + toast());
}

// No rendered result is faked: clicks cross the Logseq overlay + connection,
// StageHub and TimeHub, then the assertions re-read their actual files.
async function fixture(t: TestContext, pocket: "commit" | "spark") {
  const root = await realpath(await mkdtemp(join(tmpdir(), "tc-ledger-ui-")));
  const stateDirectory = join(root, "state");
  const inboxDirectory = join(root, "inbox");
  const icloudInboxDirectory = join(root, "shortcuts");
  const stageWorkspaceDirectory = join(root, "reviews");
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const path of [stateDirectory, inboxDirectory, icloudInboxDirectory, stageWorkspaceDirectory]) await mkdir(path);
  const sourcePath = join(inboxDirectory, "voice.json");
  const source = JSON.stringify({ item: { id: card, originalContent: text, status: "open" } });
  await writeFile(sourcePath, source);
  const hub = new StageHub({
    stateDirectory, inboxDirectory, icloudInboxDirectory, stageWorkspaceDirectory,
    watchIcloud: false, appleCalendar: { disabled: true },
  });
  await hub.applyAction({ type: "set-inbox-pocket", inboxId: card, pocket });
  const calls: StageUserAction[] = [];
  const win = new Window({ url: "http://localhost/" });
  const previous = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, CSS: globalThis.CSS };
  Object.assign(globalThis, { window: win, document: win.document, HTMLElement: win.HTMLElement, CSS: win.CSS });
  const overlay = new GlobalStageOverlay({
    remote: {
      stageState: () => hub.snapshot(),
      stageAnchor: () => hub.snapshot(),
      stageAction: action => { calls.push(action); return hub.applyAction(action, "logseq"); },
    },
    readGraphId: async () => "test:isolated",
    readLocalCatalog: async () => ({ schemaVersion: 1, graphId: "test:isolated", graphName: "试写", refreshedAt: Date.now(), works: [] }),
    openProject: async () => undefined, promoteTodo: async () => undefined, openExternalUrl: async () => undefined,
    notify: () => undefined,
  });
  t.after(() => { overlay.dispose(); hub.dispose(); Object.assign(globalThis, previous); void win.close(); });
  await hub.applyAction({ type: "set-viewport", viewport: { activeTab: "week" } });
  await overlay.open();
  if (!document.querySelector("[data-inbox-tab]")) click("[data-tcs-toggle-inbox]");
  click('[data-inbox-tab="' + pocket + '"]');
  const state = async () => JSON.parse(await readFile(join(stateDirectory, "stage-inbox-state.json"), "utf8"));
  const plan = async () => JSON.parse(await readFile(join(stateDirectory, "time-stage.json"), "utf8"));
  const put = async () => {
    click(pocket === "commit" ? "[data-inbox-to-week]" : "[data-archive-review]");
    await until(() => /已放入本周安排|已写入本周复盘/u.test(toast()));
    click('[data-inbox-tab="ledger"]');
    const first = (await hub.snapshot()).flowLedger![0]!;
    assert.ok(document.querySelector("[data-undo-ledger]"));
    assert.deepEqual((await state()).archivedIds, [card]);
    assert.equal(await readFile(sourcePath, "utf8"), source);
    assert.equal(calls.filter(action => action.type === "archive-inbox-items").length, 0);
    return first;
  };
  return { put, hub, calls, state, plan, sourcePath, source };
}

for (const pocket of ["commit", "spark"] as const) {
  const week = pocket === "commit";
  test((week ? "周安排" : "复盘") + "：插件撤回的两端 1→0→1；冲突原处取消、明确保留、防止再写", async t => {
    const d = await fixture(t, pocket);
    const first = await d.put();
    const count = async () => week ? (await d.plan()).weekMoves.length
      : (await readFile(first.reviewFilePath!, "utf8")).split(text).length - 1;
    assert.equal(await count(), 1);
    click("[data-undo-ledger]");
    await until(() => toast().includes("已撤回"));
    assert.deepEqual((await d.state()).archivedIds, []);
    assert.equal(await count(), 0);
    click('[data-inbox-tab="' + pocket + '"]');
    const entry = await d.put();
    assert.equal(await count(), 1);
    if (week) {
      await d.hub.applyAction({ type: "time", action: { type: "toggle-week-move-state", moveId: entry.targetId! } });
    } else {
      const path = entry.reviewFilePath!;
      await writeFile(path, (await readFile(path, "utf8")).replace(text, "手改后不许撤掉"));
    }
    const bytes = () => week ? d.plan().then(row => JSON.stringify(row)) : readFile(entry.reviewFilePath!, "utf8");
    const edited = await bytes();
    click("[data-undo-ledger]");
    await until(() => Boolean(document.querySelector("[data-ledger-cancel]")));
    assert.doesNotMatch(toast(), /已撤回|原卡已放回/u);
    const prompt = document.querySelector("[data-ledger-keep]")?.closest("[role=alert]")?.textContent;
    assert.match(prompt ?? "", week ? /已标为完成.*保留安排.*放回收件/su : /复盘已改过.*保留复盘原文.*放回收件/su);
    const attempts = d.calls.length;
    click("[data-ledger-cancel]");
    assert.equal(d.calls.length, attempts);
    assert.equal(document.querySelector("[data-ledger-keep]"), null);
    assert.deepEqual((await d.state()).archivedIds, [card]);
    assert.equal(await bytes(), edited);
    click("[data-undo-ledger]");
    await until(() => Boolean(document.querySelector("[data-ledger-keep]")));
    click("[data-ledger-keep]");
    await until(() => toast().includes("未改原处"));
    const history = document.querySelector<HTMLDetailsElement>("[data-tcs-inbox-list] details");
    assert.ok(history && !history.open);
    assert.match(history.textContent ?? "", /已撤回.*2/su);
    assert.deepEqual((await d.state()).archivedIds, []);
    click('[data-inbox-tab="' + pocket + '"]');
    click(week ? "[data-inbox-to-week]" : "[data-archive-review]");
    await until(() => /已有|已保留/u.test(toast()));
    assert.doesNotMatch(toast(), /未连接|已写入|已放入/u);
    assert.equal(await bytes(), edited);
    assert.equal(await readFile(d.sourcePath, "utf8"), d.source);
  });
}
