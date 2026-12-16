import test from "node:test";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { commitInboxFlow, digest } from "../src/stage-inbox-flow.ts";
import { isoWeekKeyFromMs } from "../src/stage-inbox-store.ts";
import { StageHub } from "../src/stage-hub.ts";
import type { StageInboxStateFile } from "../src/icloud-inbox.ts";
import type { TimeRegistryFile } from "@task-copilot/stage-runtime";

const source = "临港一号验收，先请吴工核实潮窗";
const first = "voice-one";
const second = "voice-two";
const toWeek = (inboxId = first) => ({
  type: "time", action: { type: "add-week-move", title: source, sourceInboxId: inboxId },
} as const);
const toReview = (inboxId = first) => ({ type: "archive-to-review", inboxId } as const);
const undo = (entryId: string, keepDestination = false) =>
  ({ type: "undo-ledger-entry", entryId, keepDestination } as const);

async function fixture(t: test.TestContext, configured = true) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "tc-warm-flow-")));
  const stateDirectory = join(root, "state");
  const inboxDirectory = join(root, "incoming");
  const icloudInboxDirectory = join(root, "shortcut");
  const stageWorkspaceDirectory = join(root, "reviews");
  const timePath = join(stateDirectory, "time-stage.json");
  const inboxPath = join(stateDirectory, "stage-inbox-state.json");
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const path of [stateDirectory, inboxDirectory, icloudInboxDirectory, stageWorkspaceDirectory]) {
    await mkdir(path);
  }
  for (const id of [first, second]) {
    await writeFile(join(inboxDirectory, id + ".json"), JSON.stringify({
      item: { id, originalContent: source, status: "open", updatedAt: new Date().toISOString() },
    }));
  }
  const open = () => new StageHub({
    stateDirectory, inboxDirectory, icloudInboxDirectory, ...(configured ? { stageWorkspaceDirectory } : {}),
    watchIcloud: false, appleCalendar: { disabled: true },
  });
  const time = async (): Promise<TimeRegistryFile> => JSON.parse(await readFile(timePath, "utf8"));
  const inbox = async (): Promise<StageInboxStateFile> => JSON.parse(await readFile(inboxPath, "utf8"));
  return { root, open, time, inbox, timePath, inboxPath, inboxDirectory, icloudInboxDirectory, stageWorkspaceDirectory, stateDirectory };
}

test("收件到周安排：卡、真实周项和去向共进退；重启与重放均不叠写", async t => {
  const { open, time, inbox } = await fixture(t);
  const hub = open();
  const out = await hub.applyAction(toWeek());
  const row = (await time()).weekMoves[0]!;
  const entry = out.snapshot.flowLedger?.[0];
  assert.equal(entry?.destination, "week-move");
  assert.equal(entry.targetId, row.id);
  assert.match(entry.destinationLabel, /周.*安排/u);
  assert.equal(row.sourceInboxId, first);
  assert.deepEqual((await inbox()).archivedIds, [first]);
  assert.deepEqual(out.snapshot.inbox.map(item => item.id), [second]);
  assert.equal(out.snapshot.time?.canUndo, false, "不能再用单侧时间撤销");
  await assert.rejects(hub.applyAction(toWeek()), /已有|已经/u);
  assert.equal((await time()).weekMoves.length, 1);
  const reboot = open();
  const restored = await reboot.applyAction(undo(entry.id));
  assert.equal((await time()).weekMoves.length, 0);
  assert.deepEqual((await inbox()).archivedIds, []);
  assert.equal(restored.snapshot.inbox.filter(item => item.id === first).length, 1);
  assert.equal(restored.snapshot.time?.canUndo, false, "撤掉的目标不能被旧时间快照复活");
  await reboot.applyAction(toWeek());
  assert.equal((await time()).weekMoves.length, 1);
  await assert.rejects(reboot.applyAction(undo(entry.id)), /已撤回|找不到|已变化/u);
  assert.equal((await time()).weekMoves.length, 1);
  assert.deepEqual((await inbox()).archivedIds, [first]);
});

