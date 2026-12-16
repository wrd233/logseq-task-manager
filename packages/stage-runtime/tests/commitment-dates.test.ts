import assert from "node:assert/strict";
import test from "node:test";
import { StageEngine } from "../src/engine.ts";
import { TimeEngine } from "../src/time-engine.ts";
import { commitments } from "../src/attention-facts.ts";
import { promiseLine } from "../src/promise-line.ts";
import type { StageInboxRawItem } from "../src/types.ts";

const now = new Date(2026, 11, 16, 8).getTime();
const TODAY = "2026-12-16";
const make = (items: StageInboxRawItem[]) => new StageEngine().buildSnapshot([], items, now, undefined, undefined, new TimeEngine().buildSnapshot(now));
const inbox = (text: string, id: string, journalDate = TODAY) => ({
  id, text, status: "new", createdAt: now, updatedAt: now, journalDate, pocketHint: "commit" as const,
});

test("cross-year language stays relative to the original note; ambiguous or impossible deadlines keep the words", () => {
  const snap = make([
    inbox("答应小席明年 1 月 3 日回电", "next"),
    inbox("答应小席 2027 年 1 月 3 日回电", "iso"),
    inbox("答应小席后年2月29日回电", "leap"),
    inbox("答应小席明年2月29日回电", "bad"),
    inbox("答应小席 1 月 3 日回电", "implicit"),
    inbox("答应小席明天或后天回电", "either"),
    inbox("答应小席明日回电", "midnight", "2026-12-31"),
    inbox("答应小席 2027-01-03 或 2027-01-04 回电", "two"),
    inbox("答应小席明年底回电", "vague"),
  ]);
  const dates = Object.fromEntries(commitments(snap).map(p => [p.item.id, p.date]));
  assert.deepEqual(dates, { next: "2027-01-03", iso: "2027-01-03", leap: "2028-02-29",
    bad: undefined, implicit: undefined, either: undefined, midnight: "2027-01-01", two: undefined, vague: undefined });
  assert.match(promiseLine(make([inbox("答应小席明年 1 月 3 日回电", "new")])), /2027 年 1 月 3 日（周日）/u);
});

test("the timed promise for today comes before an old 'tomorrow', not three copies of the same sentence", () => {
  const snap = make([inbox("答应阿舟明天回电", "old", "2026-12-12"), inbox("答应老周今天 10:45 前交图", "late"),
    inbox("答应老邓今天 09:00 前交图", "first"), inbox("答应小王今天回复", "today"),
    inbox("答应老王明天交图", "future")]);
  const rows = commitments(snap);
  assert.deepEqual(rows.map(r => r.item.id), ["first", "late", "today", "future", "old"]);
  assert.equal(rows.at(-1)?.date, "2026-12-13");
  const html = promiseLine(snap);
  assert.equal(html.match(/答应老邓今天 09:00 前交图/gu)?.length, 1);
  assert.doesNotMatch(html, /看原话|未履约/u);
});

test("a relative date with an unparsed alternative is not presented as a settled appointment", () => {
  const snap = make([inbox("答应小席明年1月3日或4日回电", "either"), inbox("答应小席明年或后年 1 月 3 日回复", "year")]);
  assert.deepEqual(commitments(snap).map(row => row.date), [undefined, undefined]);
});
