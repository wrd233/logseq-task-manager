export function escapeText(text: string): string {
  return text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;").replace(/'/gu, "&#39;");
}

/** Render the bold recall marker as readable text. Never feed this projection back into a write. */
export function captureText(text: string): string {
  return text.replace(/^(\s*)\*\*(\[[^\][\n]{1,16}\])\*\*(?=\s|[:：]|$)/u, "$1$2");
}

type Tone = "focus" | "blocker" | "anchor";
type Marks = Partial<Record<Tone, string>>;
const cues: Record<Tone, RegExp> = {
  focus: /(?:已经?|完成了?|定下|下一步[：:]?|回来先|先补|只做)[^，。；！？、\n]{2,18}/u,
  blocker: /(?:唯一卡点是|还缺|还差|卡在|缺少|尚未|截止|等回复|不确定)[^，。；！？、\n]{1,18}/u,
  anchor: /\[\[[^\]\n]{1,30}\]\]|《[^》\n]{1,30}》|第[一二三四五六七八九十\d]{1,3}[节段页条章]/u,
};

/** Decorate at most one verbatim span per emphasis. No innerHTML from the source text.
 * Never trim or rewrite a note, infer a new fact or silently invent a link target. */
export function sculpt(text: string, explicit: Marks = {}): string {
  if (text.length <= 25 && !text.includes("\n")) return escapeText(text);
  const ranges: { start: number; end: number; tone: Tone }[] = [];
  for (const tone of ["anchor", "blocker", "focus"] as const) {
    const fragment = explicit[tone] ?? text.match(cues[tone])?.[0];
    if (!fragment || fragment.length > 40) continue;
    const start = text.indexOf(fragment);
    const end = start + fragment.length;
    if (start < 0 || ranges.some((r) => start < r.end && r.start < end)) continue;
    ranges.push({ start, end, tone });
  }
  let cursor = 0;
  let html = "";
  for (const { start, end, tone } of ranges.sort((a, b) => a.start - b.start)) {
    html += escapeText(text.slice(cursor, start));
    html += `<span class="kw-${tone}">${escapeText(text.slice(start, end))}</span>`;
    cursor = end;
  }
  return html + escapeText(text.slice(cursor));
}

/** Hide only our own metadata in the read projection, not at the source. */
export function stopText(text?: string): string {
  return text?.split(/\r?\n/u).filter((line) => !/^\s*tc-stop-anchor::\s*\S+\s*$/u.test(line)).join("\n").trim() ?? "";
}