test("同名不同源可分开；日安排引用了某个周项，撤回须保留它并明确选择", async t => {
  const { open, time, inbox } = await fixture(t);
  const hub = open();
  const one = await hub.applyAction(toWeek());
  const two = await hub.applyAction(toWeek(second));
  const weekMoveId = (await time()).weekMoves[0]!.id;
  await hub.applyAction({
    type: "time", action: { type: "place-day-item", slotId: "morning", weekMoveId, title: source },
  });
  const firstEntry = one.snapshot.flowLedger![0]!.id;
  const conflict = await hub.applyAction(undo(firstEntry));
  assert.equal(conflict.snapshot.ledgerConflict?.entryId, firstEntry);
  assert.equal((await inbox()).archivedIds.length, 2);
  assert.equal((await time()).weekMoves.length, 2);
  await hub.applyAction(undo(two.snapshot.flowLedger![0]!.id));
  const kept = await hub.applyAction(undo(firstEntry, true));
  assert.equal(kept.snapshot.flowLedger?.find(row => row.id === firstEntry)?.keptDestination, true);
  assert.deepEqual((await time()).weekMoves.map(row => row.id), [weekMoveId]);
  assert.equal((await time()).dayItems[0]!.weekMoveId, weekMoveId);
  assert.deepEqual((await inbox()).archivedIds, []);
  await assert.rejects(open().applyAction(toWeek()), /已有|已经/u);
});

test("周安排被改过、完结或已遗失来历时，不能靠同名删除，保留后再装入也要告知", async t => {
  const { open, time, timePath, inbox, inboxPath } = await fixture(t);
  const hub = open();
  const moved = await hub.applyAction(toWeek());
  const entry = moved.snapshot.flowLedger![0]!;
  const changed = await time();
  changed.weekMoves[0]!.title += "；潮窗改到下午";
  await writeFile(timePath, JSON.stringify(changed));
  const liveConflict = await hub.applyAction(undo(entry.id));
  assert.equal(liveConflict.snapshot.ledgerConflict?.entryId, entry.id);
  const restarted = open();
  const conflict = await restarted.applyAction(undo(entry.id));
  assert.equal(conflict.snapshot.ledgerConflict?.entryId, entry.id);
  assert.deepEqual(await time(), changed);
  assert.deepEqual((await inbox()).archivedIds, [first]);
  await hub.applyAction(undo(entry.id, true));
  await assert.rejects(hub.applyAction({ type: "time", action: { type: "add-week-move", title: "另一个安排" } }),
    { code: "TIME_ACTION_REJECTED" });
  assert.deepEqual(await time(), changed);
  // 1c0f0fb8 recorded “released” even when a matching week source exists.
  const legacy = await inbox();
  legacy.archivedIds = [first];
  legacy.flowLedger = [{ ...entry, destination: "released", destinationLabel: "已归档释怀" }];
  delete legacy.flowLedger[0]!.targetId;
  await writeFile(inboxPath, JSON.stringify(legacy));
  const migrated = open();
  assert.equal((await migrated.applyAction(undo(entry.id))).snapshot.ledgerConflict?.entryId, entry.id);
  await migrated.applyAction(undo(entry.id, true));
  assert.deepEqual(await time(), changed);
  await assert.rejects(migrated.applyAction(toWeek()), /已有|已经/u);
});

