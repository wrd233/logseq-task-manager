import type { PageEntity } from "@logseq/libs/dist/LSPlugin";
import { catalogSlices } from "../../catalog-scheduler.ts";
import { extractObjectNavigationLabel } from "../../canonical-writing.ts";

export interface JournalBlockCandidate {
  uuid: string;
  content: string;
  properties?: Record<string, unknown>;
  "updated-at"?: number;
  page?: {
    id?: number;
    name?: string;
    originalName?: string;
    "original-name"?: string;
    "journal?"?: boolean;
    "journal-day"?: number;
    journalDay?: number;
  };
}

export interface JournalInboxSignal {
  blockUuid: string;
  journalDate: string;
  pageName: string;
  text: string;
  links?: string[];
  updatedAt: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const COMPLETED_PREFIX_RE = /^(?:DONE|CANCELED|CANCELLED)\b/u;
const TODO_RECALL_RE = /^(?:TODO|LATER|NOW|DOING)\b\s+\S/u;
const BOLD_TAG_RECALL_RE = /^\*\*\[[^\]]{1,16}\]\*\*\s*[:：]?\s*\S/u;
const PLAIN_TAG_RECALL_RE = /^\[(?!\[)(?!#[ABC]\])([^\]]{1,16})\](?!\()\s*[:：]?\s*\S/u;

export function formatJournalDayToIso(journalDay?: number): string | null {
  if (typeof journalDay !== "number" || !Number.isInteger(journalDay) || journalDay < 19700101 || journalDay > 29991231) {
    return null;
  }
  const s = String(journalDay);
  if (s.length !== 8) return null;
  const month = Number(s.slice(4, 6));
  const day = Number(s.slice(6, 8));
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

export function journalDayFromMs(ms: number): number {
  const d = new Date(ms);
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

export function journalDayToLocalMs(journalDay: number): number | null {
  const iso = formatJournalDayToIso(journalDay);
  if (!iso) return null;
  const [y, m, d] = iso.split("-").map(Number);
  const ts = new Date(y!, m! - 1, d!, 12, 0, 0).getTime();
  return Number.isFinite(ts) ? ts : null;
}

export function isWithinJournalRecallWindow(journalDay: number, nowMs = Date.now(), windowDays = 30): boolean {
  const dayMs = journalDayToLocalMs(journalDay);
  if (dayMs === null) return false;
  const cutoff = nowMs - windowDays * DAY_MS;
  return dayMs >= cutoff && dayMs <= nowMs + 2 * DAY_MS;
}

function stripPropertyLines(content: string): string {
  const lines = content
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^[a-zA-Z0-9_-]+::/u.test(line));
  return lines.join(" ").replace(/\s+/gu, " ").trim();
}

function extractWikiLinks(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(/\[\[([^\]]+)\]\]/gu)) {
    const link = match[1]?.trim();
    if (link && !link.startsWith("$") && !out.includes(link)) {
      out.push(link.slice(0, 80));
    }
  }
  return out.slice(0, 12);
}

/**
 * Pure recall predicate for Logseq daily Journal blocks (D-63):
 * - Recalls `TODO`/`LATER`/`NOW`/`DOING` and any `**[xx]**` / `[xx]` prefix blocks.
 * - Strictly excludes `DONE`/`CANCELED` blocks, formal work anchors (`**[任务]**`, `**[Project]**`,
 *   `**[MiniProject]**`), template blocks, and empty markers.
 */
export function isJournalRecallCandidate(content: string): boolean {
  return recallCandidate(content, stripPropertyLines(content));
}

function recallCandidate(content: string, clean: string) {
  if (!clean) return false;
  if (/^\s*template::/imu.test(content)) return false;

  const firstLine = clean.replace(/^[-*]\s+/u, "").replace(/^\[#[ABC]\]\s*/iu, "").trim();
  if (!firstLine) return false;
  if (COMPLETED_PREFIX_RE.test(firstLine)) return false;
  // Formal work anchors belong in work-catalog, never duplicated into ephemeral Inbox
  if (extractObjectNavigationLabel(content)) return false;

  return TODO_RECALL_RE.test(firstLine) || BOLD_TAG_RECALL_RE.test(firstLine) || PLAIN_TAG_RECALL_RE.test(firstLine);
}

interface JournalSignalInput {
  blocks: readonly JournalBlockCandidate[];
  archivedPageNames?: ReadonlySet<string>;
  now?: number;
  windowDays?: number;
}

function journalSignals(input: JournalSignalInput) {
  const now = input.now ?? Date.now();
  const windowDays = input.windowDays ?? 30;
  const archived = input.archivedPageNames ?? new Set<string>();
  const signals: JournalInboxSignal[] = [];
  const seen = new Set<string>();

  const visit = (block: JournalBlockCandidate) => {
    if (!block?.uuid || typeof block.content !== "string" || seen.has(block.uuid)) return;
    const page = block.page;
    if (!page || page["journal?"] !== true) return;
    const journalDay = page.journalDay ?? page["journal-day"];
    if (typeof journalDay !== "number" || !isWithinJournalRecallWindow(journalDay, now, windowDays)) return;

    const pageName = (page.originalName ?? page["original-name"] ?? page.name ?? "").trim();
    if (pageName && archived.has(pageName.toLocaleLowerCase())) return;

    const clean = stripPropertyLines(block.content);
    if (!recallCandidate(block.content, clean)) return;
    const cleanText = clean.slice(0, 400);
    if (!cleanText) return;
    const journalDate = formatJournalDayToIso(journalDay);
    if (!journalDate) return;

    const fallbackTs = journalDayToLocalMs(journalDay) ?? now;
    const updatedAt =
      typeof block["updated-at"] === "number" && Number.isFinite(block["updated-at"]) && block["updated-at"] > 0
        ? block["updated-at"]
        : fallbackTs;

    const links = extractWikiLinks(cleanText);
    seen.add(block.uuid);
    signals.push({
      blockUuid: block.uuid,
      journalDate,
      pageName: pageName || journalDate,
      text: cleanText,
      ...(links.length > 0 ? { links } : {}),
      updatedAt,
    });
    // Keep the final sort bounded even for a journal with thousands of TODOs.
    if (signals.length >= 400) signals.sort(newest).length = 200;
  };
  return { visit, finish: () => signals.sort(newest).slice(0, 200) };
}

function newest(a: JournalInboxSignal, b: JournalInboxSignal) {
  return b.updatedAt - a.updatedAt || a.blockUuid.localeCompare(b.blockUuid);
}

export function collectJournalInboxSignals(input: JournalSignalInput) {
  const reader = journalSignals(input);
  input.blocks.forEach(reader.visit);
  return reader.finish();
}

export async function readJournalSignalsInSlices(input: JournalSignalInput, check: () => void) {
  const reader = journalSignals(input);
  await catalogSlices(input.blocks, check, reader.visit);
  return reader.finish();
}

export async function readRecentJournalBlocks(
  check: () => void,
  windowDays = 30,
  now = Date.now(),
): Promise<JournalBlockCandidate[]> {
  const cutoffDay = journalDayFromMs(now - windowDays * DAY_MS);
  const upperDay = journalDayFromMs(now + 2 * DAY_MS);
  const query = `[:find (pull ?b [:block/uuid :block/content :block/properties :block/updated-at {:block/page [:db/id :block/name :block/original-name :block/journal? :block/journal-day]}]) :where [?p :block/journal? true] [?p :block/journal-day ?day] [(>= ?day ${cutoffDay})] [(<= ?day ${upperDay})] [?b :block/page ?p] [?b :block/content ?content]]`;
  const rows = (await logseq.DB.datascriptQuery(query)) as Array<[JournalBlockCandidate]> | null;
  check();
  if (!Array.isArray(rows)) throw new Error("未能核验日记读取结果。");
  const blocks: JournalBlockCandidate[] = [];
  await catalogSlices(rows, check, ([row]) => { if (row?.uuid) blocks.push(row); });
  return blocks;
}

export async function findJournalPageByDay(targetDay: number): Promise<PageEntity | null> {
  if (!Number.isInteger(targetDay)) return null;
  if (typeof logseq.DB?.datascriptQuery === "function") {
    try {
      const query = `[:find (pull ?p [:db/id :block/uuid :block/name :block/original-name :block/journal? :block/journal-day]) :where [?p :block/journal? true] [?p :block/journal-day ${targetDay}] [?p :block/name]]`;
      const rows = (await logseq.DB.datascriptQuery(query)) as Array<[Record<string, unknown>]> | null;
      const raw = Array.isArray(rows)
        ? rows.map((entry) => entry?.[0]).find((r) => Boolean(r && typeof r.name === "string" && r.name.trim().length > 0))
        : undefined;
      if (raw && typeof raw.name === "string") {
        const originalName =
          typeof raw["original-name"] === "string"
            ? raw["original-name"]
            : typeof raw.originalName === "string"
              ? raw.originalName
              : undefined;
        return {
          ...(raw as unknown as PageEntity),
          ...(originalName ? { originalName } : {}),
          "journal?": true,
          journalDay:
            typeof raw["journal-day"] === "number"
              ? raw["journal-day"]
              : typeof raw.journalDay === "number"
                ? raw.journalDay
                : targetDay,
        };
      }
      if (Array.isArray(rows)) return null;
    } catch {
      // Fall through to direct lookup
    }
  }
  const iso = formatJournalDayToIso(targetDay);
  if (iso && typeof logseq.Editor?.getPage === "function") {
    const direct = await logseq.Editor.getPage(iso).catch(() => null);
    if (direct && direct["journal?"] === true) return direct;
  }
  return null;
}

export async function appendCaptureToJournalDate(input: {
  journalDate: string;
  formattedLine: string;
  allPages?: readonly PageEntity[];
}): Promise<{ blockUuid: string; pageName: string; journalDate: string } | null> {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(input.journalDate.trim());
  const targetDay = match ? Number(`${match[1]}${match[2]}${match[3]}`) : journalDayFromMs(Date.now());
  const existing = input.allPages
    ? input.allPages.find((p) => p["journal?"] === true && p.journalDay === targetDay)
    : (await findJournalPageByDay(targetDay)) ?? undefined;

  let targetPageName = existing ? (existing.originalName ?? existing.name) : "";
  if (!targetPageName && match) {
    const dt = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    if (typeof logseq.Editor.createJournalPage === "function") {
      const created = await logseq.Editor.createJournalPage(dt);
      if (created?.name) {
        targetPageName = created.originalName ?? created.name;
      }
    }
  }
  if (!targetPageName) {
    targetPageName = input.journalDate;
  }

  const createdBlock = await logseq.Editor.appendBlockInPage(targetPageName, input.formattedLine);
  if (!createdBlock?.uuid) return null;
  return {
    blockUuid: createdBlock.uuid,
    pageName: targetPageName,
    journalDate: input.journalDate,
  };
}
