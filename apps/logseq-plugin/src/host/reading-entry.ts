import { existingWorkPageMark, extractObjectNavigationLabel } from "../canonical-writing.ts";
import { hostDocument } from "./panel-host.ts";

const SCAN_DEBOUNCE_MS = 180;
const MAX_SAVED_BLOCKS = 2_000;
const CONTENT_ROOT_SELECTOR = "#main-content-container,.cp__right-sidebar";
const IGNORED_NODE_SELECTOR =
  "[data-work-reading],[data-work-dsh],.tc-free-tools,[data-tc-formal-marker],[data-tc-free-ignore],.tcs-lsq-focus-bar,.tcs-lsq-focus-slip,.tc-free-pad,.tc-free-blind";

function readHeadingText(heading: Element): string {
  let text = "";
  for (const child of Array.from(heading.childNodes)) {
    if (child.nodeType === 3) text += child.textContent ?? "";
    else if (child.nodeType === 1 && !(child as Element).matches("[data-work-reading],[data-work-dsh]")) {
      text += child.textContent ?? "";
    }
  }
  return text.trim();
}

function isRelevantReadingMutation(record: MutationRecord, doc: Document): boolean {
  const target = record.target as Element | null;
  if (!target || typeof target.closest !== "function") return false;
  if (target.closest(IGNORED_NODE_SELECTOR)) return false;

  const changedNodes = [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)];
  const inContentRoot = Boolean(target.closest(CONTENT_ROOT_SELECTOR));
  if (!inContentRoot) {
    const touchesContentRoot = changedNodes.some(
      (node) =>
        node.nodeType === 1
        && ((node as Element).matches(CONTENT_ROOT_SELECTOR) || Boolean((node as Element).querySelector?.(CONTENT_ROOT_SELECTOR))),
    );
    if (!touchesContentRoot) return false;
  }

  if (changedNodes.length > 0) {
    const ElementCtor = doc.defaultView?.Element;
    const allIgnored = changedNodes.every((node) => {
      if (node.nodeType === 1) return (node as Element).matches(IGNORED_NODE_SELECTOR);
      if (ElementCtor && node instanceof ElementCtor) return node.matches(IGNORED_NODE_SELECTOR);
      return false;
    });
    if (allIgnored) return false;
  }
  return true;
}