test("复盘逐块撤回：同文不同卡、前后原文、重启、重试，真实文件 1→0→1", async t => {
  const { open, inbox } = await fixture(t);
  const hub = open();
  const settled = await Promise.allSettled([hub.applyAction(toReview()), hub.applyAction(toReview())]);
  assert.equal(settled.filter(result => result.status === "fulfilled").length, 1);
  const entry = (await inbox()).flowLedger![0]!;
  const path = entry.reviewFilePath!;
  assert.ok(entry.targetId);
  const once = await readFile(path, "utf8");
  assert.equal(once.split(source).length - 1, 1);
  await hub.applyAction(toReview(second));
  const both = await readFile(path, "utf8");
  assert.equal(both.split(source).length - 1, 2);
  const suffix = "\n- 这段不是插件写的\n  - 下次先看水位图\n";
  await writeFile(path, both + suffix);
  const restarted = open();
  await restarted.applyAction(undo(entry.id));
  const after = await readFile(path, "utf8");
  assert.equal(after.split(source).length - 1, 1);
  assert.ok(after.endsWith(suffix));
  assert.ok(!after.includes(entry.targetId));
  assert.deepEqual((await inbox()).archivedIds, [second]);
  const other = (await inbox()).flowLedger!.find(row => row.inboxId === second)!;
  await restarted.applyAction(undo(other.id));
  assert.equal((await readFile(path, "utf8")).includes(source), false);
  await restarted.applyAction(toReview());
  assert.equal((await readFile(path, "utf8")).split(source).length - 1, 1);
  assert.deepEqual((await inbox()).archivedIds, [first]);
});

for (const edit of ["改写原句", "增补子项", "旧版无定位", "复制标识"] as const) {
  test("周复盘不越界：" + edit + "，取消时两处都不变，明确保留后不再叠写", async t => {
    const { open, inbox, inboxPath } = await fixture(t);
    const out = await open().applyAction(toReview());
    const { id, reviewFilePath: path } = out.snapshot.flowLedger![0]!;
    const before = await readFile(path!, "utf8");
    const edited = edit === "改写原句" ? before.replace(source, "用户亲自改写，不能删")
      : edit === "增补子项" ? before + "    - 仅用户知道的细节\n"
      : edit === "复制标识" ? before + before
      : before.replace(/^ +id:: .*$/gmu, "");
    if (edit === "旧版无定位") {
      const legacy = await inbox();
      const row = out.snapshot.flowLedger![0]!;
      delete row.targetId;
      legacy.flowLedger = [row];
      await writeFile(inboxPath, JSON.stringify(legacy));
    }
    await writeFile(path!, edited);
    const archived = await readFile(inboxPath, "utf8");
    const reboot = open();
    const conflict = await reboot.applyAction(undo(id));
    assert.equal(conflict.snapshot.ledgerConflict?.entryId, id);
    assert.match(conflict.snapshot.ledgerConflict.message, /复盘/u);
    assert.equal(await readFile(inboxPath, "utf8"), archived);
    assert.equal(await readFile(path!, "utf8"), edited);
    await reboot.applyAction(undo(id, true));
    assert.deepEqual((await inbox()).archivedIds, []);
    await assert.rejects(open().applyAction(toReview()), /已有|已经|保留/u);
    assert.equal(await readFile(path!, "utf8"), edited);
  });
}

test("原卡已从外部移走时不声称恢复，更不删除复盘", async t => {
  const { open, inboxDirectory, inbox } = await fixture(t);
  const hub = open();
  const out = await hub.applyAction(toReview());
  const { id, reviewFilePath: path } = out.snapshot.flowLedger![0]!;
  const before = await readFile(path!, "utf8");
  await rm(join(inboxDirectory, first + ".json"));
  await assert.rejects(hub.applyAction(undo(id)), /收件|原卡/u);
  assert.equal(await readFile(path!, "utf8"), before);
  assert.deepEqual((await inbox()).archivedIds, [first]);
});

