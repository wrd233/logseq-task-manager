/** Foreground is reserved for writing; chrome lives in the margin. */
export const ATTENTION_CSS = `
.tcs-root { isolation:isolate; container-name:tcs-desk; container-type:inline-size; }
.tcs-root[data-cadence-view] {
  background: radial-gradient(ellipse at 21% 0%,color-mix(in srgb,var(--tcs-primary) 5%,transparent),transparent 63%),var(--tcs-bg);
}
.tcs-root[data-cadence-view] :is(.tcs-stage-wrap,.tcs-bar) { background:transparent; }
.tcs-root[data-cadence-view] .tcs-bar, .tcs-root[data-active-tab="reflect"] .tcs-bar {
  height:58px; border-bottom:0; padding:0 clamp(16px,3.6cqw,38px); color:var(--tcs-muted);
}
.tcs-root .tcs-bar button { font-size:13px; min-height:32px; }
.tcs-root .tcs-bar { font-variant-numeric:tabular-nums; }
.tcs-root [data-time-caption] { letter-spacing:.04em; font-size:13px; }
.tcs-root [data-time-caption]::before {
  content:""; display:inline-block; width:6px; height:6px; margin:0 10px 2px 0;
  border-radius:50%; background:var(--tcs-primary); box-shadow:0 0 12px var(--tcs-primary-soft);
}
.tcs-root[data-active-tab="reflect"] :is(.tcs-bar-left,.tcs-bar-right,.tcs-cadence,.tcs-legend,[data-time-caption]),
.tcs-root[data-cadence-view] .tcs-bar-left { display:none !important; }
.tcs-root[data-cadence-view] .tcs-bar :is([data-tcs-discuss],[data-tcs-undo],[data-tcs-coldstart],[data-tcs-popout]) { display:none !important; }
.tcs-root[data-cadence-view] .tcs-stage { padding:0 clamp(22px,5cqw,56px); }
/* Keep confirmations out of the dock and never block a text field or a click. */
.tcs-root .tcs-toast, .tcs-root .tcs-change-pill {
  bottom:86px; max-width:calc(100% - 28px); white-space:normal; overflow-wrap:anywhere; min-width:0;
}
.tcs-root .tcs-toast { pointer-events:none; line-height:1.6; padding:8px 16px; border-radius:12px; }
.tcs-root .tcs-change-pill { flex-wrap:wrap; }
.tcs-root[data-active-tab="reflect"] .tcs-toast { bottom:12px; }
.tcs-root .tcs-moment .tcs-line-input:focus-visible { outline:2px solid var(--tcs-primary); outline-offset:3px; }
.tcs-root .tcs-moment .tcs-ruled:focus-visible { outline:none; border-bottom:2px solid var(--tcs-primary); padding-bottom:5px; }
.tcs-root .tcs-connection:not([hidden]) {
  background:var(--tcs-primary-soft); color:var(--tcs-fg);
  display:flex; align-items:center; justify-content:center; gap:14px;
  font-size:13px; padding:4px 16px; line-height:1.6; user-select:text;
}
.tcs-root .tcs-connection .tcs-btn { color:var(--tcs-primary); }
.tcs-root .tcs-cal-issue { color:var(--tcs-muted); font-size:13px; margin:4px 0 24px; }
.tcs-root .tcs-plain, .tcs-root .tcs-link {
  font:inherit; font-size:13px; line-height:1.5; color:var(--tcs-muted);
  background:none; border:0; cursor:pointer; padding:5px 4px; min-height:34px;
  display:inline-flex; align-items:center; text-align:start; min-width:0;
}
.tcs-root .tcs-plain:hover, .tcs-root .tcs-plain:focus-visible { color:var(--tcs-heading); }
.tcs-root .tcs-link { color:var(--tcs-sky); }
.tcs-root .tcs-link:hover { text-decoration:underline; text-underline-offset:4px; }
.tcs-root .tcs-cadence {
  display:flex; align-self:center; flex:0 0 auto; gap:2px;
  border:1px solid var(--tcs-card-border); background:var(--tcs-card);
  box-shadow: var(--tcs-shadow-md); padding:4px; margin:12px auto 22px; border-radius:999px;
}
.tcs-root .tcs-cadence button {
  background:none; border:1px solid transparent; border-radius:inherit; display:inline-flex; align-items:center;
  gap:7px; padding:8px 14px; white-space:nowrap; color:var(--tcs-muted);
  font-weight:450; font-size:13px; line-height:1.55; cursor:pointer; transition:color .16s,background .16s;
}
.tcs-root .tcs-cadence button:hover { color:var(--tcs-heading); background:var(--tcs-subtle); }
.tcs-root .tcs-cadence button[aria-current] { color:var(--tcs-primary); background:var(--tcs-primary-soft); font-weight:600; }
.tcs-root .tcs-dock-short { display:none; }
.tcs-root .tcs-moment {
  max-width:var(--tcs-reading); margin:0 auto; min-height:100%; box-sizing:border-box;
  display:flex; flex-direction:column; justify-content:safe center; padding:12px 0 32px;
  color:var(--tcs-fg); line-height:1.75; font-size:var(--tcs-body);
  font-variant-numeric:tabular-nums; overflow-wrap:anywhere; user-select:text;
}
.tcs-root .tcs-moment :is(h1,h2,p) { margin:0; padding:0; }
.tcs-root .tcs-moment h1 { font-size:clamp(22px,3.8cqw,28px); line-height:1.45; font-weight:590; letter-spacing:.015em; color:var(--tcs-heading); }
.tcs-root .tcs-moment h2 { font-size:var(--tcs-title); line-height:1.48; font-weight:610; letter-spacing:.012em; color:var(--tcs-heading); }
.tcs-root .tcs-intro { display:flex; align-items:baseline; justify-content:space-between; flex-wrap:wrap; gap:8px; margin:0 0 20px; }
.tcs-root .tcs-moment button { user-select:none; }
.tcs-root .tcs-thread { display:flex; flex-direction:column; gap:8px; margin:0 0 var(--tcs-gap); }
.tcs-root .tcs-thread:empty { display:none; }
.tcs-root .tcs-slip, .tcs-root .tcs-promise, .tcs-root .tcs-promise summary {
  display:flex; gap:14px; align-items:baseline; min-height:32px; line-height:1.7; font-size:14px;
}
.tcs-root .tcs-slip, .tcs-root .tcs-promise { align-items:center; }
.tcs-root .tcs-slip .tcs-plain { margin-left:auto; }
.tcs-root .tcs-slip-label { min-width:64px; font-size:13px; color:var(--tcs-muted); display:inline-flex; align-items:center; gap:9px; white-space:nowrap; }
.tcs-root .tcs-slip-label::before { content:""; display:inline-block; width:6px; height:6px; border-radius:50%; background:var(--tcs-sky); }
.tcs-root .tcs-slip-label.is-easy::before { background:var(--tcs-success); }
.tcs-root .tcs-slip-label.is-unknown::before { background:none; border:1px solid var(--tcs-muted); }
.tcs-root .tcs-stamp { color:var(--tcs-primary); font-size:13px; white-space:nowrap; }
.tcs-root .tcs-thread-text { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; min-width:0; flex:1; }
.tcs-root .tcs-promise { flex-wrap:wrap; justify-content:space-between; gap:8px; }
.tcs-root .tcs-promise details { flex:1; min-width:0; }
.tcs-root .tcs-promise summary { align-items:center; list-style:none; cursor:pointer; }
.tcs-root .tcs-promise .tcs-see { color:var(--tcs-sky); font-size:13px; white-space:nowrap; }
.tcs-root .tcs-origin { border-left:2px solid var(--tcs-border); padding:2px 12px; margin:8px 0 12px; }
.tcs-root .tcs-origin > span { color:var(--tcs-muted); font-size:12px; }
.tcs-root .tcs-origin p { white-space:pre-wrap; overflow-wrap:anywhere; }
.tcs-root .tcs-sheet {
  color:var(--tcs-fg); background:var(--tcs-card); padding:clamp(20px,4.4cqw,32px);
  box-shadow:var(--tcs-shadow-md); border:1px solid var(--tcs-card-border);
  border-radius:18px; position:relative; min-width:0;
}
.tcs-root .tcs-moment .tcs-eyebrow {
  color:var(--tcs-muted); font-size:13px; line-height:20px; margin:0 0 11px;
  display:flex; gap:8px; align-items:center; flex-wrap:wrap; letter-spacing:.02em;
}
.tcs-root .tcs-eyebrow .tcs-ink { color:var(--tcs-primary); }
.tcs-root .tcs-moment .tcs-context { margin:13px 0 0; line-height:1.84; white-space:pre-wrap; }
.tcs-root .tcs-next {
  display:flex; gap:14px; flex-wrap:wrap; align-items:center; margin-top:24px;
}
.tcs-root .tcs-next .tcs-btn-primary {
  font-size:14px; font-weight:600; padding:10px 17px; border-radius:10px; line-height:1.5;
  white-space:normal; text-align:left; max-width:100%; overflow-wrap:anywhere;
}
.tcs-root .tcs-next .tcs-plain { font-size:14px; }
.tcs-root .tcs-aside { margin-top:18px; display:flex; gap:18px; align-items:baseline; flex-wrap:wrap; font-size:13px; color:var(--tcs-muted); }
.tcs-root .tcs-paper-carry { display:block; border:none; padding:12px 0; border-top:1px solid var(--tcs-hair); }
.tcs-root .tcs-paper-carry-head { cursor:pointer; color:var(--tcs-muted); font-weight:500; font-size:13px; }
.tcs-root .tcs-paper-carry-row { padding:8px 0; }
.tcs-root .tcs-paper-carry-row > div { flex-wrap:wrap; }
.tcs-root .tcs-paper-row { min-width:0; flex-wrap:wrap; row-gap:3px; }
.tcs-root .tcs-hover-acts { flex-wrap:wrap; max-width:100%; position:static; padding:0 !important; background:none; }
.tcs-root .tcs-hover-acts:not(.is-pinned) { opacity:1; pointer-events:auto; }
.tcs-root .tcs-hover-acts:not(.is-pinned) > .tcs-btn { color:var(--tcs-muted); }
.tcs-root .tcs-inbox-card { background:none; border-radius:0; border:none; border-bottom:1px solid var(--tcs-hair); }
.tcs-root .tcs-paper-row-stop { font-size:14px; color:var(--tcs-fg); line-height:1.75; border-color:var(--tcs-border); }
.tcs-root .tcs-paper-row-meta { font-size:12px; }
.tcs-root .tcs-line-input { font-size:14px; }
.tcs-root .tcs-paper-wrap { user-select:text; }
.tcs-root .tcs-paper-row .tcs-hover-acts { pointer-events:auto; }
.tcs-root .tcs-paper-wrap > .tcs-promise { margin:4px 0 18px; }
.tcs-root .tcs-inbox-list .tcs-inbox-actions { border:0; padding:0; }
.tcs-root .tcs-row-tools { display:flex; gap:4px; align-items:center; max-width:100%; }
.tcs-root .tcs-row-tools button { min-height:30px; font-size:12px; color:var(--tcs-muted); background:none; border-color:transparent; }
.tcs-root .tcs-row-tools button:hover { background:var(--tcs-subtle); color:var(--tcs-heading); }
.tcs-root .tcs-row-tools:not(.is-revealed) > button:not([data-more-tools]):not(:first-child) { display:none; }
.tcs-root .tcs-row-tools.is-revealed { flex-wrap:wrap; margin-bottom:2px; }
.tcs-root .tcs-row-tools [data-more-tools] { font-size:16px; width:32px; align-self:center; letter-spacing:.03em; padding:0; justify-content:center; }
.tcs-root [data-close-reflect] { color:var(--tcs-fg); }
.tcs-root .tcs-paper-focus { flex-wrap:wrap; }
@media (hover:hover) and (pointer:fine) {
  .tcs-root .tcs-row-tools:not(.is-revealed) > button:first-child { opacity:0; }
  .tcs-root :is(.tcs-paper-row,.tcs-inbox-card):is(:hover,:focus-within) > .tcs-row-tools > button:first-child { opacity:1; }
}
@container tcs-desk (max-width:860px) {
  .tcs-root:not([data-cadence-view]) .tcs-bar { height:auto; flex-wrap:wrap; padding:8px 12px; }
  /* A 100%-high child in each wrapped flex line used the *whole* header as
     its reference, putting line two on top of the first day action in Logseq. */
  .tcs-root:not([data-cadence-view]) :is(.tcs-bar-left,.tcs-bar-right) { height:auto; min-height:32px; }
  .tcs-root:not([data-cadence-view]) .tcs-bar-left { flex:1 0 100%; }
  .tcs-root .tcs-stage { scroll-padding:12px; }
  .tcs-root:not([data-cadence-view]) .tcs-bar-right { flex:1; justify-content:flex-end; row-gap:0; flex-wrap:wrap; }
  .tcs-root .tcs-inbox-pane { width:min(340px,100%); position:absolute; inset:0 0 0 auto; z-index:6; box-shadow:var(--tcs-shadow-lg); }
  .tcs-root .tcs-cadence { margin:10px auto 12px; }
  .tcs-root .tcs-cadence button { padding:9px 12px; }
}
@container tcs-desk (max-width:620px) {
  .tcs-root .tcs-bar { padding-inline:9px !important; }
  .tcs-root[data-cadence-view] .tcs-bar { min-height:52px; height:auto; row-gap:0; flex-wrap:wrap; }
  .tcs-root[data-cadence-view] .tcs-bar-right { height:auto; flex-wrap:wrap; }
  .tcs-root[data-cadence-view] [data-time-caption] { letter-spacing:0; }
  .tcs-root .tcs-bar .tcs-btn { padding-inline:6px; min-height:38px; }
  .tcs-root .tcs-stage { padding-inline:15px !important; }
  .tcs-root .tcs-cadence { gap:0; max-width:calc(100% - 16px); }
  .tcs-root .tcs-cadence button { padding:6px clamp(6px,2.7cqw,14px); flex-direction:column; gap:2px; min-height:44px; font-size:12px; }
  .tcs-root .tcs-cadence span { display:none; }
  .tcs-root .tcs-cadence .tcs-dock-short { display:inline; }
  .tcs-root .tcs-paper-carry-row > div { flex-shrink:1 !important; }
  .tcs-root .tcs-moment { padding:10px 0 20px; }
  .tcs-root .tcs-moment .tcs-next { gap:8px 12px; }
  .tcs-root .tcs-slip { gap:8px; }
  .tcs-root .tcs-promise { display:block; }
  .tcs-root .tcs-promise summary { gap:5px 8px; flex-wrap:wrap; }
  .tcs-root .tcs-promise summary .tcs-thread-text { order:3; flex:1 0 100%; white-space:normal; }
  .tcs-root .tcs-legend-group { flex-wrap:wrap; }
  .tcs-root .tcs-bar-left { overflow:auto; }
  .tcs-root .tcs-week-strip { grid-template-columns:repeat(4, minmax(0, 1fr)); }
}
@media (prefers-reduced-motion:reduce) { .tcs-root * { scroll-behavior:auto !important; } }
`;
