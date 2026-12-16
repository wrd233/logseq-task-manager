import type { PageEntity } from "@logseq/libs/dist/LSPlugin";
import { dateKeyFromMs, offsetDate, validDate, type JournalTraceSource } from "@task-copilot/stage-runtime";
import { graphIdentity } from "../../graph-adapter.ts";
import { currentGraphIsDb } from "../../source-identity.ts";
import { journalDayFromMs, type JournalBlockCandidate } from "../agent-workspace/journal-inbox.ts";
import { recentProjectNotes } from "./project-note-bookmarks.ts";

/**
 * Collects today's native Logseq journal blocks for the Reflection Room's objective trace column.
 * Strips only Logseq's internal `id:: <uuid>` line and retains full verbatim user text.
 */
export function collectJournalFootprints(
  blocks: readonly JournalBlockCandidate[],
  now = Date.now(),
): { date: string; blocks: JournalTraceSource[] } {
  const day = journalDayFromMs(now);
  const todayKey = dateKeyFromMs(now);
  const unique = new Set<string>();
  const records: JournalTraceSource[] = [];
  for (const block of blocks) {
    if (!block.uuid || unique.has(block.uuid) || !block.content?.trim()) continue;
    const page = block.page;
    if (!page?.["journal?"] || (page.journalDay ?? page["journal-day"]) !== day) continue;
    const at = block["updated-at"];
    const text = block.content
      .split("\n")
      .filter((line) => {
        const trimmed = line.trim();
        return trimmed !== `id:: ${block.uuid}` && !/^tc-stop-anchor::\s*\S+$/u.test(trimmed);
      })
      .join("\n");
    if (!text.trim()) continue;
    unique.add(block.uuid);
    records.push({
      blockUuid: block.uuid,
      text: text.slice(0, 8000),
      ...(typeof at === "number" && Number.isFinite(at) && dateKeyFromMs(at) === todayKey ? { at } : {}),
    });
  }
  return {
    date: todayKey,
    blocks: records.sort((a, b) => (b.at ?? -1) - (a.at ?? -1)).slice(0, 80),
  };
}

async function checkGraph(graphId: string): Promise<void> {
  const graph = await logseq.App.getCurrentGraph();
  if (!graph || !graphId || graphIdentity(graph) !== graphId) throw new Error("图谱已切换");
}

interface ProjectNoteRow {
  uuid?: string;
  content?: string;
  "updated-at"?: number;
  updatedAt?: number;
  parent?: { uuid?: string; content?: string; parent?: { uuid?: string } };
  page?: { uuid?: string; name?: string; "original-name"?: string; originalName?: string; "journal?"?: boolean };
}

/** On-demand only. The references stay inside Logseq, never in a shared catalog or Journal write. */
export async function readProjectFreeNotes(input: { graphId: string; date: string }): Promise<
  Array<{ blockUuid: string; text: string; at: number; title?: string }>
> {
  if (!validDate(input.date)) throw new Error("请确认手记日期");
  await checkGraph(input.graphId);
  const start = Date.parse(input.date + "T00:00:00");
  const end = Date.parse(offsetDate(input.date, 1) + "T00:00:00");
  const fields = `[:block/uuid :block/content :block/updated-at
    {:block/parent [:block/uuid :block/content {:block/parent [:block/uuid]}]}
    {:block/page [:block/uuid :block/name :block/original-name :block/journal?]}]`;
  const query = `[:find (pull ?b ${fields})
    :where [?b :block/updated-at ?at] [(>= ?at ${start})] [(< ?at ${end})]
    [?b :block/parent ?parent] [?parent :block/content ?heading]
    [(clojure.string/starts-with? ?heading "自由随记")]
    [?b :block/page ?page] (not [?page :block/journal? true])]`;
  const rows = await logseq.DB.datascriptQuery<Array<[ProjectNoteRow]>>(query);
  await checkGraph(input.graphId);
  if (!Array.isArray(rows)) throw new Error("项目随记暂时读不到");
  // Logseq 0.10 file graphs may have no block timestamps. Only query UUIDs
  // witnessed by this client on that date; never guess from an undated page.
  const bookmarks = recentProjectNotes(input.graphId).filter((b) => b.at >= start && b.at < end);
  const known = new Map(bookmarks.map((b) => [b.uuid, b]));
  for (let i = 0; i < bookmarks.length; i += 32) {
    // The SDK treats :in strings as strings rather than DataScript UUIDs.
    // recentProjectNotes accepts only canonical UUIDs before this interpolation.
    const ids = bookmarks.slice(i, i + 32).map((b) => `[?b :block/uuid #uuid "${b.uuid}"]`);
    const clause = ids.length === 1 ? ids[0] : `(or ${ids.join(" ")})`;
    const local = await logseq.DB.datascriptQuery<Array<[ProjectNoteRow]>>(`[:find (pull ?b ${fields}) :where ${clause}]`);
    await checkGraph(input.graphId);
    if (!Array.isArray(local)) throw new Error("项目随记暂时读不到");
    for (const [item] of local) {
      const ref = item?.uuid && known.get(item.uuid);
      if (!ref || item.parent?.uuid !== ref.parent || item.parent.parent?.uuid !== ref.source
        || (ref.kind === "page" && item.page?.uuid !== ref.source)) continue;
      rows.push([{ ...item, "updated-at": item["updated-at"] ?? item.updatedAt ?? ref.at }]);
    }
  }
  const seen = new Set<string>();
  const notes: Array<{ blockUuid: string; text: string; at: number; title?: string }> = [];
  for (const [item] of rows) {
    const at = item?.["updated-at"] ?? item?.updatedAt;
    if (!item?.uuid || !item.content || !item.page || item.page["journal?"] || seen.has(item.uuid)
      || item.parent?.content?.split("\n", 1)[0]?.trim() !== "自由随记"
      || typeof at !== "number" || !Number.isFinite(at) || at < start || at >= end) continue;
    const text = item.content.split("\n").filter((line) => line.trim() !== `id:: ${item.uuid}`).join("\n");
    if (!text.trim()) continue;
    seen.add(item.uuid);
    const title = item.page["original-name"] ?? item.page.originalName ?? item.page.name;
    notes.push({ blockUuid: item.uuid, text, at, ...(title ? { title } : {}) });
  }
  return notes.sort((a, b) => b.at - a.at || a.blockUuid.localeCompare(b.blockUuid));
}

