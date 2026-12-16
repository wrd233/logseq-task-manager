import type { StageProjectNode } from "./types.ts";
import { formatLifecycleLabel } from "./pulse.ts";

type ProjectChildren = Pick<StageProjectNode, "workKey" | "childWorks">;

/** Both identities may contain punctuation (even | in a graph path). */
export function parseChildKeys(value: string): [string, string] | [] {
  try {
    const keys: unknown = JSON.parse(value);
    if (Array.isArray(keys) && keys.length === 2 && keys.every(key => typeof key === "string" && key)) {
      return [keys[0], keys[1]];
    }
  } catch { /* stale or malformed event: never choose an approximate destination */ }
  return [];
}

export function renderProjectChildren(
  project: ProjectChildren,
  actions: { logseq: boolean; dsh?: string | null },
  esc: (text: string) => string,
): string {
  if (!project.childWorks.length) return "";
  const line = (child: ProjectChildren["childWorks"][number], index: number) => {
    const keys = esc(JSON.stringify([project.workKey, child.workKey]));
    const title = esc(child.title);
    const target = actions.logseq ? "logseq" : actions.dsh ? "dsh" : null;
    const label = actions.logseq ? "回到 Logseq 原段" : actions.dsh;
    const heading = target
      ? `<button type="button" class="tcs-child-title" data-open-${target}-child="${keys}" aria-label="${title}，${esc(label!)}">${title}</button>`
      : `<span class="tcs-child-title">${title}</span>`;
    const aside = actions.logseq && actions.dsh
      ? `<button type="button" class="tcs-child-collaborate" data-open-dsh-child="${keys}" aria-label="${esc(actions.dsh)}：${title}">${esc(actions.dsh)}</button>`
      : "";
    // Do not repeat a generic object kind, the parent page title, or route metadata.
    const trail = child.subtitle.split(" · ").filter(part =>
      part && part !== child.title && part !== child.objectType && part !== "已绑定目录");
    const state = formatLifecycleLabel(child.lifecycleState);
    const facts = [...new Set([state, ...trail, child.pulseLabel].filter(Boolean))].join(" · ");
    return `<div class="tcs-child-line" ${index < 6 ? "data-tcs-l2-branch" : ""} data-node-id="${esc(child.workKey)}"${aside ? ' tabindex="-1"' : ""}>
      ${heading}<span class="tcs-child-facts">${esc(facts)}</span>${aside}
    </div>`;
  };
  const rows = project.childWorks.map(line);
  return `<div class="tcs-branch-section"><span>项目内 · ${rows.length} 项</span></div>
    ${rows.slice(0, 6).join("")}
    ${rows.length > 6 ? `<details class="tcs-child-more"><summary>其余 ${rows.length} 项</summary>${rows.slice(6).join("")}</details>` : ""}`;
}