test("从收件替换日项，连同被换下的安排一并核对后再还原", async t => {
  const { open, time, inbox } = await fixture(t);
  const hub = open();
  const before = await hub.applyAction({
    type: "time", action: { type: "place-day-item", title: "去调度室", slotId: "morning" },
  });
  const old = (await time()).dayItems[0]!;
  const action = {
    type: "time", action: {
      type: "place-day-item", title: source, slotId: "morning", date: before.snapshot.time!.today,
      sourceInboxId: first, overflowMode: "replace", replaceItemId: old.id,
    },
  } as const;
  const moved = await hub.applyAction(action);
  const entry = moved.snapshot.flowLedger![0]!;
  assert.equal(entry.destination, "day-slot");
  const rows = (await time()).dayItems;
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.id, entry.targetId);
  assert.notEqual(rows[1]!.date, old.date);
  const restored = await open().applyAction(undo(entry.id));
  assert.equal(restored.snapshot.ledgerConflict, undefined);
  assert.deepEqual((await time()).dayItems, [old]);
  assert.deepEqual((await inbox()).archivedIds, []);
  const redo = open();
  const again = await redo.applyAction(action);
  await redo.applyAction({ type: "time", action: { type: "toggle-day-item-done", itemId: old.id } });
  const edited = await time();
  const conflict = await redo.applyAction(undo(again.snapshot.flowLedger![0]!.id));
  assert.ok(conflict.snapshot.ledgerConflict);
  assert.deepEqual(await time(), edited);
});

test("断档预览过期时 Companion 拒绝批量处理，不报告成功", async t => {
  const { open } = await fixture(t);
  const hub = open();
  const plan = await hub.applyAction(toWeek());
  await assert.rejects(hub.applyAction({
    type: "time", action: {
      type: "ack-workbench-restart", settleCarryoverToWeek: true, expectedWeekOpenCount: 0,
      expectedCarryoverIds: [], expectedToday: plan.snapshot.time!.today, expectedWeekKey: plan.snapshot.time!.weekKey,
    },
  }), { code: "TIME_ACTION_REJECTED" });
  assert.equal((await hub.snapshot()).time?.restartDismissedToday, false);
});

test("真实 iCloud 样本名从独立目录读回；重启后指纹与卡同时恢复", async t => {
  const { open, inbox, icloudInboxDirectory } = await fixture(t);
  await writeFile(join(icloudInboxDirectory, "20260101-080900.md"), "这个月别忘记确认潮窗");
  const firstHost = open();
  const id = (await firstHost.snapshot()).inbox.find(row => row.id.startsWith("icloud:"))!.id;
  const placed = await firstHost.applyAction(toReview(id));
  assert.equal((await inbox()).archivedSignatures.length, 1);
  const returned = await open().applyAction(undo(placed.snapshot.flowLedger![0]!.id));
  assert.equal(returned.snapshot.inbox.some(row => row.id === id), true);
  assert.equal((await inbox()).archivedSignatures.length, 0);
});

test("复盘原件没有末尾换行：原字节恢复，外部改动和过期写入不会被覆盖", async t => {
  const { open, stageWorkspaceDirectory, inboxPath } = await fixture(t);
  const path = join(stageWorkspaceDirectory, "复盘___" + isoWeekKeyFromMs(Date.now()) + ".md");
  const original = "- 今日潮窗\r\n  - 我亲自写的字";
  await writeFile(path, original);
  const hub = open();
  const out = await hub.applyAction(toReview());
  await hub.applyAction(undo(out.snapshot.flowLedger![0]!.id));
  assert.equal(await readFile(path, "utf8"), original);
  const last = await readFile(inboxPath, "utf8");
  await assert.rejects(commitInboxFlow(inboxPath, JSON.parse(last), {
    path, before: original + "旧版", after: "不应写入",
  }), { code: "TIME_ACTION_REJECTED" });
  assert.equal(await readFile(path, "utf8"), original);
  assert.equal(await readFile(inboxPath, "utf8"), last);
});

test("两次原子替换之间意外停止：只在精确匹配的目标上补齐索引，重启不重写复盘", async t => {
  const { open, inboxPath, stateDirectory, inbox } = await fixture(t);
  const saved = await open().applyAction(toReview());
  const path = saved.reviewFilePath!;
  const once = await readFile(path, "utf8");
  const nextInbox = await inbox();
  const marker = join(stateDirectory, "stage-inbox-transfer.json");
  await writeFile(marker, JSON.stringify({
    file: basename(path), pathHash: digest(path), oldTarget: null, newTarget: digest(once), oldInbox: null, nextInbox,
  }));
  await rm(inboxPath);
  const reopened = open();
  assert.equal((await reopened.snapshot()).inbox.some(row => row.id === first), false);
  assert.deepEqual(await inbox(), nextInbox);
  await assert.rejects(readFile(marker, "utf8"), { code: "ENOENT" });
  await assert.rejects(reopened.applyAction(toReview()), /已经/u);
  assert.equal(await readFile(path, "utf8"), once);
});