interface JournalReadback {
  uuid: string;
  content?: string;
  page?: { id: number };
}

/** Preserve all user whitespace. A file graph may materialise exactly one native id property. */
function confirmJournalBlock(
  input: { uuid: string; text: string; page: PageEntity; fileGraph: boolean },
  block: JournalReadback | null,
): string {
  if (!block || block.uuid !== input.uuid || !input.page.id) throw new Error("暂时无法读回手记，请稍后重试");
  if (block.page?.id !== input.page.id) throw new Error("手记已绑定其他日记");
  if (block.content !== undefined && block.content !== input.text) {
    const lines = block.content.split("\n");
    const property = lines.findIndex((line) => line.trim() === `id:: ${input.uuid}`);
    if (input.fileGraph && property !== -1) lines.splice(property, 1);
    if (lines.join("\n") !== input.text) throw new Error("日记内容与原文不同，请核对原文");
  }
  return block.uuid;
}

/** A replay can only acknowledge the same block in the intended Journal. Never edit it. */
export async function writeEveningJournalBlock(
  input: { uuid: string; text: string; page: PageEntity; fileGraph: boolean },
  host: {
    read(uuid: string): Promise<JournalReadback | null>;
    append(
      pageName: string,
      text: string,
      options: { customUUID: string; properties: Record<string, string>; focus: boolean },
    ): Promise<{ uuid: string } | null>;
  },
): Promise<string> {
  if (!input.uuid.trim() || !input.text.trim()) throw new Error("手记不能为空");
  const existing = await host.read(input.uuid);
  if (existing) return confirmJournalBlock(input, existing);
  const written = await host.append(input.page.originalName ?? input.page.name, input.text, {
    customUUID: input.uuid,
    properties: input.fileGraph ? { id: input.uuid } : {},
    focus: false,
  });
  if (written?.uuid !== input.uuid) throw new Error("Logseq 未保存手记标识");
  return confirmJournalBlock(input, await host.read(input.uuid));
}

export async function appendEveningNote(input: {
  uuid: string;
  text: string;
  journalDate: string;
  graphId: string;
  pages: readonly PageEntity[];
}): Promise<{ blockUuid: string; pageName: string; journalDate: string }> {
  if (!validDate(input.journalDate)) throw new Error("请确认手记日期");
  if (!input.uuid.trim() || !input.text.trim()) throw new Error("手记不能为空");
  await checkGraph(input.graphId);
  const day = Number(input.journalDate.replaceAll("-", ""));
  const matchesDate = (item: PageEntity & { "journal-day"?: number }) =>
    item["journal?"] === true && (item.journalDay ?? item["journal-day"]) === day;
  let page = input.pages.find(matchesDate);
  if (!page) {
    const date = new Date(input.journalDate + "T12:00:00");
    const editorApi = logseq.Editor as typeof logseq.Editor & {
      createJournalPage?: (d: Date) => Promise<PageEntity | null>;
    };
    const created = await editorApi.createJournalPage?.(date).catch((error: unknown) => {
      if (error instanceof Error && error.message.includes("Not existed method #createJournalPage")) return null;
      throw error;
    });
    if (created && matchesDate(created)) {
      page = created;
    } else {
      await checkGraph(input.graphId);
      await logseq.Editor.createPage(
        input.journalDate, {}, { redirect: false, createFirstBlock: false, journal: true },
      );
      await checkGraph(input.graphId);
      page = ((await logseq.Editor.getAllPages()) ?? []).find(matchesDate);
    }
  }
  if (!page?.id || !page.name) throw new Error("找不到对应日期的日记，请稍后重试");
  await checkGraph(input.graphId);
  const fileGraph = !(await currentGraphIsDb(logseq.App));
  const blockUuid = await writeEveningJournalBlock(
    { uuid: input.uuid, text: input.text, page, fileGraph },
    {
      read: async (uuid) => {
        await checkGraph(input.graphId);
        const block = await logseq.Editor.getBlock(uuid);
        await checkGraph(input.graphId);
        if (block && typeof block.content !== "string") throw new Error("暂时无法核对手记原文");
        return block;
      },
      append: async (pageName, text, options) => {
        await checkGraph(input.graphId);
        return logseq.Editor.appendBlockInPage(pageName, text, options);
      },
    },
  );
  return { blockUuid, pageName: page.originalName ?? page.name, journalDate: input.journalDate };
}
