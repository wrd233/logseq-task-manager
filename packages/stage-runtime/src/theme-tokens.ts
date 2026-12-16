/**
 * Two papers, one reading order. Small text is measured against both page and card:
 * --tcs-faint is for tertiary *text* (never a disabled opacity or a separator).
 * --tcs-primary-fg also serves as ink on the amber action. See theme contrast tests.
 */
export const PAPERS = {
  light: {
    bg: "#faf8f3", sidebar: "#f6f3ed", card: "#fff", subtle: "#f0ece4",
    heading: "#1d1c19", fg: "#24221f", muted: "#5f594f", faint: "#686156",
    hair: "#e9e4da", border: "#dbd3c5", "card-border": "#eae3d8",
    primary: "#895719", "primary-soft": "rgba(164, 104, 38, .09)", "primary-fg": "#fff",
    success: "#376449", warning: "#895719", error: "#984833", sky: "#275d72", dusk: "#6b4e8a",
    "shadow-sm": "0 2px 4px rgb(72 49 23 / 4%)", "shadow-md": "0 10px 30px -14px rgb(58 40 24 / 15%)",
    "shadow-lg": "0 18px 45px -16px rgb(58 40 24 / 20%)",
  },
  dark: {
    bg: "#191816", sidebar: "#1d1c19", card: "#211f1c", subtle: "#2b2824",
    heading: "#f5f0e6", fg: "#eae5dc", muted: "#b5aea1", faint: "#a49c90",
    hair: "#322f2b", border: "#48423b", "card-border": "#39342e",
    primary: "#e6b871", "primary-soft": "rgba(230, 184, 113, .10)", "primary-fg": "#261e14",
    success: "#88c09b", warning: "#e6b871", error: "#de9b84", sky: "#84b6e0", dusk: "#c3a3dc",
    "shadow-sm": "0 2px 4px rgb(11 10 8 / 12%)", "shadow-md": "0 12px 30px -16px rgb(9 8 6 / 35%)",
    "shadow-lg": "0 18px 45px -18px rgb(8 7 5 / 50%)",
  },
} as const;

const vars = (values: Record<string, string>) => Object.entries(values)
  .map(([key, value]) => `--tcs-${key}:${value};`).join("\n");
export const THEME_CSS = `
.tcs-root {
  ${vars(PAPERS.light)}
  --tcs-title: 22px;
  --tcs-body: 15.5px;
  --tcs-index: 13px;
  --tcs-time: 12px;
  --tcs-unit: 8px;
  --tcs-reading: 690px;
  --tcs-gap: clamp(24px, 4.8vh, 40px);
  color-scheme: light;
}
.tcs-root[data-theme="dark"] { ${vars(PAPERS.dark)} color-scheme: dark; }
.tcs-root [hidden] { display: none !important; }
.tcs-root :is(input,textarea)::placeholder { color: var(--tcs-faint); opacity:1; }
.tcs-root :is(button,a,summary,select,input,textarea):focus-visible {
  outline: 2px solid var(--tcs-sky); outline-offset: 3px;
}
.tcs-root .kw-focus { color: var(--tcs-heading); font-weight: 650; }
.tcs-root .kw-blocker {
  color:var(--tcs-primary);
  background:linear-gradient(transparent 10%,var(--tcs-primary-soft) 10% 94%,transparent 94%);
}
.tcs-root .kw-anchor { color:var(--tcs-sky); text-decoration:underline; text-underline-offset:4px; text-decoration-color:color-mix(in srgb, currentColor 46%,transparent); }
`;