test("另一编辑器在最终发布前同目录换入新文件：收件未变，原处完整保留外部版本", async t => {
  const { open, inboxPath, stageWorkspaceDirectory } = await fixture(t);
  const hub = open();
  const result = await hub.applyAction(toReview());
  const path = result.reviewFilePath!;
  const state = await readFile(inboxPath, "utf8");
  const competing = join(stageWorkspaceDirectory, "editor.tmp");
  const replacement = (await readFile(path, "utf8")).replace(source, "同步工具刚刚保存的新版本");
  await writeFile(competing, replacement);
  const { rename, link } = fs;
  let saved = false;
  const compete = async (destination: unknown) => {
    if (!saved && destination === path) {
      saved = true;
      await rename(competing, path);
    }
  };
  // Exercise a real atomic save in the gap, not just an edit before the click.
  fs.rename = async (from, to) => { await compete(to); await rename(from, to); };
  fs.link = async (from, to) => { await compete(to); await link(from, to); };
  syncBuiltinESMExports();
  try {
    await assert.rejects(hub.applyAction(undo(result.snapshot.flowLedger![0]!.id)), /同步|改动|变化/u);
  } finally {
    fs.rename = rename;
    fs.link = link;
    syncBuiltinESMExports();
  }
  assert.equal(saved, true);
  assert.equal(await readFile(path, "utf8"), replacement);
  assert.equal(await readFile(inboxPath, "utf8"), state);
  assert.equal((await open().snapshot()).inbox.some(row => row.id === first), false);
});

test("索引已经提交、只漏清理标记：以后人工改写的文件优先，不重放旧目标", async t => {
  const { open, inbox, stateDirectory } = await fixture(t);
  const saved = await open().applyAction(toReview());
  const path = saved.reviewFilePath!;
  const once = await readFile(path, "utf8");
  const nextInbox = await inbox();
  const marker = join(stateDirectory, "stage-inbox-transfer.json");
  await writeFile(marker, JSON.stringify({
    file: basename(path), pathHash: digest(path), oldTarget: null, newTarget: digest(once), oldInbox: null, nextInbox,
  }));
  const newer = once + "\n- 次日补录的现场意见\n";
  await writeFile(path, newer);
  await open().snapshot();
  assert.deepEqual(await inbox(), nextInbox);
  assert.equal(await readFile(path, "utf8"), newer);
  await assert.rejects(readFile(marker, "utf8"), { code: "ENOENT" });
});

test("周项排进日程又挪到明晚：撤回原收件不能连带动这条日程", async t => {
  const { open, time, inbox } = await fixture(t);
  const hub = open();
  const result = await hub.applyAction(toWeek());
  const entry = result.snapshot.flowLedger![0]!;
  await hub.applyAction({
    type: "time", action: { type: "place-day-item", title: source, slotId: "morning", weekMoveId: entry.targetId! },
  });
  const id = (await time()).dayItems[0]!.id;
  const date = result.snapshot.time!.tomorrowDate;
  await hub.applyAction({ type: "time", action: { type: "move-day-item", itemId: id, date, slotId: "evening" } });
  const moved = await time();
  assert.equal(moved.dayItems[0]!.date, date);
  assert.equal(moved.dayItems[0]!.slotId, "evening");
  const reopened = open();
  const refused = await reopened.applyAction(undo(entry.id));
  assert.match(refused.snapshot.ledgerConflict?.message ?? "", /已排进日程.*保留安排/u);
  assert.deepEqual(await time(), moved);
  assert.deepEqual((await inbox()).archivedIds, [first]);
  await reopened.applyAction(undo(entry.id, true));
  assert.deepEqual(await time(), moved);
  assert.deepEqual((await inbox()).archivedIds, []);
});

