/** Shared desk geometry. The width is the stage's own width, not the browser:
 * Logseq caps the host at 1160px, and an inbox may already occupy its right edge. */
export const CLOSURE_CSS = `
.tcs-root[data-cadence-view] .tcs-stage:has(.tcs-closure),
.tcs-root[data-active-tab=reflect] .tcs-stage { padding:0 !important; min-height:0; }
.tcs-root .tcs-moment:has(.tcs-closure) {
  width:100%; max-width:1200px; height:100%; min-height:0;
  margin-inline:auto; padding:8px clamp(18px,3.4cqw,42px) 4px; justify-content:start;
}
.tcs-root .tcs-closure {
  display:grid; grid-template-columns:minmax(0, 42fr) minmax(0, 58fr);
  grid-template-rows:minmax(0,1fr); min-height:0; height:100%;
  column-gap:clamp(12px,2cqw,32px); isolation:isolate;
}
.tcs-root .tcs-closure-overview, .tcs-root .tcs-closure-focus {
  min-width:0; min-height:0; overflow:auto; scroll-padding:16px;
  scrollbar-width:thin; scrollbar-color:var(--tcs-border) transparent; overscroll-behavior:contain;
}
.tcs-root .tcs-closure-overview {
  border-inline-end:1px solid var(--tcs-hair); padding:8px clamp(16px,2.6cqw,34px) 22px 6px;
  font-size:14px; line-height:1.58;
  background:linear-gradient(var(--tcs-border),var(--tcs-border)) right var(--tcs-list-y,0)
    / 3px var(--tcs-list-mark,0) no-repeat;
}
.tcs-root .tcs-exit-sheet {
  width:min(100%,410px); padding:24px; border-radius:16px; background:var(--tcs-card);
  color:var(--tcs-heading); box-shadow:var(--tcs-shadow-lg);
}
.tcs-root .tcs-exit-sheet .tcs-restart-foot { gap:14px; flex-wrap:wrap; }
.tcs-root .tcs-closure-overview :is(.tcs-week-mist,.tcs-week-constraint,.tcs-cal-issue,[data-week-pool] > .tcs-eyebrow) {
  padding-inline:11px;
}
.tcs-root .tcs-closure-overview .tcs-week-mist { gap:clamp(5px,1cqw,12px); }
.tcs-root .tcs-closure-overview .tcs-week-mist > div { align-content:start; text-wrap:balance; }
.tcs-root .tcs-closure-overview [data-week-pool] > .tcs-eyebrow,
.tcs-root .tcs-closure-overview [data-week-review-list]:not(:empty) { margin-top:20px; }
.tcs-root .tcs-closure-group + .tcs-closure-group { margin-top:15px; }
.tcs-root .tcs-closure-group > h3 {
  display:flex; align-items:baseline; justify-content:space-between; gap:12px;
  font-weight:560; font-size:13px; line-height:1.6; letter-spacing:.02em;
  color:var(--tcs-muted); margin:0 0 6px; padding-inline:11px;
}
.tcs-root .tcs-closure-group > h3 > :last-child { font-size:12px; font-weight:460; letter-spacing:0; text-align:right; }
.tcs-root .tcs-closure-row {
  display:grid; grid-template-columns:minmax(0,1fr) auto; width:100%; position:relative;
  background:none; border:0; border-radius:8px; box-shadow:none; margin:0;
  gap:3px 12px; min-height:36px; text-align:left; padding:7px 11px; align-items:baseline;
  cursor:pointer; font:inherit; line-height:1.52; color:var(--tcs-fg);
  white-space:normal; overflow-wrap:anywhere; transition:background-color .14s;
}
.tcs-root .tcs-closure-row:hover { background:var(--tcs-subtle); }
.tcs-root .tcs-closure-meta { font-size:12px; color:var(--tcs-muted); text-align:right; max-width:15em; }
.tcs-root .tcs-closure-detail { font-size:12.5px; color:var(--tcs-muted); grid-column:1/-1; }
.tcs-root .tcs-closure-title:only-child { grid-column:1/-1; }
.tcs-root .tcs-closure-row[aria-pressed=true] { background:var(--tcs-primary-soft); }
.tcs-root .tcs-closure-row[aria-pressed=true]::before {
  content:""; height:16px; width:3px; background:var(--tcs-primary); position:absolute;
  left:0; top:10px; border-radius:2px;
}
.tcs-root .tcs-closure-row[aria-pressed=true] .tcs-closure-title { color:var(--tcs-heading); font-weight:590; }
.tcs-root .tcs-closure-focus {
  padding:9px clamp(12px,2.3cqw,26px) 30px; container-type:inline-size;
  font-size:15px; line-height:1.73; outline:none;
}
.tcs-root .tcs-closure-focus > :first-child { margin-top:0; }
.tcs-root .tcs-closure-focus .tcs-sheet { padding:clamp(16px,5cqw,28px); border-radius:16px; }
.tcs-root .tcs-closure-focus .tcs-intro h1 { font-size:clamp(21px,4.4cqw,26px); }
.tcs-root .tcs-closure-focus .tcs-next { gap:9px 14px; }
.tcs-root .tcs-closure-focus :is(input,textarea) { max-width:100%; }
.tcs-root .tcs-closure-focus .tcs-maintain label { min-width:0; }
.tcs-root .tcs-closure-focus .tcs-next button { max-width:100%; white-space:normal; }
.tcs-root .tcs-closure-focus .tcs-plain { font-size:14px; }
.tcs-root .tcs-closure-focus [data-morning-choice] { margin-top:clamp(24px,12vh,116px); }
.tcs-root .tcs-closure-focus [data-morning-choice].tcs-light-line { padding-inline:8px; }
.tcs-root .tcs-closure-switch { display:none; }
.tcs-root .tcs-bar [data-stage-back] { display:flex; gap:9px; align-items:center; white-space:nowrap; flex-shrink:0; }
.tcs-root .tcs-bar [data-stage-back]::before {
  content:""; width:6px; height:6px; border-inline-start:1.5px solid; border-block-end:1.5px solid;
  transform:rotate(45deg);
}
.tcs-root .tcs-bar [data-time-caption] { margin-inline-end:auto; }
.tcs-root .tcs-bar [data-tcs-close] { font-size:13px; color:var(--tcs-muted); }
.tcs-root .tcs-bar [data-close-reflect] { font-size:14px; }
.tcs-root [data-tcs-toggle-inbox][aria-expanded=true] { color:var(--tcs-primary); background:var(--tcs-primary-soft); }
.tcs-root .tcs-closure-focus button:disabled { opacity:1; color:var(--tcs-muted); background:var(--tcs-subtle); border-color:transparent; }
.tcs-root .tcs-closure-focus button:disabled:not(.tcs-btn-primary) { background:transparent; }
@container (max-width:859px) {
  .tcs-root .tcs-closure { grid-template-columns:minmax(0,1fr); grid-template-rows:auto minmax(0,1fr); }
  .tcs-root .tcs-closure-switch { display:flex; align-items:center; justify-content:center; gap:20px; margin:0 auto 8px; }
  .tcs-root .tcs-closure-switch button {
    background:none; padding:4px 6px 7px; border:0; border-bottom:2px solid transparent; border-radius:0;
    color:var(--tcs-muted); font-size:14px; cursor:pointer;
  }
  .tcs-root .tcs-closure-switch [aria-pressed=true] { font-weight:580; border-color:currentColor; color:var(--tcs-primary); }
  .tcs-root .tcs-closure[data-closure-pane=overview] > .tcs-closure-focus,
  .tcs-root .tcs-closure[data-closure-pane=focus] > .tcs-closure-overview { display:none; }
  .tcs-root .tcs-closure > :is(.tcs-closure-overview,.tcs-closure-focus) {
    width:min(100%,670px); margin-inline:auto; border:0; padding:7px 15px 18px;
  }
}
@container tcs-desk (max-width:860px) {
  /* At this size the pocket is a distinct layer. Leave the paper mounted
     (including its drafts and scroll position), with no half-covered controls. */
  .tcs-root .tcs-body.has-pocket .tcs-stage-wrap { display:none; }
  .tcs-root .tcs-inbox-pane:not(.is-collapsed) {
    inset:0; width:100%; border:0; box-shadow:none;
    padding-inline:clamp(0px, calc(50cqw - 290px), 90px);
  }
}
@container tcs-desk (max-width:620px) {
  .tcs-root .tcs-moment:has(.tcs-closure) { padding:0 4px; }
  .tcs-root .tcs-closure-meta { max-width:10em; }
  .tcs-root .tcs-bar [data-stage-back] { margin-right:auto; }
  .tcs-root .tcs-closure-focus [data-morning-choice] { margin-top:8px; }
}
@media (prefers-reduced-motion:no-preference) {
  .tcs-root .tcs-closure-focus.is-switching > * { animation:tcs-change-paper .14s ease-out both; }
  @keyframes tcs-change-paper { from { transform:translateY(3px); } to { transform:none; } }
}
`;