/** Navigation-only controls beside saved work titles. Never slot/replace a native body. */
export function installReadingEntries(open: (uuid: string) => Promise<void>, openPage: () => Promise<void>, fail: (error: unknown) => void, dsh?: {block(uuid: string): Promise<void>; page(): Promise<void>}) {
  const doc = hostDocument();
  let disposed = false, generation = 0, scheduled: ReturnType<typeof setTimeout> | null = null, scanning = false, again = false;
  let lastHeadingKey: string | null = null;
  let lastHeadingWasWork = false;
  const saved = new Map<string, string | null>();
  const cacheSet = (uuid: string, value: string | null) => {
    if (saved.has(uuid)) saved.delete(uuid);
    else if (saved.size >= MAX_SAVED_BLOCKS) {
      const oldest = saved.keys().next().value;
      if (oldest !== undefined) saved.delete(oldest);
    }
    saved.set(uuid, value);
  };
  const controls = new Set<HTMLElement>();
  const style = doc?.createElement("style");
  if (style) { style.dataset.workReadingStyle = "true"; style.textContent = "[data-work-reading],[data-work-dsh]{flex:none;font:inherit;font-size:12px;line-height:1.5;padding:0 6px;margin:0 6px;border:1px solid var(--ls-border-color,#ddd);border-radius:4px;color:var(--ls-link-text-color,#567969);background:transparent;cursor:pointer;align-self:flex-start}[data-work-reading]:focus-visible{outline:2px solid currentColor;outline-offset:2px}"; doc!.head.append(style); }
  const remove = (node: Element) => { node.querySelectorAll<HTMLElement>(":scope > [data-work-reading], :scope > [data-work-dsh]").forEach(control => { controls.delete(control); control.remove(); }); };
  const add = (parent: Element, key: string, title: string, run: () => Promise<void>) => {
    const existing = parent.querySelector<HTMLElement>(":scope > [data-work-reading]");
    if (existing?.dataset.workReading === key) { existing.setAttribute("aria-label", `阅读：${title}`); return; }
    remove(parent);
    const control = parent.ownerDocument.createElement("button"); control.type = "button";
    control.dataset.workReading = key; control.textContent = "阅读"; control.title = `阅读：${title}`; control.setAttribute("aria-label", control.title);
    // Prevent the browser/Logseq click boundary from blurring or saving a live textarea.
    for (const type of ["pointerdown", "mousedown"]) control.addEventListener(type, event => { event.preventDefault(); event.stopPropagation(); });
    control.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); if (!disposed) void run().catch(fail); });
    parent.append(control); controls.add(control);
    if (dsh && !parent.querySelector(':scope > [data-work-dsh]')) {
      const entry = parent.ownerDocument.createElement('button'); entry.type = 'button'; entry.dataset.workDsh = key; entry.textContent = '在 DSH 继续';
      for (const type of ['pointerdown', 'mousedown']) entry.addEventListener(type, event => {event.preventDefault();event.stopPropagation();});
      entry.onclick = event => {event.preventDefault();event.stopPropagation();void (key.startsWith('page:') ? dsh.page() : dsh.block(key)).catch(fail);};
      parent.append(entry); controls.add(entry);
    }

  };
  const scan = async () => {
    if (!doc || disposed) return;
    if (scanning) { again = true; return; }
    scanning = true; const ticket = generation;
    try {
      const blocks = Array.from(doc.querySelectorAll<HTMLElement>("#main-content-container .ls-block[blockid],.cp__right-sidebar .ls-block[blockid]")).slice(0, 500);
      let cursor = 0;
      await Promise.all(Array.from({length:Math.min(4,blocks.length)}, async () => {
        while (cursor < blocks.length && !disposed && ticket === generation) {
          const block = blocks[cursor++]!, uuid = block.getAttribute("blockid")!, main = block.querySelector(":scope > .block-main-container");
          if (!main) continue;
          const hasControl = Boolean(main.querySelector(":scope > [data-work-reading]"));
          const editor = main.querySelector<HTMLTextAreaElement>(".editor-wrapper textarea");
          const isEditing = Boolean(editor || main.querySelector(".editor-wrapper"));
          if (!hasControl) {
            if (isEditing) {
              if (!saved.has(uuid) && !(editor?.value ?? "").includes("[")) continue;
            } else {
              const contentNode = main.querySelector(".block-content");
              if (contentNode && !(contentNode.textContent ?? "").includes("[")) continue;
            }
          }
          if (!saved.has(uuid)) {
            const source = await logseq.Editor.getBlock(uuid);
            if (disposed || ticket !== generation) return;
            cacheSet(uuid, typeof source?.content === "string" ? source.content : null);
          }
          if (!block.isConnected || block.getAttribute("blockid") !== uuid) continue;
          const label = extractObjectNavigationLabel(saved.get(uuid) ?? "");
          if (label) add(main,uuid,label.title,()=>open(uuid)); else remove(main);
        }
      }));
      if (disposed || ticket !== generation) return;
      const heading = doc.querySelector("#main-content-container .page-title");
      if (heading && typeof logseq.Editor.getCurrentPage === "function") {
        const headingText = readHeadingText(heading);
        const headingKey = `${doc.defaultView?.location.hash ?? ""}::${headingText}`;
        const hasHeadingControl = Boolean(heading.querySelector(":scope > [data-work-reading]"));
        const needsPageCheck =
          headingKey !== lastHeadingKey
          || (Boolean(existingWorkPageMark(headingText)) && !hasHeadingControl)
          || (lastHeadingWasWork && !hasHeadingControl);
        if (needsPageCheck) {
          const page = await logseq.Editor.getCurrentPage();
          if (disposed || ticket !== generation || !heading.isConnected) return;
          const name = String(page?.originalName ?? page?.name ?? "");
          const isWork = Boolean(page?.uuid && existingWorkPageMark(name));
          lastHeadingKey = headingKey;
          lastHeadingWasWork = isWork;
          if (isWork && page?.uuid) add(heading,`page:${page.uuid}`,name,openPage); else remove(heading);
        }
      }
    } catch (error) { if (!disposed && ticket === generation) fail(error); }
    finally { scanning = false; if (again) { again=false; schedule(); } }
  };
  function schedule() { if (!disposed && !scheduled) scheduled=setTimeout(()=>{scheduled=null;void scan();},SCAN_DEBOUNCE_MS); }
  const observer = doc ? new doc.defaultView!.MutationObserver(records => {
    if (records.some(record => isRelevantReadingMutation(record, doc))) schedule();
  }) : null;
  observer?.observe(doc!.body,{childList:true,subtree:true});
  const offDB=logseq.DB.onChanged(event=>{
    if (event === undefined) {
      saved.clear();
      schedule();
      return;
    }
    const blocks=(event as {blocks?: Array<{uuid?:string;content?:string}>})?.blocks;
    if(Array.isArray(blocks)&&blocks.length){
      for(const block of blocks)if(typeof block.uuid==="string")saved.delete(block.uuid);
      schedule();
    }
  });
  const offGraph=logseq.App.onCurrentGraphChanged(()=>{
    generation++;
    lastHeadingKey = null;
    lastHeadingWasWork = false;
    saved.clear();
    for(const control of controls)control.remove();
    controls.clear();
    schedule();
  });
  const preserveToolbarInput=(event:Event)=>{if((event.target as Element)?.closest?.("[data-workbench-toolbar]")){event.preventDefault();event.stopPropagation();}};
  doc?.addEventListener("mousedown",preserveToolbarInput,true);doc?.addEventListener("pointerdown",preserveToolbarInput,true);
  schedule();
  return {rescan:schedule,dispose:()=>{disposed=true;generation++;if(scheduled)clearTimeout(scheduled);observer?.disconnect();doc?.removeEventListener("mousedown",preserveToolbarInput,true);doc?.removeEventListener("pointerdown",preserveToolbarInput,true);offDB();offGraph();for(const control of controls)control.remove();controls.clear();style?.remove();}};
}