test("换名字后意外中止：首次读时间的 MCP 和工作台都必须见到恢复的原周计划", async t => {
  const { open, timePath, inboxPath, stateDirectory, inbox } = await fixture(t);
  const hub = open();
  await hub.applyAction({ type: "time", action: { type: "add-week-move", title: "原来的安排" } });
  const original = await readFile(timePath, "utf8");
  await hub.applyAction(toWeek());
  const changed = await readFile(timePath, "utf8");
  const nextInbox = await inbox();
  const nonce = randomUUID();
  const marker = join(stateDirectory, "stage-inbox-transfer.json");
  const saved = join(stateDirectory, ".flow-" + nonce + ".previous");
  const stage = join(stateDirectory, ".flow-" + nonce + ".tmp");
  await writeFile(marker, JSON.stringify({
    nonce, file: basename(timePath), pathHash: digest(timePath), oldTarget: digest(original), newTarget: digest(changed),
    oldInbox: null, nextInbox,
  }));
  await rm(inboxPath);
  await fs.rename(timePath, stage);
  await writeFile(saved, original);
  const reopened = open();
  const mcp = await reopened.getTimeHub().snapshot();
  assert.deepEqual(mcp.weekMoves.map(row => row.title), ["原来的安排"]);
  const workbench = await reopened.snapshot();
  assert.deepEqual(workbench.time!.weekMoves, mcp.weekMoves);
  assert.ok(workbench.inbox.some(row => row.id === first));
  assert.equal(await readFile(timePath, "utf8"), original);
  for (const path of [stage, saved, marker, inboxPath]) await assert.rejects(readFile(path), { code: "ENOENT" });
});

test("发布后、清理临时名字前中止：保留完整复盘、补齐一次索引", async t => {
  const { open, stageWorkspaceDirectory, stateDirectory, inboxPath, inbox } = await fixture(t);
  const result = await open().applyAction(toReview());
  const path = result.reviewFilePath!;
  const changed = await readFile(path, "utf8");
  const nonce = randomUUID();
  const marker = join(stateDirectory, "stage-inbox-transfer.json");
  const stage = join(stageWorkspaceDirectory, ".flow-" + nonce + ".tmp");
  await writeFile(marker, JSON.stringify({
    nonce, file: basename(path), pathHash: digest(path), oldTarget: null, newTarget: digest(changed),
    oldInbox: null, nextInbox: await inbox(),
  }));
  await rm(inboxPath);
  await fs.link(path, stage);
  const restored = await open().snapshot();
  assert.deepEqual((await inbox()).archivedIds, [first]);
  assert.equal(restored.flowLedger?.length, 1);
  assert.equal(await readFile(path, "utf8"), changed);
  assert.equal((await fs.stat(path)).nlink, 1);
  for (const candidate of [marker, stage]) await assert.rejects(readFile(candidate), { code: "ENOENT" });
});

test("已拖入领域的原卡：只能明确保留领域记录后放回，去向过期也不会再次消失", async t => {
  const { open, stateDirectory, inboxPath, inbox } = await fixture(t);
  const areas = join(stateDirectory, "stage-areas.json");
  await writeFile(areas, JSON.stringify({
    schemaVersion: 1, areas: [{ id: "pier", name: "码头", workKeys: [] }], advancements: [], updatedAt: Date.now(),
  }));
  const drop = { type: "drop-inbox", inboxId: first, areaId: "pier" } as const;
  const hub = open();
  const placed = await hub.applyAction(drop);
  const row = placed.snapshot.flowLedger![0]!;
  const before = await readFile(areas, "utf8");
  const recorded = await readFile(inboxPath, "utf8");
  const conflict = await hub.applyAction(undo(row.id));
  assert.match(conflict.snapshot.ledgerConflict?.message ?? "", /保留领域记录.*放回收件/u);
  assert.equal(await readFile(inboxPath, "utf8"), recorded);
  assert.equal(await readFile(areas, "utf8"), before);
  await hub.applyAction(undo(row.id, true));
  assert.deepEqual((await inbox()).archivedIds, []);
  const afterExpiry = await inbox();
  afterExpiry.flowLedger = [];
  await writeFile(inboxPath, JSON.stringify(afterExpiry));
  const restored = open();
  assert.ok((await restored.snapshot()).inbox.some(item => item.id === first));
  assert.equal(await readFile(areas, "utf8"), before);
  await assert.rejects(restored.applyAction(drop));
  assert.equal(await readFile(areas, "utf8"), before);
});

