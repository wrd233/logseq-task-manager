import { commitments, datedDestination, recordedDate, shortDate, statedDate } from "../attention-facts.ts";
import { closureGroup, closureRow } from "../closure-pane.ts";
import { captureText, escapeText as esc, sculpt, stopText } from "../keyword-sculpt.ts";
import { dateKeyFromMs, offsetDate, slotShortLabel } from "../time-model.ts";
import type { DaySlotItem } from "../time-types.ts";
import type { StageInboxViewItem, StageSnapshot } from "../types.ts";

export interface DailyLine {
  id: string;
  title: string;
  meta: string;
  source: string;
  note?: string;
  day?: DaySlotItem;
}

export function dailyGroup(label: string, lines: DailyLine[], selectedId?: string, hint?: string) {
  if (!lines.length) return "";
  return closureGroup(label, lines.map(row =>
    closureRow(row.id, captureText(row.title), row.id === selectedId, row.meta)), hint);
}

/** The note and the location belong to the selected row, never to a same-named neighbour. */
export function inspectLine(row: DailyLine, actions = "") {
  return `<section data-inspect-day="${esc(row.id)}" class="tcs-day-inspect">
    <p class="tcs-eyebrow">${esc(row.source)}</p><h2>${sculpt(captureText(row.title))}</h2>
    ${row.note ? `<p class="tcs-context">${sculpt(row.note)}</p>` : ""}
    ${actions ? `<div class="tcs-next">${actions}</div>` : ""}</section>`;
}

function sourceName(item: StageInboxViewItem) {
  return item.sourceType === "ios-shortcut" ? "随口记" : item.sourceLabel === "Inbox" ? "收件" : item.sourceLabel;
}

function origin(item: StageInboxViewItem, today: string) {
  const date = recordedDate(item);
  return [date ? shortDate(date, today) + "记" : "", sourceName(item),
    item.pendingJournalFlush ? "还未写入日记" : ""].filter(Boolean).join(" · ");
}

/** A voice promise is one sentence, not another pending voice task.
 * "别忘" also holds private deadlines: keep them visible, without relabelling
 * a reminder to oneself as an obligation to someone else. */
export function dailyNotes(snap: StageSnapshot, mode: "morning" | "shutdown") {
  const today = snap.time?.today ?? dateKeyFromMs(snap.generatedAt);
  const tomorrow = offsetDate(today, 1);
  const isVoice = (item: StageInboxViewItem) => item.sourceType === "ios-shortcut" && recordedDate(item) === today;
  const claims = commitments(snap, today);
  const claimed = new Set(claims.map(({ item }) => item.id));
  const near: DailyLine[] = [], later: DailyLine[] = [], reminders: DailyLine[] = [], voices: DailyLine[] = [];
  const stamp = (date: string) => date < today ? shortDate(date, today) + " · 待核对"
    : date === today ? "今天" : date === tomorrow ? "明天" : shortDate(date, today);
  const datedLine = (item: StageInboxViewItem, date?: string): DailyLine => {
    const promise = claimed.has(item.id);
    const due = date ? stamp(date) : promise ? "日期待确认" : "";
    const when = date ? datedDestination(date, today) + (date < today ? " · 待核对" : "") : due;
    return {
      id: (promise ? "promise:" : "reminder:") + item.id, title: item.text,
      meta: [due, isVoice(item) ? "随口记" : ""].filter(Boolean).join(" · "),
      source: [when, origin(item, today)].filter(Boolean).join(" · "),
    };
  };
  for (const { item, date } of claims) (date && date > tomorrow ? later : near).push(datedLine(item, date));
  let voiceCount = 0;
  for (const item of snap.inbox) {
    if (item.cooled) continue;
    const voice = isVoice(item);
    if (voice) voiceCount++;
    if (claimed.has(item.id)) continue;
    if (item.pocket === "commit") {
      reminders.push(datedLine(item, statedDate(item)));
      continue;
    }
    if (mode === "shutdown" ? !voice : item.pocket !== "sweep") continue;
    voices.push({
      id: "capture:" + item.id, title: item.text.replace(/^随口记\s*[：:]\s*/u, ""),
      meta: item.pendingJournalFlush ? "待写入日记" : mode === "shutdown" ? "" : sourceName(item),
      source: origin(item, today) || (voice ? "随口记" : "收件"),
    });
  }
  const diagnostics = snap.inboxDiagnostics;
  const issues = [diagnostics?.icloud, diagnostics?.logseqJournal, diagnostics?.personalInbox, diagnostics?.agentSpool]
    .filter(row => row && row.status !== "ok")
    .map(row => row!.source === "icloud" ? "随口记" : row!.source === "logseq-journal" ? "日记" :
      row!.source === "personal-inbox" ? "个人收件" : "离线收件");
  const issue = issues.length ? `<p class="tcs-source-line" data-day-unread>${issues.join("、")}尚未读全</p>` : "";
  const count = (label: string, n: number) => issue && !n ? "" : (issue ? "已读" : "") + label + " " + n;
  const summary = [count("承诺", claims.length), reminders.length ? count("提醒", reminders.length) : "",
    mode === "shutdown" ? count("随口记", voiceCount) : ""].filter(Boolean).join(" · ");
  return { near, later, voices, issue, reminders, summary };
}

export function carryLines(snap: StageSnapshot): DailyLine[] {
  const time = snap.time;
  if (!time) return [];
  const yesterday = offsetDate(time.today, -1);
  return time.carryoverItems.filter(row => row.state === "open" && row.date < time.today)
    .sort((a, b) => b.date.localeCompare(a.date))
    .map(day => ({
      id: "carry:" + day.id, title: day.title, day,
      meta: (day.date === yesterday ? "昨天" : shortDate(day.date, time.today)) + slotShortLabel(day.slotId),
      source: "未完 · " + datedDestination(day.date, time.today, day.slotId), note: stopText(day.lastStopNote),
    }));
}

export function unknownDay(snap: StageSnapshot) {
  return snap.connection?.status === "offline" && !snap.connection.lastSyncedAt;
}
