import test from "node:test";
import assert from "node:assert/strict";
import { computeTone, formatRecencyLabel } from "../src/pulse.ts";
import { parseChildKeys } from "../src/project-children.ts";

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
