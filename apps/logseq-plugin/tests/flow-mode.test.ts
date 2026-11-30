import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { Window } from "happy-dom";
import { FlowMode } from "../src/features/stage/flow-mode.ts";

test("FlowMode activates only during focus, uses host doc.defaultView timers, respects IME, and restores on top-edge mouse or Esc", async () => {
  const host = new Window();
  const doc = host.document as unknown as Document;
  doc.body.innerHTML = `
    <main id="main-content-container">
      <div class="ls-block" blockid="parent-1">
        <div class="block-main-container">父级大纲</div>
        <div class="block-children-container">
          <div class="ls-block" blockid="child-active">
            <div class="block-main-container"><div class="editor-wrapper"><textarea></textarea></div></div>
          </div>
          <div class="ls-block" blockid="child-sibling">
            <div class="block-main-container">无关同级块</div>
          </div>
        </div>
      </div>
    </main>
  `;

  let hostTimerCalls = 0;
  const origSetTimeout = host.setTimeout.bind(host);
  (host as unknown as { setTimeout: typeof setTimeout }).setTimeout = ((fn: () => void, ms?: number) => {
    hostTimerCalls += 1;
    return origSetTimeout(fn, ms);
  }) as unknown as typeof setTimeout;

  let mouseMoveAdds = 0;
  let mouseMoveRemoves = 0;
  const origAdd = doc.addEventListener.bind(doc);
  const origRemove = doc.removeEventListener.bind(doc);
  doc.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
    if (type === "mousemove") mouseMoveAdds++;
    return origAdd(type, listener, opts);
  }) as typeof doc.addEventListener;
  doc.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | EventListenerOptions) => {
    if (type === "mousemove") mouseMoveRemoves++;
    return origRemove(type, listener, opts);
  }) as typeof doc.removeEventListener;

  const flow = new FlowMode(doc, 20);
  try {
    const editor = doc.querySelector<HTMLTextAreaElement>("textarea")!;
    const parentBlock = doc.querySelector<HTMLElement>('[blockid="parent-1"]')!;
    const childActive = doc.querySelector<HTMLElement>('[blockid="child-active"]')!;
    const childSibling = doc.querySelector<HTMLElement>('[blockid="child-sibling"]')!;
    const childrenContainer = doc.querySelector<HTMLElement>(".block-children-container")!;
    editor.focus();

    // 0. Outside flow -> ZERO mousemove listener attached
    assert.equal(mouseMoveAdds, 0, "mousemove must not be bound before entering tc-in-flow");

    // 1. Not in focus -> typing NEVER triggers tc-in-flow
    editor.dispatchEvent(new host.Event("input", { bubbles: true }) as unknown as Event);
    await delay(35);
    assert.equal(flow.isInFlow, false);
    assert.equal(hostTimerCalls, 0);
    assert.equal(mouseMoveAdds, 0);

    // 2. Focus active -> typing enters tc-in-flow & tc-para-focus via host window timer
    flow.setActive(true);
    assert.equal(doc.body.classList.contains("tc-flow-active"), true);
    assert.equal(mouseMoveAdds, 0, "focus active alone must not bind mousemove until tc-in-flow");
    editor.dispatchEvent(new host.Event("input", { bubbles: true }) as unknown as Event);
    assert.equal(hostTimerCalls, 1, "Debounce timer must bind to visible host doc.defaultView");
    assert.equal(flow.isInFlow, false);
    await delay(35);
    assert.equal(flow.isInFlow, true);
    assert.equal(doc.body.classList.contains("tc-para-focus"), true);
    assert.equal(mouseMoveAdds, 1, "mousemove binds only after entering tc-in-flow");

    // Ancestor chain class tagging: parent-1 and child-active carry .tc-flow-branch, sibling does not
    assert.equal(parentBlock.classList.contains("tc-flow-branch"), true);
    assert.equal(childActive.classList.contains("tc-flow-branch"), true);
    assert.equal(childSibling.classList.contains("tc-flow-branch"), false);
    assert.equal(childrenContainer.classList.contains("tc-flow-has-editor"), true);

    // 3. Toggle 逐段聚焦 off and back on
    assert.equal(flow.toggleParagraphFocus(), false);
    assert.equal(doc.body.classList.contains("tc-para-focus"), false);
    assert.equal(parentBlock.classList.contains("tc-flow-branch"), false);
    assert.equal(childActive.classList.contains("tc-flow-branch"), false);
    assert.equal(flow.toggleParagraphFocus(), true);
    assert.equal(doc.body.classList.contains("tc-para-focus"), true);
    assert.equal(parentBlock.classList.contains("tc-flow-branch"), true);
    assert.equal(childActive.classList.contains("tc-flow-branch"), true);

    // 4. IME composition guards Esc from prematurely cancelling flow
    editor.dispatchEvent(new host.CompositionEvent("compositionstart", { bubbles: true }) as unknown as Event);
    editor.dispatchEvent(new host.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event);
    assert.equal(flow.isInFlow, true);
    editor.dispatchEvent(new host.CompositionEvent("compositionend", { bubbles: true }) as unknown as Event);

    // 5. Mouse moving to top edge (<= 44px) restores chrome, removes mousemove, and cleans flow classes
    doc.dispatchEvent(new host.MouseEvent("mousemove", { clientY: 32 }) as unknown as Event);
    assert.equal(flow.isInFlow, false);
    assert.equal(mouseMoveRemoves, 1, "mousemove must detach immediately upon leaving tc-in-flow");
    assert.equal(parentBlock.classList.contains("tc-flow-branch"), false);
    assert.equal(childActive.classList.contains("tc-flow-branch"), false);
    assert.equal(childrenContainer.classList.contains("tc-flow-has-editor"), false);

    // 6. Leaving focus cancels pending debounce timer and strips all classes
    editor.dispatchEvent(new host.Event("input", { bubbles: true }) as unknown as Event);
    flow.setActive(false);
    await delay(35);
    assert.equal(flow.isInFlow, false);
    assert.equal(doc.body.classList.contains("tc-flow-active"), false);
    assert.equal(doc.body.classList.contains("tc-para-focus"), false);

    // 7. Nested paragraph spotlight CSS has ZERO :has() rules and uses O(1) branch classes
    const css = doc.getElementById("tc-paper-flow-style")?.textContent ?? "";
    assert.equal(css.includes(":has("), false, "FlowMode CSS must contain zero :has() selectors");
    assert.match(css, /\.tc-flow-has-editor\)\s*>\s*\.ls-block:not\(\.tc-flow-branch\)/u);
    assert.match(css, /opacity:\s*0\.32/u);
  } finally {
    flow.dispose();
    await host.close();
  }
});
