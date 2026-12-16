import assert from "node:assert/strict";
import {test} from "node:test";
import {workKey, type CatalogWork} from "@task-copilot/contracts";
import type {ActiveFocusSession} from "@task-copilot/stage-runtime";
import {explicitJournalDay, focusSessionForGraph} from "../src/features/stage/host-navigation.ts";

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

test("invalid civil dates never stand for today's Journal", () => {
  assert.equal(explicitJournalDay("2026-12-16"), 20261216);
  assert.equal(explicitJournalDay("2028-02-29"), 20280229);
  for (const bad of ["","2026-02-29","2026-13-01","2026-04-31"," 2026-12-16","明天"]) {
    assert.equal(explicitJournalDay(bad),null);
  }
});
