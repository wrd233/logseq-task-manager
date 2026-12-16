import assert from "node:assert/strict";
import {test} from "node:test";
import {workKey, type CatalogWork} from "@task-copilot/contracts";
import type {ActiveFocusSession} from "@task-copilot/stage-runtime";
import {appendVerifiedTodo, advancementTarget, explicitJournalDay, focusSessionForGraph} from "../src/features/stage/host-navigation.ts";

const candidate: CatalogWork = {
  title: "重名的项目", objectType: "project", location: "pages/example.md", updatedAt: 1,
  workRef: {kind: "logseq", graphId: "qa-alpha", sourceKind: "block", rootUuid: "10000000-0000-4000-8000-000000000001"},
};
const session: ActiveFocusSession = {
  id:"s", title:candidate.title, slotId:"morning", roleLabel:"主线", date:"2026-12-16",
  status:"running",startedAt:0,resumedAt:0,accumulatedSeconds:0,
};

test("an unstamped session needs an exact same-graph identity, not a title", () => {
  const catalog = {graphId: "qa-alpha", works:[candidate]};
  assert.equal(focusSessionForGraph(session, "qa-alpha", catalog), null);
  const keyed = {...session, projectWorkKey:workKey(candidate.workRef)};
  assert.deepEqual(focusSessionForGraph(keyed, "qa-alpha", catalog)?.workRef, candidate.workRef);
  assert.equal(focusSessionForGraph(keyed, "qa-other", catalog), null);
  assert.equal(focusSessionForGraph({...keyed, workRef:candidate.workRef}, "qa-other", catalog), null);
});


test("a mismatched project reference cannot outrank the key of a saved session", () => {
  const ref = candidate.workRef;
  assert.equal(focusSessionForGraph({ ...session, workRef: ref, projectWorkKey: "another" }, "qa-alpha"), null);
});

test("a promoted item can only select its own project or its exact area source", () => {
  const item = { areaId: "a", projectWorkKey: workKey(candidate.workRef) };
  const project = { ...candidate, workKey: item.projectWorkKey };
  const area = { id: "a", name: "设备", areaWorkRef: { kind: "logseq", sourceKind: "page", graphId: "qa-alpha", rootUuid: "fixed" } } as const;
  assert.equal(advancementTarget(item, project, area).workRef, candidate.workRef);
  for (const mismatch of [null, { ...project, workKey: "different" }, { ...project, workRef: area.areaWorkRef }]) {
    assert.throws(() => advancementTarget(item, mismatch, area), /项目/);
  }
  const areaItem = { ...item, projectWorkKey: null };
  assert.equal(advancementTarget(areaItem, project, area).workRef, area.areaWorkRef);
  assert.throws(() => advancementTarget(areaItem, project, { ...area, id: "other" }), /领域/);
  assert.throws(() => advancementTarget(areaItem, null), /领域/);
});

test("TODO write rechecks the native owner and rereads its real parent; mismatches do not silently succeed", async t => {
  const previous = globalThis.logseq;
  t.after(() => { globalThis.logseq = previous; });
  const owner = { uuid: "fixed", id: 2 };
  const writes: string[] = [];
  let parent = owner.id;
  let live = owner;
  const text = "TODO 核对领用";
  const write = async (target: string, body: string) => {
    assert.equal(body, text);
    writes.push(target);
    return { uuid: "created" };
  };
  globalThis.logseq = { Editor: {
    getPage: async () => live,
    getBlock: async (uuid: string) => uuid === "created" ? { uuid, content: text, parent: { id: parent } } : owner,
    appendBlockInPage: write, insertBlock: write,
  } } as unknown as typeof logseq;
  const source = { graphId: "qa-alpha", rootUuid: owner.uuid };
  const page = { ...source, kind: "page" as const, pageName: "改名后的页面" };
  await appendVerifiedTodo(page, text, async () => true);
  await appendVerifiedTodo(source, text, async () => true);
  live = { ...owner, uuid: "same-title-different-page" };
  await assert.rejects(appendVerifiedTodo(page, text, async () => true), /未写入/);
  await assert.rejects(appendVerifiedTodo(source, text, async () => false), /未写入/);
  assert.deepEqual(writes, [page.pageName, owner.uuid]);
  parent = 3;
  await assert.rejects(appendVerifiedTodo(source, text, async () => true), /未能确认/);
  assert.deepEqual(writes, [page.pageName, owner.uuid, owner.uuid]);
});

test("invalid civil dates never stand for today's Journal", () => {
  assert.equal(explicitJournalDay("2026-12-16"), 20261216);
  assert.equal(explicitJournalDay("2028-02-29"), 20280229);
  for (const bad of ["","2026-02-29","2026-13-01","2026-04-31"," 2026-12-16","明天"]) {
    assert.equal(explicitJournalDay(bad),null);
  }
});
