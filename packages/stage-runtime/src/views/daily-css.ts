export const DAILY_CSS = `
.tcs-root .tcs-day-heading {
  display:flex; align-items:baseline; gap:4px 12px; flex-wrap:wrap; margin:0 11px 14px;
}
.tcs-root .tcs-day-heading h1 { font-size:21px; letter-spacing:.03em; margin-right:auto; }
.tcs-root .tcs-day-heading :is(span,p) { font-size:13px; font-weight:450; }
.tcs-root .tcs-day-heading p { flex-basis:100%; color:var(--tcs-muted); }
.tcs-root [data-day-unread], .tcs-root .tcs-closure-overview > [data-constraint] { margin:0 11px 9px; padding:0; }
.tcs-root .tcs-closure-overview [data-closure-id^="done:"] .tcs-closure-meta,
.tcs-root .tcs-closure-overview [data-closure-id^="sweep:"] .tcs-closure-meta { color:var(--tcs-success); }
.tcs-root .tcs-day-periods { margin-bottom:17px; }
.tcs-root .tcs-day-periods:empty { display:none; }
.tcs-root .tcs-day-periods .tcs-closure-group {
  display:grid; grid-template-columns:3.3em minmax(0,1fr); gap:0 4px; margin-top:9px;
}
.tcs-root .tcs-day-periods h3 { padding:7px 0 0 11px; grid-column:1; grid-row:1; align-self:start; margin:0; }
.tcs-root .tcs-day-periods h3 > :empty { display:none; }
.tcs-root .tcs-day-periods .tcs-closure-row { grid-column:2; }
.tcs-root .tcs-day-periods .tcs-closure-meta { font-variant-numeric:tabular-nums; }
.tcs-root .tcs-day-tally .tcs-closure-group { grid-template-columns:7.15em minmax(0,1fr); margin-top:7px; }
.tcs-root .tcs-day-tally .tcs-closure-row { min-height:33px; padding-block:5px; }
.tcs-root .tcs-day-tally h3 { gap:3px; padding-top:6px; }
.tcs-root .tcs-day-tally h3 > span:last-child { font-size:12px; }
.tcs-root .tcs-day-tally .tcs-closure-group:has([data-closure-id^="day:"]) h3 {
  grid-column:1/-1; justify-content:flex-start; gap:12px; padding-block:2px;
}
.tcs-root .tcs-day-tally .tcs-closure-group:has([data-closure-id^="day:"]) h3 > span:first-child {
  min-width:7.15em;
}
.tcs-root .tcs-day-inspect { margin:0 0 16px; padding-inline:8px; }
.tcs-root .tcs-day-inspect .tcs-eyebrow { margin-bottom:6px; }
.tcs-root .tcs-day-inspect .tcs-context { margin-top:7px; }
.tcs-root .tcs-day-inspect h2 { font-size:18px; font-weight:550; white-space:pre-wrap; }
.tcs-root .tcs-day-inspect .tcs-next { margin-top:6px; }
.tcs-root .tcs-day-inspect + [data-shutdown-form] { padding-block:16px; }
.tcs-root .tcs-day-inspect + [data-shutdown-form] .tcs-next { margin-top:10px; }
.tcs-root .tcs-day-inspect + [data-shutdown-form] [data-close-paper] { margin-top:4px; }
.tcs-root .tcs-day-interval { display:flex; align-items:baseline; gap:12px; line-height:1.6; font-size:14px; }
.tcs-root .tcs-day-interval > span { color:var(--tcs-muted); font-size:13px; white-space:nowrap; }
.tcs-root [data-shutdown-form] .tcs-thread { margin:6px 0 14px; }
.tcs-root [data-shutdown-form] [data-morning-rest] > summary { font-size:13px; color:var(--tcs-muted); }
.tcs-root [data-shutdown-form] [data-change-first] > summary { color:var(--tcs-fg); }
.tcs-root [data-shutdown-form] .tcs-fold > summary:hover { text-decoration:underline; text-underline-offset:4px; }
.tcs-root [data-shutdown-form] [data-close-paper] { min-height:38px; margin-top:13px; }
.tcs-root .tcs-closure-focus [data-choice-next] { margin-left:auto; font-size:13px; }
.tcs-root .tcs-closure-focus [data-choice-next]::after { content:""; width:5px; height:5px;
  border-top:1px solid; border-right:1px solid; transform:rotate(45deg); margin-left:6px; }
@container tcs-desk (min-width:860px) and (max-width:1040px) {
  .tcs-root .tcs-day-tally .tcs-closure-group { display:block; }
  .tcs-root .tcs-day-tally h3 { padding-right:11px; }
}
@container tcs-desk (max-width:430px) {
  .tcs-root .tcs-day-periods .tcs-closure-group { display:block; }
  .tcs-root .tcs-day-periods h3 { padding-right:11px; }
}
@container (max-width:400px) {
  .tcs-root .tcs-day-interval { flex-wrap:wrap; gap:0 8px; }
  .tcs-root .tcs-closure-focus [data-choice-next] { margin-left:0; }
}
`;
