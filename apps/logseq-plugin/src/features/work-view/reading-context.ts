import { button, element } from "../../host/panel-host.ts";
import type { SourceRow } from "./model.mjs";
import { reportProjection } from "./report-body.ts";

export interface PageHeading { label: string; ids: ReadonlySet<string> }
const pageStates = new Map([
  ["active", "进行中"], ["paused", "已暂停"], ["parked", "已搁置"],
  ["archived", "已归档"], ["completed", "已完成"], ["done", "已完成"],
]);

/**
 * Only the leading, property-only source rows qualify. Never collapse a mixed
 * paragraph, a code sample, a later status block, or an unknown custom field.
 */
export function pageHeading(rows: readonly SourceRow[]): PageHeading | null {
  const ids = new Set<string>();
  const areas = new Set<string>();
  const states = new Set<string>();
  for (const row of rows) {
    if (row.depth !== rows[0]?.depth || row.missing || row.outside) break;
    const lines = row.content.split(/\r?\n/u).filter(line => line.trim());
    const fields = lines.map(line => /^ {0,3}(para|areas?|state|id|collapsed)::[ \t]*(.*)$/iu.exec(line));
    if (!fields.length || fields.some(match => !match)) break;
    ids.add(row.uuid);
    for (const field of fields) {
      if (!field) continue;
      const key = field[1]!.toLowerCase(), value = field[2]!.trim();
      if (key === "areas" || key === "area") {
        for (const token of value.match(/#?\[\[[^\]]+\]\]|[^,，、;；\[]+/gu) ?? []) {
          const name = token.trim().replace(/^#?\[\[|\]\]$/gu, "").replace(/^#?(?:Area|领域)[/／]/iu, "").trim();
          if (name) areas.add(name);
        }
      }
      if (key === "state" && value) {
        const raw = value.replace(/^\[\[|\]\]$/gu, "");
        states.add(pageStates.get(raw.toLowerCase()) ?? raw);
      }
    }
  }
  const label = [Array.from(areas).join("、"), Array.from(states).join("、")].filter(Boolean).join(" · ");
  return label ? { label, ids } : null;
}

interface Evidence { uuid: string; label: string; text: string }

/** Explicit marks only. A task can be quoted; intent, priority and success cannot be inferred. */
export function writingEvidence(rows: readonly SourceRow[], writing: string): Evidence[] {
  const result: Evidence[] = [];
  for (const row of rows) {
    if (row.uuid === writing || row.outside || row.missing) continue;
    const part = reportProjection(row.content);
    const line = part.markdown.split(/\r?\n/u).find(value => value.trim() && !/^\s*[\w-]+::/u.test(value))?.trim();
    if (!line) continue;
    const stop = /^上次停点 · /u.test(line);
    const label = stop ? "上次停点" : part.task === "WAITING" ? "等回复"
      : part.task && ["TODO", "NOW", "LATER", "DOING"].includes(part.task) ? "待办"
      : !part.task && part.marker === "question" ? "问题" : "";
    if (label) result.push({ uuid: row.uuid, label, text: line.replace(/^上次停点 · /u, "") });
    if (result.length === 4) break;
  }
  return result;
}

/** Local comparison only. Revealing the article must not route Logseq or refocus the editor. */
export class WritingAside {
  readonly root = element("aside", "", "wb-writing-aside");
  private readonly quotes = element("div", "", "wb-writing-quotes");
  private signature = "";

  constructor(private readonly reveal: (uuid?: string) => void) {
    this.root.setAttribute("aria-label", "写作对照");
    this.root.hidden = true;
    const full = button("对照全文", () => this.reveal());
    full.className = "wb-writing-full";
    full.onpointerdown = event => event.preventDefault();
    this.root.append(this.quotes, full);
  }

  render(rows: readonly SourceRow[], writing: string | null): void {
    this.root.hidden = !writing;
    const evidence = writing ? writingEvidence(rows, writing) : [];
    const key = JSON.stringify([writing, evidence]);
    if (this.signature === key) return;
    this.signature = key;
    this.quotes.replaceChildren();
    if (!writing) return;
    if (!evidence.length) {
      this.quotes.append(element("p", "其他段落没有标出的待办或问题。"));
      return;
    }
    this.quotes.append(element("h3", "同页对照"));
    for (const item of evidence) {
      const link = button("", () => this.reveal(item.uuid));
      link.className = "wb-writing-quote";
      link.dataset.evidenceUuid = item.uuid;
      link.title = "在右栏查看上下文";
      link.onpointerdown = event => event.preventDefault();
      link.append(element("small", item.label), element("span", item.text));
      this.quotes.append(link);
    }
  }
}
