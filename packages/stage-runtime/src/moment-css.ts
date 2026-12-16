export const MOMENT_CSS = `
.tcs-root .tcs-light-line { padding:0; margin-top:4px; }
.tcs-root .tcs-light-line h2 { font-size:19px; }
.tcs-root .tcs-light-line .tcs-next { margin-top:15px; }
.tcs-root .tcs-paper-lead { background:none; border:0; font-size:14px; font-weight:600; color:var(--tcs-primary);
  cursor:pointer; min-height:34px; padding:5px 0; display:inline-flex; align-items:center; gap:8px; text-align:start; }
.tcs-root .tcs-paper-lead::after { content:""; width:5px; height:5px; border-top:1px solid; border-right:1px solid; transform:rotate(45deg); }
.tcs-root .tcs-paper-lead:hover { text-decoration:underline; text-underline-offset:5px; }
.tcs-root [data-shutdown-form] button[type=submit]:disabled { background:var(--tcs-subtle); color:var(--tcs-muted);
  border-color:transparent; opacity:1; cursor:default; }
.tcs-root [data-shutdown-form] [data-close-paper] { color:var(--tcs-primary); margin:8px 0 0; padding-inline:0; }
.tcs-root [data-shutdown-form] [data-shutdown-week]:disabled { cursor:default; color:var(--tcs-muted); text-decoration:none; }
.tcs-root [data-shutdown-form] .tcs-effect { font-size:14px; margin:2px 0 9px; color:var(--tcs-muted); }
.tcs-root [data-attention-view=shutdown] .tcs-intro { margin-bottom:10px; }
.tcs-root [data-attention-view=shutdown] .tcs-thread { margin-bottom:18px; gap:3px; }
.tcs-root [data-shutdown-form] { padding-block:20px; }
.tcs-root [data-shutdown-form] .tcs-eyebrow { margin-bottom:4px; }
.tcs-root [data-shutdown-form] .tcs-fold { margin:4px 0; }
.tcs-root [data-shutdown-form] [data-morning-rest] ul { list-style:none; display:flex; flex-wrap:wrap;
  margin:0; padding:0 0 4px 12px; gap:4px 22px; font-size:14px; color:var(--tcs-muted); }
.tcs-root [data-morning-rest] li { overflow-wrap:anywhere; min-width:0; }
.tcs-root [data-change-first] .tcs-ruled { field-sizing:content; min-height:40px; max-height:148px; }
.tcs-root [data-shutdown-form] .tcs-next { margin-top:16px; }
.tcs-root [data-attention-view="morning"] [data-morning-choice] + .tcs-thread { margin:var(--tcs-gap) 0 0; }
.tcs-root .tcs-moment .tcs-context.is-fact { font-size:14px; color:var(--tcs-muted); margin-top:4px; }
.tcs-root .tcs-moment .tcs-prior-fact { margin:12px 0 14px; font-size:14px; color:var(--tcs-muted); }
.tcs-root .tcs-scheduled { color:var(--tcs-success); font-size:13px; margin-inline-start:6px; }
.tcs-root .tcs-capture { min-width:0; }
.tcs-root .tcs-capture > summary { list-style:none; cursor:pointer; }
.tcs-root .tcs-capture > summary::-webkit-details-marker { display:none; }
.tcs-root .tcs-peek { color:var(--tcs-sky); font-size:13px; flex-shrink:0; }
.tcs-root .tcs-capture[open] .tcs-peek span:first-child,
.tcs-root .tcs-capture:not([open]) .tcs-peek span:last-child { display:none; }
.tcs-root .tcs-source-line { color:var(--tcs-muted); font-size:13px; padding:3px 0 9px; }
.tcs-root .tcs-capture[open] .tcs-thread-text { white-space:pre-wrap; overflow-wrap:anywhere; }
.tcs-root .tcs-capture[open] summary { align-items:baseline; }
.tcs-root .tcs-fold { margin-top:10px; }
.tcs-root .tcs-fold > summary, .tcs-root .tcs-others > summary {
  cursor:pointer; font-size:14px; color:var(--tcs-sky); padding:6px 0; line-height:1.55;
}
.tcs-root .tcs-fold > p { margin:6px 0 8px 16px; }
.tcs-root .tcs-fold > summary::marker { font-size:.8em; }
.tcs-root .tcs-fold > summary:hover,.tcs-root .tcs-capture summary:hover .tcs-peek { color:var(--tcs-heading); }
.tcs-root .tcs-promise > .tcs-others { flex:0 0 auto; }
.tcs-root .tcs-promise > .tcs-others[open] { flex-basis:100%; }
.tcs-root .tcs-promise .tcs-others[open] > .tcs-capture { margin:4px 0; }
.tcs-root .tcs-promise .tcs-others > summary { font-size:13px; }
.tcs-root .tcs-moment .tcs-effective { margin:14px 0 4px; }
.tcs-root [data-attention-view=quarter]:has([data-quarter-draft][open]) .tcs-effective { margin:8px 0 0; }
.tcs-root .tcs-moment .tcs-effective .tcs-eyebrow { margin-bottom:5px; }
.tcs-root .tcs-moment .tcs-effective .tcs-prior-fact { margin:8px 0; }
.tcs-root .tcs-effective > p:not(.tcs-eyebrow,.tcs-prior-fact) { margin-top:8px; white-space:pre-wrap; }
.tcs-root .tcs-effective > p:not(.tcs-eyebrow) > span:not([class]) { color:var(--tcs-muted); margin-right:12px; font-size:14px; }
.tcs-root .tcs-draft { border-top:1px solid var(--tcs-hair); padding-top:3px; }
.tcs-root .tcs-draft[open] { margin-top:4px; }
.tcs-root .tcs-draft > summary { margin-bottom:6px; }
.tcs-root .tcs-draft > .tcs-sheet { padding-block:18px; }
.tcs-root .tcs-draft .tcs-quarter-columns { margin:12px 0; }
.tcs-root .tcs-draft .tcs-next { margin-top:15px; }
.tcs-root .tcs-booked p { display:flex; align-items:baseline; gap:8px; justify-content:space-between; }
.tcs-root .tcs-booked button { flex-shrink:0; }
.tcs-root .tcs-booked p > span { font-size:13px; }
.tcs-root .tcs-others[open] > summary { margin-left:0; }
.tcs-root .tcs-moment [data-constraint] .tcs-thread-text { white-space:normal; }
.tcs-root .tcs-moment [data-shutdown-form] [data-first-step] { font-size:20px; }
.tcs-root .tcs-footnotes { margin-top:18px; display:grid; gap:4px; color:var(--tcs-muted); font-size:13px; }
.tcs-root .tcs-moment .tcs-ruled {
  width:100%; font:inherit; font-size:16px; line-height:1.9; padding:2px 0 6px; display:block;
  border:none; resize:vertical; background:none; color:var(--tcs-heading); border-radius:0;
  box-shadow:none; border-bottom:1px solid var(--tcs-border); caret-color:var(--tcs-primary);
}
.tcs-root .tcs-moment .tcs-ruled:focus {
  border-bottom-color:var(--tcs-primary); outline:none;
}
.tcs-root .tcs-moment :is(textarea,input)::placeholder { color:var(--tcs-muted); opacity:1; }
.tcs-root .tcs-moment .tcs-held { font-size:16px; margin-bottom:14px; }
.tcs-root .tcs-held > span,.tcs-root .tcs-recent summary > span:first-child,.tcs-root .tcs-booked > span { font-size:13px; color:var(--tcs-muted); }
.tcs-root .tcs-recent { margin:0 0 18px; min-width:0; line-height:1.75; }
.tcs-root .tcs-recent > summary { display:flex; align-items:center; gap:14px; min-height:32px; cursor:pointer; }
.tcs-root .tcs-recent > summary::after { content:"看记录"; color:var(--tcs-sky); font-size:13px; }
.tcs-root .tcs-recent[open] > summary::after { content:"收起"; }
.tcs-root .tcs-recent .tcs-thread-text { color:var(--tcs-fg); font-size:14px; }
.tcs-root .tcs-recent p { margin:6px 0; font-size:14px; padding-left:12px; border-left:2px solid var(--tcs-border); }
.tcs-root [data-attention-view=weekend] .tcs-sheet { padding-block:20px; }
.tcs-root [data-attention-view=weekend] .tcs-intro { margin-bottom:12px; }
.tcs-root [data-attention-view=weekend] .tcs-prior-fact { margin:8px 0 12px; }
.tcs-root .tcs-moment .tcs-week-constraint { margin:-10px 0 8px; font-size:14px; }
.tcs-root .tcs-week-constraint span { color:var(--tcs-muted); font-size:13px; margin-right:12px; }
.tcs-root .tcs-week-mist { display:grid; gap:16px; grid-template-columns:repeat(5,minmax(0,1fr)); margin:0 0 24px; }
.tcs-root .tcs-week-mist > div { display:grid; gap:7px; font-size:13px; line-height:1.45; }
.tcs-root .tcs-week-mist > div > :last-child { font-size:12px; color:var(--tcs-muted); }
.tcs-root .tcs-week-mist i {
  height:7px; border-radius:6px; overflow:hidden; background:color-mix(in srgb,var(--tcs-sky) 8%,transparent);
}
.tcs-root .tcs-week-mist b {
  display:block; height:100%; border-radius:inherit;
  background:linear-gradient(90deg,color-mix(in srgb,var(--tcs-sky) 72%,transparent),color-mix(in srgb,var(--tcs-sky) 38%,transparent));
}
.tcs-root .tcs-week-choice { display:flex; gap:16px; justify-content:space-between; align-items:baseline;
  border-top:1px solid var(--tcs-hair); padding:12px 0; }
.tcs-root .tcs-week-choice > div { min-width:0; }
.tcs-root .tcs-week-choice > button { flex-shrink:0; }
.tcs-root .tcs-week-choice h2 { font-size:17px; }
.tcs-root .tcs-week-choice .tcs-eyebrow { margin-bottom:4px; }
.tcs-root .tcs-week-choice .tcs-context { margin-top:5px; font-size:14px; }
.tcs-root .tcs-custom-week { margin-top:8px; }
.tcs-root .tcs-custom-week > summary { font-size:13px; color:var(--tcs-muted); cursor:pointer; }
.tcs-root .tcs-booked { color:var(--tcs-success); margin:12px 0; }
.tcs-root .tcs-pick-area { display:flex; gap:8px 18px; justify-content:space-between; flex-wrap:wrap; align-items:center; }
.tcs-root .tcs-pick-area select { border:0; max-width:100%; cursor:pointer; color:var(--tcs-heading); font-size:18px;
  background:none; font-weight:600; min-height:36px; text-overflow:ellipsis; }
.tcs-root .tcs-pick-area select option { background:var(--tcs-card); }
.tcs-root .tcs-pick-area [role=group] { display:flex; flex-wrap:wrap; gap:9px; }
.tcs-root .tcs-pick-area .tcs-plain[aria-pressed=true] { color:var(--tcs-primary);
  text-decoration:underline; text-underline-offset:7px; text-decoration-thickness:2px; }
.tcs-root .tcs-quarter-columns { margin:26px 0 18px; display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:26px; }
.tcs-root .tcs-quarter-columns span { color:var(--tcs-muted); display:block; margin-bottom:7px; font-size:13px; }
.tcs-root .tcs-quarter-columns label:first-child span { color:var(--tcs-primary); }
.tcs-root .tcs-maintain, .tcs-root .tcs-maintain label { display:flex; align-items:baseline; gap:12px; flex-wrap:wrap; }
.tcs-root .tcs-maintain label { flex:1; color:var(--tcs-muted); font-size:13px; }
.tcs-root .tcs-maintain .tcs-line-input { flex:1 1 160px; width:auto; padding:4px 0; min-width:0; color:var(--tcs-fg); }
.tcs-root .tcs-maintain button { padding-inline:0; }
.tcs-root .tcs-floor { margin-top:12px; font-size:14px; }
.tcs-root .tcs-floor span,.tcs-root .tcs-maintain button { font-size:13px; color:var(--tcs-success); }
.tcs-root .tcs-floor span { margin-inline-end:14px; }
.tcs-root .tcs-quarter-impact:not(:empty) { margin-top:10px; font-size:14px; color:var(--tcs-primary); }
@container (max-width:540px) {
  .tcs-root .tcs-capture .tcs-slip { flex-wrap:wrap; gap:4px 10px; }
  .tcs-root .tcs-capture .tcs-thread-text { order:3; flex:1 0 100%; }
  .tcs-root .tcs-moment [data-constraint] { align-items:baseline; }
  .tcs-root .tcs-moment .tcs-fold > summary { padding-block:9px; }
  .tcs-root .tcs-fold > p { margin-inline-start:4px; }
  .tcs-root .tcs-quarter-columns label { min-width:0; }
  .tcs-root .tcs-week-mist { gap:6px; }
  .tcs-root .tcs-recent > summary { gap:4px 8px; flex-wrap:wrap; }
  .tcs-root .tcs-recent .tcs-thread-text { order:3; flex:1 0 100%; }
  .tcs-root .tcs-moment .tcs-paper-lead { margin-right:6px; }
  .tcs-root .tcs-intro { margin-bottom:12px; }
  .tcs-root .tcs-quarter-columns { grid-template-columns:1fr; gap:14px; }
  .tcs-root .tcs-quarter-columns textarea { max-height:72px; }
  .tcs-root .tcs-week-choice { flex-wrap:wrap; gap:6px; }
}
`;
