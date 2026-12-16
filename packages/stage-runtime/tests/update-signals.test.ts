import test from "node:test";
import assert from "node:assert/strict";
import { computeTone, formatRecencyLabel } from "../src/pulse.ts";
import type { CatalogSnapshot } from "@task-copilot/contracts";
import { StageEngine } from "../src/engine.ts";
import { parseChildKeys, renderProjectChildren } from "../src/project-children.ts";

test("timestamps describe edits, not progress or completion", () => {
  assert.equal(formatRecencyLabel(0, 22), "近 7 天 22 项有更新");
  assert.match(formatRecencyLabel(0), /有更新/);
  for (const days of [0, 1, 2, 7, 18, 999]) {
    const facts = [formatRecencyLabel(days)];
    for (const focusRole of ["main", "side", "maintenance"] as const) {
      facts.push(computeTone({ focusRole, recencyDays: days, inboxMatchCount: 0 }).signalLabel);
    }
    assert.doesNotMatch(facts.join(" "), /推进|完成|正常|静默|未动/);
  }
});

test("child routes preserve exact identities without delimiter guesses", () => {
  const keys = ['{"graphId":"a|b","rootUuid":"parent"}', '{"graphId":"a|b","rootUuid":"child"}'];
  assert.deepEqual(parseChildKeys(JSON.stringify(keys)), keys);
  for (const malformed of ["a|b", "{}", '["", "b"]', '["a", 1]', '["a","b","c"]']) {
    assert.deepEqual(parseChildKeys(malformed), []);
  }
});

function childCatalog(graphId: string, title: string, count: number): CatalogSnapshot {
  const graphName = "试验图", refreshedAt = 1_800_000_000_000;
  const ref = (rootUuid: string, sourceKind: "page" | "block") => ({ kind: "logseq" as const, graphId, rootUuid, sourceKind });
  return {
    schemaVersion: 1, graphId, graphName, refreshedAt,
    works: [
      { workRef: ref("area", "page"), title: "Area/现场", objectType: "Area", location: graphName + " / Area/现场", updatedAt: refreshedAt },
      { workRef: ref("page", "page"), title, objectType: "Project", location: graphName + " / " + title, updatedAt: refreshedAt, parentAreas: ["现场"] },
      ...Array.from({ length: count }, (_, i) => ({
        workRef: ref("task-" + i, "block"), title: graphId + " 核对 " + i, objectType: "任务",
        location: [graphName, title, "次日交接"].join(" / "), updatedAt: refreshedAt - i, parentAreas: ["现场"],
      })),
    ],
  };
}

function nestedPages(catalog: CatalogSnapshot[]) {
  const now = catalog[0]!.refreshedAt, engine = new StageEngine(undefined, now);
  const draft = engine.proposeAreas({ agent: "user", catalog }, now);
  engine.resolveProposals([{proposalId:draft.id,action:"accept"}], now);
  return engine.buildSnapshot(catalog, [], now).areas.flatMap(area => area.projects)
    .filter(project => project.workRef.kind === "logseq" && project.workRef.sourceKind === "page");
}

test("a project with nineteen tasks discloses thirteen more, not nineteen more", () => {
  const [page] = nestedPages([childCatalog("港口", "栈桥改造", 19)]);
  assert.equal(page!.childWorks.length, 19);
  const html = renderProjectChildren(page!, {logseq:true,dsh:"在 DSH 打开"}, value => value.replaceAll('"', "&quot;"));
  assert.equal((html.match(/data-tcs-l2-branch/gu) ?? []).length, 6);
  assert.match(html, /<summary>其余 13 项<\/summary>/u);
  assert.equal((html.match(/次日交接/gu) ?? []).length, 1, "identical facts belong to the group, not each of nineteen rows");
  const mixed = page!.childWorks.map((child, index) => index === 18 ? { ...child, pulseLabel: "8 天前更新" } : child);
  const varied = renderProjectChildren({workKey:page!.workKey,childWorks:mixed}, {logseq:true}, String);
  assert.equal((varied.match(/tcs-child-facts/gu) ?? []).length, 19, "even a folded exception needs its own evidence");
  assert.match(varied, /8 天前更新/u);
});

test("same-named pages in two graphs never receive each other's children", () => {
  const pages = nestedPages([childCatalog("甲", "巡检", 2), childCatalog("乙", "巡检", 3)]);
  assert.equal(pages.length, 2);
  for (const page of pages) {
    const graph = page.workRef.kind === "logseq" && page.workRef.graphId;
    assert.deepEqual(page.childWorks.map(child => child.workRef.kind === "logseq" && child.workRef.graphId),
      Array(graph === "甲" ? 2 : 3).fill(graph));
  }
});

test("a Logseq namespace and literal pipe in a page name are not location separators", () => {
  const title = "交接/夜班|应急";
  const [page] = nestedPages([childCatalog("甲", title, 2)]);
  assert.equal(page!.childWorks.length, 2);
  assert.equal(page!.childWorks[0]!.subtitle, "次日交接");
});