test("中止期间外部编辑器接管复盘路径：保留新文件和未核对标记，拒绝自动补写", async t => {
  const { open, stageWorkspaceDirectory, stateDirectory, inboxPath, inbox } = await fixture(t);
  const result = await open().applyAction(toReview());
  const path = result.reviewFilePath!;
  const proposed = await readFile(path, "utf8");
  const nonce = randomUUID();
  const marker = join(stateDirectory, "stage-inbox-transfer.json");
  const stage = join(stageWorkspaceDirectory, ".flow-" + nonce + ".tmp");
  const saved = join(stageWorkspaceDirectory, ".flow-" + nonce + ".previous");
  const old = "原先的周记";
  const foreign = "我先手动写下的周记";
  const payload = JSON.stringify({
    nonce, file: basename(path), pathHash: digest(path), oldTarget: digest(old), newTarget: digest(proposed),
    oldInbox: null, nextInbox: await inbox(),
  });
  await writeFile(marker, payload);
  await rm(inboxPath);
  await fs.rename(path, stage);
  await writeFile(saved, old);
  await writeFile(path, foreign);
  await assert.rejects(open().snapshot(), { code: "TIME_WRITE_FAILED" });
  assert.equal(await readFile(path, "utf8"), foreign);
  assert.equal(await readFile(marker, "utf8"), payload);
  await assert.rejects(readFile(inboxPath), { code: "ENOENT" });
});

for (const configured of [false, true]) test("切图谱期间绝不采用旧的日记来源或旧路径：" + configured, async t => {
  const d = await fixture(t, configured);
  const graph = (name: string) => ({ graphId: "graph:" + name, graphName: name, graphPath: join(d.root, name) });
  const a = graph("a");
  const b = graph("b");
  const signal = (blockUuid: string) => ({ blockUuid, text: blockUuid, journalDate: "2026-12-16", pageName: "今", updatedAt: Date.now() });
  for (const scope of [a, b]) await mkdir(join(scope.graphPath, "pages"), { recursive: true });
  const hub = d.open();
  await hub.reportActiveGraph(a);
  await hub.publishJournalSignals({ ...a, signals: [signal("old-entry"), signal("old-visible")] });
  const aReview = await hub.applyAction(toReview("logseq-block:old-entry"));
  const aPath = aReview.reviewFilePath!;
  const aEntry = aReview.snapshot.flowLedger![0]!;
  const bytes = await readFile(aPath, "utf8");
  await hub.reportActiveGraph(b);
  const before = await readFile(d.inboxPath, "utf8");
  const switched = d.open();
  await assert.rejects(switched.applyAction(toReview("logseq-block:old-visible")), { code: "GRAPH_SCOPE_CHANGED" });
  await assert.rejects(switched.applyAction(undo(aEntry.id)), { code: "GRAPH_SCOPE_CHANGED" });
  assert.equal(await readFile(d.inboxPath, "utf8"), before);
  assert.equal(await readFile(aPath, "utf8"), bytes);
  assert.equal((await switched.snapshot()).inbox.some(i => i.id === "logseq-block:old-visible"), false);
  // A current global inbox card may be placed during B's Journal-loading gap.
  const fresh = await switched.applyAction(toReview());
  const bPath = fresh.reviewFilePath!;
  assert.ok(bPath.startsWith((configured ? d.stageWorkspaceDirectory : join(b.graphPath, "pages", "stage-reviews")) + "/"));
  await switched.applyAction(undo(fresh.snapshot.flowLedger![0]!.id));
  await switched.publishJournalSignals({ ...b, signals: [signal("new-visible")] });
  await switched.publishJournalSignals({ ...a, signals: [signal("late-old")] });
  const current = await switched.applyAction(toReview("logseq-block:new-visible"));
  assert.equal(current.reviewFilePath, bPath);
  const reopened = d.open();
  await reopened.applyAction(undo(current.snapshot.flowLedger![0]!.id));
  assert.equal(await readFile(aPath, "utf8"), bytes);
  await reopened.reportActiveGraph({});
  await assert.rejects(reopened.applyAction(toReview("logseq-block:new-visible")), { code: "GRAPH_SCOPE_CHANGED" });
  await reopened.reportActiveGraph(a);
  await reopened.publishJournalSignals({ ...a, signals: [signal("old-entry")] });
  await reopened.applyAction(undo(aEntry.id));
  assert.equal((await readFile(aPath, "utf8")).includes("old-entry"), false);
});

