import assert from "node:assert/strict";
import test from "node:test";
import { createDeskHistory, deskLabel, planRoot, sameAddress, type DeskAddress, type DeskFrame } from "../src/stage-navigation.ts";
import { closureGroup, closurePane, closureRow } from "../src/closure-pane.ts";

const morning: DeskAddress = { mode: "morning", plan: planRoot("season"), day: "today" };
const areas: DeskAddress = { ...morning, mode: null };
const plan: DeskAddress = { ...areas, plan: planRoot("today") };
const diary: DeskAddress = { ...morning, mode: "reflect" };
const frame = (address: DeskAddress): DeskFrame => ({
  address, date: "2026-12-16", item: "item:12", inbox: null,
  bookmark: { focus: undefined, side: "overview", scroll: [43], open: [] },
});

test("the path keeps places with their context, never the data or an extra visit to the same paper", () => {
  const stack = createDeskHistory();
  assert.equal(stack.enter(frame(morning), morning), false);
  assert.equal(stack.previous, undefined);
  stack.enter(frame(morning), plan);
  const tomorrow: DeskAddress = { ...plan, day: "tomorrow" };
  assert.equal(sameAddress(plan, tomorrow), false);
  stack.enter(frame(plan), tomorrow);
  stack.enter(frame(tomorrow), diary);
  const last = stack.leave()!;
  assert.equal(deskLabel(last.address), "明日安排");
  assert.equal(last.item, "item:12");
  assert.deepEqual(last.bookmark.scroll, [43]);
  stack.rollback(last);
  assert.equal(stack.leave(), last);
  assert.equal(deskLabel(stack.leave()!.address), "今日安排");
  assert.equal(deskLabel(stack.leave()!.address), "晨间定调");
  assert.equal(stack.leave(), undefined);
});

test("an explicit parent breadcrumb must never jump back inside its child", () => {
  const stack = createDeskHistory();
  const area: DeskAddress = { ...areas, plan: { ...areas.plan, zoomLevel: 1, areaId: "port" } };
  const project: DeskAddress = { ...area, plan: { ...area.plan, zoomLevel: 2, projectWorkKey: "bridge" } };
  stack.enter(frame(morning), areas);
  stack.enter(frame(areas), area);
  stack.enter(frame(area), project);
  stack.enter(frame(project), areas);
  assert.equal(stack.previous?.address, morning);
  stack.clear();
  assert.equal(stack.leave(), undefined);
});

test("inventory and side names escape raw graph text; only the focused fragment may be refreshed", () => {
  const title = '“<script>” & "<!--decision-end-->"';
  const row = closureRow(title, title, true, title, title);
  const html = closurePane(closureGroup(title, [row], title), "<p>停点</p>", title);
  assert.doesNotMatch(html, /<script>|data-closure-id="“</u);
  assert.match(html, /aria-pressed="true" tabindex="0"/u);
  assert.match(html, /<!--decision-start--><p>停点<\/p><!--decision-end-->/u);
  assert.equal(html.split("<!--decision-end-->").length, 2);
});