for (const ackFirst of [false, true]) test("收件归档与 Logseq 回收确认交错：" + ackFirst, async t => {
  const d = await fixture(t);
  const hub = d.open();
  const graphId = "graph:camera";
  await hub.reportActiveGraph({ graphId });
  await hub.publishJournalSignals({ graphId, graphName: "演练", signals: [] });
  const card = await hub.mcpCaptureInbox({ text: source, sourceAgent: "复核", waitOnlineMs: 0 });
  const blockUuid = "landed-1";
  const canonical = "logseq-block:" + blockUuid;
  const ack = () => hub.ackPendingJournalCapture({
    captureId: card.captureId, blockUuid, graphId, journalDate: card.journalDate, pageName: "今天",
  });
  const move = () => hub.applyAction(toReview(card.inboxId));
  const rename = fs.rename;
  const link = fs.link;
  let hit!: () => void;
  let release!: () => void;
  const reached = new Promise<void>(resolve => { hit = resolve; });
  const gated = new Promise<void>(resolve => { release = resolve; });
  const dest = ackFirst ? join(d.stateDirectory, "stage-journal-signals.json")
    : join(d.stageWorkspaceDirectory, "复盘___" + isoWeekKeyFromMs(Date.now()) + ".md");
  const waitAt = async (path: unknown) => { if (path === dest) { hit(); await gated; } };
  fs.rename = async (from, to) => { if (ackFirst) await waitAt(to); await rename(from, to); };
  fs.link = async (from, to) => { if (!ackFirst) await waitAt(to); await link(from, to); };
  syncBuiltinESMExports();
  let result: Awaited<ReturnType<typeof move>>;
  try {
    const started = ackFirst ? ack() : move();
    await reached;
    const racing = ackFirst ? move() : ack();
    const both = Promise.allSettled([started, racing]);
    await new Promise(resolve => setTimeout(resolve, 30));
    release();
    const [one, two] = await both;
    if (one.status === "rejected") throw one.reason;
    if (two.status === "rejected") throw two.reason;
    result = (ackFirst ? two.value : one.value) as Awaited<ReturnType<typeof move>>;
  } finally {
    release();
    fs.rename = rename;
    fs.link = link;
    syncBuiltinESMExports();
  }
  assert.equal((await hub.snapshot()).inbox.some(item => item.id === card.inboxId || item.id === canonical), false);
  await assert.rejects(hub.applyAction(toReview(canonical)), /已经/u);
  assert.equal((await readFile(result.reviewFilePath!, "utf8")).split(source).length - 1, 1);
  const restored = await d.open().applyAction(undo(result.snapshot.flowLedger![0]!.id));
  assert.deepEqual(restored.snapshot.inbox.filter(item => item.id === card.inboxId || item.id === canonical).map(i => i.id), [canonical]);
});
