export const PLANNING_CSS = `
.tcs-root {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: var(--tcs-bg);
  color: var(--tcs-fg);
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", sans-serif;
  font-size: 13.5px;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
  overflow: hidden;
  user-select: none;
  position: relative;
}
.tcs-root *, .tcs-root *::before, .tcs-root *::after { box-sizing: border-box; }
.tcs-root :where(button, input, textarea) { font-family: inherit; color: inherit; }
.tcs-root :where(button) { font-size: inherit; }

.tcs-bar {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  height: 44px; padding: 0 14px; border-bottom: 1px solid var(--tcs-hair);
  background: var(--tcs-bg); flex-shrink: 0; z-index: 4;
}
.tcs-bar-left { display: flex; align-items: center; gap: 6px; flex: 1 1 auto; min-width: 0; height: 100%; overflow: hidden; }
.tcs-bar-right { display: flex; align-items: center; gap: 4px; flex-shrink: 0; height: 100%; }
.tcs-bar-right .tcs-btn { padding: 4px 8px; }
.tcs-bc { display: flex; align-items: center; gap: 3px; font-size: 12px; flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tcs-bc-btn {
  border: none; background: transparent; padding: 3px 6px; border-radius: 5px;
  cursor: pointer; color: var(--tcs-muted); white-space: nowrap;
  overflow: hidden; text-overflow: ellipsis; max-width: 140px; flex-shrink: 1;
}
.tcs-bc-btn:hover { background: var(--tcs-subtle); color: var(--tcs-fg); }
.tcs-bc-btn.is-current { color: var(--tcs-fg); font-weight: 500; }
.tcs-bar-right [data-tcs-close] { flex-shrink: 0; padding-inline: 7px; }

.tcs-btn {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 4px 10px; border-radius: 6px; border: 1px solid var(--tcs-border);
  background: transparent; color: var(--tcs-fg); font-size: 12px; font-weight: 500;
  cursor: pointer; white-space: nowrap; transition: border-color 140ms ease, background-color 140ms ease, color 140ms ease, opacity 140ms ease;
}
.tcs-btn:hover:not(:disabled) { border-color: var(--tcs-fg); background: var(--tcs-subtle); }
.tcs-btn:disabled { opacity: 0.38; cursor: not-allowed; }
.tcs-btn-ghost { background: transparent; border-color: transparent; color: var(--tcs-muted); font-weight: 400; }
.tcs-btn-ghost:hover:not(:disabled) { background: var(--tcs-subtle); color: var(--tcs-fg); border-color: transparent; }
.tcs-btn-accent { background: transparent; border-color: transparent; color: var(--tcs-primary); font-weight: 500; }
.tcs-btn-accent:hover:not(:disabled) { background: var(--tcs-primary-soft); color: var(--tcs-primary); border-color: transparent; }
.tcs-btn-primary { background: var(--tcs-primary); color: var(--tcs-primary-fg); border-color: var(--tcs-primary); }
.tcs-btn-primary:hover:not(:disabled) { opacity: 0.9; background: var(--tcs-primary); border-color: var(--tcs-primary); }
.tcs-btn-sm { padding: 3px 8px; border-radius: 5px; font-size: 12px; }
.tcs-btn-pill { border-radius: 999px; }

.tcs-body { flex: 1; display: flex; min-height: 0; position: relative; overflow: hidden; }
.tcs-stage-wrap {
  flex: 1; position: relative; min-width: 0; display: flex; flex-direction: column; overflow: hidden;
  background: var(--tcs-bg);
}
.tcs-root[data-active-tab="season"] .tcs-stage-wrap {
  background-image: radial-gradient(color-mix(in srgb, var(--tcs-fg) 9%, transparent) 1px, transparent 1px);
  background-size: 22px 22px;
}
.tcs-legend {
  padding: 6px 20px; display: flex; align-items: center; justify-content: space-between; gap: 10px;
  font-size: 11.5px; border-bottom: 1px solid var(--tcs-hair);
  background: color-mix(in srgb, var(--tcs-bg) 88%, transparent);
  flex-shrink: 0; z-index: 3; color: var(--tcs-muted);
}
.tcs-legend-group { display: flex; align-items: center; gap: 12px; flex-wrap: nowrap; flex-shrink: 0; }
.tcs-legend-item { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
.tcs-dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; flex-shrink: 0; }
.tcs-stage { flex: 1; position: relative; overflow: auto; padding: 20px 24px; container-type: inline-size; }
.tcs-stage, .tcs-inbox-list {
  scrollbar-width: thin;
  scrollbar-color: var(--tcs-border) transparent;
}
.tcs-stage::-webkit-scrollbar, .tcs-inbox-list::-webkit-scrollbar { width: 7px; height: 7px; }
.tcs-stage::-webkit-scrollbar-track, .tcs-inbox-list::-webkit-scrollbar-track { background: transparent; }
.tcs-stage::-webkit-scrollbar-thumb, .tcs-inbox-list::-webkit-scrollbar-thumb {
  background: var(--tcs-hair);
  border-radius: 999px;
  border: 2px solid transparent;
  background-clip: padding-box;
}
.tcs-stage:hover::-webkit-scrollbar-thumb, .tcs-inbox-list:hover::-webkit-scrollbar-thumb {
  background: var(--tcs-border);
  border: 2px solid transparent;
  background-clip: padding-box;
}

.tcs-inbox-pane {
  width: 292px; flex-shrink: 0; border-left: 1px solid var(--tcs-border);
  background: var(--tcs-sidebar); display: flex; flex-direction: column; min-height: 0; z-index: 3;
}
.tcs-inbox-head {
  padding: 9px 11px; border-bottom: 1px solid var(--tcs-card-border);
  display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 12px;
}
.tcs-inbox-sub {
  padding: 5px 11px; font-size: 11px; color: var(--tcs-muted);
  border-bottom: 1px solid var(--tcs-card-border);
  background: color-mix(in srgb, var(--tcs-bg) 60%, transparent);
}
.tcs-pocket-tabs {
  display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 3px;
  padding: 6px 8px; border-bottom: 1px solid var(--tcs-card-border);
  background: color-mix(in srgb, var(--tcs-bg) 50%, var(--tcs-sidebar));
}
.tcs-pocket-tab {
  border: 1px solid transparent; background: transparent; border-radius: 7px;
  padding: 4px 3px; font-size: 11px; color: var(--tcs-muted); cursor: pointer;
  display: flex; align-items: center; justify-content: center; gap: 3px; white-space: nowrap;
  transition: background 140ms, color 140ms, border-color 140ms;
}
.tcs-pocket-tab:hover { background: var(--tcs-subtle); color: var(--tcs-fg); }
.tcs-pocket-tab.is-active {
  background: var(--tcs-card); color: var(--tcs-fg); font-weight: 600;
  border-color: var(--tcs-card-border); box-shadow: var(--tcs-shadow-sm);
}
.tcs-pocket-tab.is-alert { color: var(--tcs-warning); }
.tcs-btn.is-sweep-ready {
  color: var(--tcs-muted);
}
.tcs-inbox-list { flex: 1; overflow-y: auto; padding: 9px; display: flex; flex-direction: column; gap: 8px; }
.tcs-inbox-card {
  border-radius: 10px; border: 1px solid var(--tcs-card-border); background: var(--tcs-card);
  padding: 9px 10px; cursor: grab; transition: all 160ms ease;
}
.tcs-inbox-card:active { cursor: grabbing; }
.tcs-inbox-card:hover { border-color: var(--tcs-warning); }
.tcs-inbox-card.is-dimmed { color: var(--tcs-muted); }
.tcs-inbox-card.is-dimmed:hover { opacity: 1; }
.tcs-inbox-actions {
  margin-top: 7px; padding-top: 6px; border-top: 1px solid var(--tcs-card-border);
  display: flex; flex-wrap: wrap; gap: 4px;
}
.tcs-inbox-chip-btn {
  border: 1px solid var(--tcs-card-border); background: var(--tcs-bg); color: var(--tcs-muted);
  border-radius: 6px; padding: 2px 6px; font-size: 10.5px; cursor: pointer;
  transition: border-color 140ms, color 140ms, background 140ms;
}
.tcs-inbox-chip-btn:hover { border-color: var(--tcs-primary); color: var(--tcs-fg); }
.tcs-inbox-chip-btn.is-primary {
  border-color: color-mix(in srgb, var(--tcs-success) 42%, var(--tcs-card-border));
  background: color-mix(in srgb, var(--tcs-success) 10%, var(--tcs-card));
  color: var(--tcs-success);
}
.tcs-ai-hint {
  margin-top: 6px; padding: 5px 7px; border-radius: 7px; font-size: 11px;
  border: 1px dashed color-mix(in srgb, var(--tcs-primary) 50%, var(--tcs-card-border));
  background: color-mix(in srgb, var(--tcs-primary) 6%, var(--tcs-card));
  display: flex; flex-direction: column; gap: 4px;
}
.tcs-ledger-row {
  border-radius: 9px; border: 1px solid var(--tcs-card-border); background: var(--tcs-card);
  padding: 8px 9px; display: flex; flex-direction: column; gap: 4px; font-size: 11.5px;
}
.tcs-ledger-row.is-undone { opacity: .86; }
.tcs-ledger-row { overflow-wrap: anywhere; }
.tcs-ledger-row [data-undo-ledger] { flex: none; white-space: nowrap; min-height: 28px; }
.tcs-ledger-row [data-ledger-keep], .tcs-ledger-row [data-ledger-cancel] { min-height: 28px; }
.tcs-sweep-strip {
  border-radius: 12px; border: 1px solid var(--tcs-card-border);
  background: color-mix(in srgb, var(--tcs-card) 92%, var(--tcs-sidebar));
  padding: 10px 13px;
}
.tcs-sweep-strip.is-ready {
  border-color: color-mix(in srgb, var(--tcs-warning) 48%, var(--tcs-card-border));
  background: color-mix(in srgb, var(--tcs-warning) 6%, var(--tcs-card));
}
.tcs-sweep-strip > summary {
  list-style: none; cursor: pointer; display: flex; align-items: center;
  justify-content: space-between; gap: 8px; flex-wrap: wrap;
}
.tcs-sweep-strip > summary::-webkit-details-marker { display: none; }
.tcs-sweep-body {
  margin-top: 10px; padding-top: 9px; border-top: 1px solid var(--tcs-card-border);
  display: flex; flex-direction: column; gap: 7px;
}

.tcs-tone-amber {
  background: color-mix(in srgb, var(--tcs-warning) 9%, var(--tcs-card));
  border-color: color-mix(in srgb, var(--tcs-warning) 42%, var(--tcs-card-border));
}
.tcs-tone-teal {
  background: color-mix(in srgb, var(--tcs-success) 8%, var(--tcs-card));
  border-color: color-mix(in srgb, var(--tcs-success) 40%, var(--tcs-card-border));
}
.tcs-tone-mismatch {
  background: color-mix(in srgb, var(--tcs-error) 7%, var(--tcs-card));
  border-color: color-mix(in srgb, var(--tcs-error) 46%, var(--tcs-border));
}
.tcs-tone-ghost {
  background: color-mix(in srgb, var(--tcs-primary) 8%, var(--tcs-card));
  border: 1.5px dashed color-mix(in srgb, var(--tcs-primary) 64%, transparent);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--tcs-primary) 12%, transparent),
              0 8px 20px -10px color-mix(in srgb, var(--tcs-primary) 28%, transparent);
}
.tcs-role-main {
  border-color: color-mix(in srgb, var(--tcs-primary) 54%, var(--tcs-border));
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--tcs-primary) 18%, transparent), var(--tcs-shadow-md);
}
.tcs-role-maintenance {
  background: color-mix(in srgb, var(--tcs-bg) 72%, var(--tcs-card));
  border-color: var(--tcs-card-border);
}
.tcs-domain-life {
  border-left: 3px solid color-mix(in srgb, var(--tcs-muted) 48%, transparent);
}

.tcs-badge {
  display: inline-flex; align-items: center; padding: 2px 7px; border-radius: 999px;
  font-size: 11px; font-weight: 500; white-space: nowrap; flex-shrink: 0;
}
.tcs-badge-amber {
  background: color-mix(in srgb, var(--tcs-warning) 15%, transparent);
  color: color-mix(in srgb, var(--tcs-warning) 88%, var(--tcs-fg));
  border: 1px solid color-mix(in srgb, var(--tcs-warning) 34%, transparent);
}
.tcs-badge-teal {
  background: color-mix(in srgb, var(--tcs-success) 14%, transparent);
  color: color-mix(in srgb, var(--tcs-success) 86%, var(--tcs-fg));
  border: 1px solid color-mix(in srgb, var(--tcs-success) 32%, transparent);
}
.tcs-badge-mismatch {
  background: color-mix(in srgb, var(--tcs-error) 13%, transparent);
  color: color-mix(in srgb, var(--tcs-error) 88%, var(--tcs-fg));
  border: 1px solid color-mix(in srgb, var(--tcs-error) 36%, transparent);
}
.tcs-badge-main {
  background: color-mix(in srgb, var(--tcs-primary) 15%, transparent);
  color: var(--tcs-primary);
  border: 1px solid color-mix(in srgb, var(--tcs-primary) 36%, transparent);
}
.tcs-badge-mist {
  background: color-mix(in srgb, var(--tcs-muted) 12%, transparent);
  color: var(--tcs-muted);
  border: 1px solid color-mix(in srgb, var(--tcs-muted) 26%, transparent);
}
.tcs-badge-ghost {
  background: color-mix(in srgb, var(--tcs-primary) 14%, transparent);
  color: var(--tcs-primary);
  border: 1px solid color-mix(in srgb, var(--tcs-primary) 34%, transparent);
}
.tcs-meta-line {
  font-size: 11.5px; color: var(--tcs-muted); line-height: 1.4;
  margin-top: 5px; padding-top: 5px; border-top: 1px solid var(--tcs-card-border);
}
.tcs-mismatch-note {
  margin-top: 6px; padding: 5px 8px; border-radius: 7px; font-size: 11.5px; line-height: 1.4;
  background: color-mix(in srgb, var(--tcs-error) 9%, transparent);
  color: color-mix(in srgb, var(--tcs-error) 86%, var(--tcs-fg));
  border: 1px solid color-mix(in srgb, var(--tcs-error) 28%, transparent);
}
.tcs-diag-notice {
  margin: 8px 9px 0; padding: 8px 10px; border-radius: 9px; font-size: 11.5px; line-height: 1.45;
  background: color-mix(in srgb, var(--tcs-warning) 9%, var(--tcs-card));
  border: 1px solid color-mix(in srgb, var(--tcs-warning) 32%, var(--tcs-card-border));
  color: var(--tcs-fg);
}
.tcs-cooled-box {
  margin-top: 8px; border-top: 1px solid var(--tcs-card-border); padding-top: 8px;
}
.tcs-cooled-box summary {
  cursor: pointer; font-size: 11.5px; color: var(--tcs-muted);
  display: flex; align-items: center; justify-content: space-between; gap: 6px; list-style: none;
  padding: 4px 2px;
}
.tcs-cooled-box summary::-webkit-details-marker { display: none; }
.tcs-cooled-list { display: flex; flex-direction: column; gap: 6px; margin-top: 6px; }
.tcs-role-bar { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; margin-top: 8px; }
.tcs-btn.is-active {
  background: color-mix(in srgb, var(--tcs-primary) 14%, var(--tcs-card));
  border-color: var(--tcs-primary);
  color: var(--tcs-primary);
}
.tcs-tabs {
  display: inline-flex; align-items: center; gap: 4px; height: 100%; flex-shrink: 0;
}
.tcs-tab {
  position: relative; height: 100%; border: none; background: transparent; padding: 0 11px;
  font-size: 13px; font-weight: 400; color: var(--tcs-muted); cursor: pointer; white-space: nowrap;
  transition: color 150ms ease;
}
.tcs-tab:hover { color: var(--tcs-fg); }
.tcs-tab.is-active {
  color: var(--tcs-fg); font-weight: 500;
}
.tcs-tab.is-active::after {
  content: "";
  position: absolute;
  left: 11px;
  right: 11px;
  bottom: -1px;
  height: 1.5px;
  background: var(--tcs-fg);
}
.tcs-inbox-pane.is-collapsed { display: none; }

/* Zero-Box Paper Schedule (Week / Today / Tomorrow) */
.tcs-paper-wrap {
  max-width: 960px; width: 100%; margin: 0 auto; padding: 10px 8px 72px;
  display: flex; flex-direction: column;
}
.tcs-paper-wrap.is-single { max-width: 740px; }
.tcs-paper-top {
  display: flex; align-items: baseline; justify-content: space-between; gap: 18px; flex-wrap: wrap;
  margin-bottom: 26px; padding-bottom: 14px; border-bottom: 1px solid var(--tcs-hair);
}
.tcs-paper-date-group { display: flex; align-items: baseline; gap: 22px; flex-wrap: wrap; }
.tcs-paper-date { font-size: 20px; font-weight: 600; letter-spacing: -0.02em; color: var(--tcs-fg); line-height: 1.3; }
.tcs-paper-submeta { font-size: 12px; color: var(--tcs-faint); }
.tcs-seg-text { display: inline-flex; gap: 18px; font-size: 13px; }
.tcs-seg-text button {
  border: 0; background: transparent; color: var(--tcs-faint); padding: 0 0 3px;
  cursor: pointer; border-bottom: 1.5px solid transparent; font-size: 13px;
  transition: color 150ms ease, border-color 150ms ease;
}
.tcs-seg-text button:hover { color: var(--tcs-muted); }
.tcs-seg-text button.is-active { color: var(--tcs-fg); font-weight: 500; border-bottom-color: var(--tcs-primary); }

.tcs-week-strip {
  display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 10px;
  margin-bottom: 26px; padding-bottom: 16px; border-bottom: 1px solid var(--tcs-hair);
  font-size: 12px; font-variant-numeric: tabular-nums;
}
.tcs-week-day { display: flex; flex-direction: column; gap: 3px; color: var(--tcs-faint); min-width: 0; }
.tcs-week-day.is-today { color: var(--tcs-fg); font-weight: 500; }
.tcs-week-day.is-tomorrow { color: var(--tcs-primary); }
.tcs-week-day-sub { font-size: 11.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tcs-week-bar { height: 2px; background: var(--tcs-hair); border-radius: 2px; overflow: hidden; margin-top: 3px; }
.tcs-week-bar-fill { height: 100%; background: var(--tcs-muted); transition: width 220ms ease; }
.tcs-week-day.is-today .tcs-week-bar-fill,
.tcs-week-day.is-tomorrow .tcs-week-bar-fill { background: var(--tcs-primary); }

.tcs-paper-cols {
  display: grid; grid-template-columns: 1fr; gap: 32px; align-items: start;
}
.tcs-paper-right {
  padding-top: 22px; border-top: 1px solid var(--tcs-hair);
  opacity: 0.8; transition: opacity 220ms ease;
}
.tcs-paper-right:hover, .tcs-paper-right:focus-within { opacity: 1; }
@container (min-width: 540px) {
  .tcs-paper-cols {
    grid-template-columns: minmax(0, 1.25fr) minmax(185px, 0.88fr);
    gap: 24px;
  }
  .tcs-paper-right {
    padding-top: 0; border-top: 0;
    padding-left: 22px; border-left: 1px solid var(--tcs-hair);
  }
}
@container (min-width: 720px) {
  .tcs-paper-cols {
    grid-template-columns: minmax(0, 1.32fr) minmax(220px, 0.92fr);
    gap: 40px;
  }
  .tcs-paper-right {
    padding-left: 30px;
  }
}

.tcs-paper-slot {
  margin-bottom: 28px;
  padding: 6px 10px 8px 12px;
  margin-left: -12px;
  border-left: 2px solid transparent;
  border-radius: 0 6px 6px 0;
  transition: border-color 180ms ease, background-color 180ms ease;
}
.tcs-paper-slot:last-child { margin-bottom: 0; }
.tcs-paper-slot.is-slot-target-hint {
  border-left-color: var(--tcs-primary);
  background: var(--tcs-primary-soft);
}
.tcs-slot-head {
  display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px;
}
.tcs-slot-name { font-size: 12.5px; font-weight: 600; color: var(--tcs-muted); letter-spacing: 0.03em; }
.tcs-slot-right { display: inline-flex; align-items: center; gap: 10px; }
.tcs-slot-space { font-size: 11.5px; color: var(--tcs-faint); font-variant-numeric: tabular-nums; }

.tcs-cap-dots { display: inline-flex; align-items: center; gap: 5px; }
.tcs-cap-dot {
  width: 6px; height: 6px; border-radius: 50%;
  border: 1.25px solid var(--tcs-border); display: inline-block;
}
.tcs-cap-dot.filled { background: var(--tcs-primary); border-color: var(--tcs-primary); }
.tcs-cap-dot.filled.soft { background: var(--tcs-muted); border-color: var(--tcs-muted); }
.tcs-cap-dot.over { background: var(--tcs-warning); border-color: var(--tcs-warning); }

.tcs-paper-cal {
  display: flex; align-items: baseline; justify-content: space-between; gap: 12px;
  font-size: 12.5px; color: var(--tcs-faint); font-variant-numeric: tabular-nums;
  padding: 3px 0 3px 10px; margin-bottom: 6px;
  border-left: 2px solid var(--tcs-hair);
}
.tcs-paper-cal.is-shield {
  color: var(--tcs-primary); border-left-color: var(--tcs-primary);
}
.tcs-paper-cal-time { margin-right: 10px; }

.tcs-paper-row {
  position: relative;
  display: flex; align-items: flex-start; justify-content: space-between; gap: 12px;
  padding: 7px 10px 7px 12px; margin-left: -12px;
  border-left: 2px solid transparent; border-radius: 0 6px 6px 0;
  transition: background-color 140ms ease;
}
.tcs-paper-row:hover { background: var(--tcs-subtle); }
.tcs-paper-row.is-main { border-left-color: var(--tcs-primary); }
.tcs-paper-row.is-done .tcs-paper-row-title { color: var(--tcs-muted); }
.tcs-paper-row-title { font-size: 14.5px; color: var(--tcs-fg); line-height: 1.5; }
.tcs-paper-row.is-main .tcs-paper-row-title { font-weight: 500; }
.tcs-paper-row.is-done .tcs-paper-row-title { text-decoration: line-through; }
.tcs-paper-row-meta { font-size: 12px; color: var(--tcs-muted); margin-top: 2px; line-height: 1.5; }
.tcs-paper-row-area { color: var(--tcs-primary); opacity: 0.88; margin-right: 7px; }
.tcs-paper-row-stop {
  font-size: 12px; color: var(--tcs-muted); margin-top: 4px; padding-left: 9px;
  border-left: 2px solid var(--tcs-fg);
}
.tcs-hover-acts {
  position: absolute; right: 6px; top: 5px;
  display: inline-flex; align-items: center; gap: 2px; flex-shrink: 0;
  padding: 1px 2px 1px 18px;
  background: linear-gradient(90deg, transparent 0%, var(--tcs-subtle) 18px, var(--tcs-subtle) 100%);
  border-radius: 5px;
  opacity: 0; pointer-events: none; transition: opacity 140ms ease;
}
.tcs-paper-row:hover .tcs-hover-acts,
.tcs-paper-row:focus-within .tcs-hover-acts { opacity: 1; pointer-events: auto; }
.tcs-hover-acts.is-pinned {
  position: static; padding: 0; background: transparent;
  opacity: 1; pointer-events: auto;
}
@media (hover: none) {
  .tcs-hover-acts { position: static; padding: 0; background: transparent; opacity: 1; pointer-events: auto; }
}

.tcs-paper-carry {
  padding: 0 0 16px 12px; margin-bottom: 24px;
  border-left: 2px solid var(--tcs-warning); border-bottom: 1px solid var(--tcs-hair);
  display: flex; flex-direction: column; gap: 8px;
}
.tcs-paper-carry-head {
  font-size: 12px; font-weight: 600; color: var(--tcs-warning); letter-spacing: 0.02em;
}
.tcs-paper-carry-row {
  display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap;
}
.tcs-paper-friction {
  margin-bottom: 20px; padding: 8px 0 8px 12px;
  border-left: 2px solid var(--tcs-warning);
  font-size: 13px; color: var(--tcs-fg);
  display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
}
.tcs-paper-focus {
  margin-bottom: 22px; padding: 8px 0 10px 12px;
  border-left: 2px solid var(--tcs-primary); border-bottom: 1px solid var(--tcs-hair);
  display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
}
.tcs-paper-ghost {
  margin-bottom: 16px; padding: 9px 12px;
  border-left: 1.5px dashed var(--tcs-primary); background: var(--tcs-primary-soft);
  border-radius: 0 6px 6px 0;
}
.tcs-paper-sweep {
  margin-top: 22px; padding-top: 14px; border-top: 1px solid var(--tcs-hair);
}
.tcs-paper-sweep.is-ready {
  padding-left: 12px; border-left: 2px solid var(--tcs-warning);
}
.tcs-paper-sweep > summary {
  list-style: none; cursor: pointer; display: flex; align-items: baseline;
  justify-content: space-between; gap: 10px; flex-wrap: wrap;
}
.tcs-paper-sweep > summary::-webkit-details-marker { display: none; }
.tcs-paper-sweep-body {
  margin-top: 10px; display: flex; flex-direction: column; gap: 4px;
}
.tcs-paper-foot-link {
  margin-top: 20px; padding-top: 14px; border-top: 1px solid var(--tcs-hair);
  display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
}
.tcs-line-form {
  display: flex; align-items: center; gap: 8px; margin-top: 6px;
}
.tcs-line-input {
  flex: 1; min-width: 140px; border: 0; border-bottom: 1px solid var(--tcs-hair);
  background: transparent; color: var(--tcs-fg); padding: 6px 0; font-size: 13px;
  outline: none; user-select: text; transition: border-color 150ms ease;
}
.tcs-line-input:focus { border-bottom-color: var(--tcs-primary); }
.tcs-line-input::placeholder { color: var(--tcs-faint); }
.tcs-paper-empty { padding: 4px 0; color: var(--tcs-faint); font-size: 12.5px; }
.tcs-r-label { font-size: 12px; font-weight: 600; color: var(--tcs-muted); letter-spacing: 0.03em; margin-bottom: 10px; }

/* Backwards-compatible classes kept for standalone /stage/app */
.tcs-time-wrap { max-width: 920px; margin: 0 auto; display: flex; flex-direction: column; gap: 12px; padding-bottom: 64px; }
.tcs-cal-strip {
  display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
  padding: 8px 12px; border-radius: 10px; border: 1px solid var(--tcs-card-border);
  background: var(--tcs-card); font-size: 11.5px; color: var(--tcs-muted);
}
.tcs-cal-days { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.tcs-cal-day {
  padding: 2px 7px; border-radius: 6px; background: var(--tcs-bg); border: 1px solid var(--tcs-card-border);
  font-size: 11px; color: var(--tcs-muted);
}
.tcs-cal-day.is-today { border-color: var(--tcs-primary); color: var(--tcs-fg); font-weight: 600; }
.tcs-cal-day.is-busy { color: var(--tcs-fg); }
.tcs-week-grid { display: grid; grid-template-columns: minmax(0, 1.45fr) minmax(240px, 1fr); gap: 14px; align-items: start; }
@media (max-width: 760px) { .tcs-week-grid { grid-template-columns: 1fr; } }
.tcs-panel {
  border-radius: 13px; border: 1px solid var(--tcs-border); background: var(--tcs-card);
  padding: 13px 15px; display: flex; flex-direction: column; gap: 9px; box-shadow: var(--tcs-shadow-sm);
}
.tcs-move-row {
  border-radius: 10px; border: 1px solid var(--tcs-card-border); background: var(--tcs-bg);
  padding: 9px 11px; display: flex; flex-direction: column; gap: 6px;
}
.tcs-move-row.is-done { opacity: 0.6; }
.tcs-slot-card {
  border-radius: 13px; border: 1px solid var(--tcs-border); background: var(--tcs-card);
  padding: 13px 15px; display: flex; flex-direction: column; gap: 9px; box-shadow: var(--tcs-shadow-sm);
  transition: border-color 150ms, background 150ms;
}
.tcs-slot-card.is-morning { border-color: color-mix(in srgb, var(--tcs-primary) 42%, var(--tcs-border)); }
.tcs-hard-event {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 6px 10px; border-radius: 8px; font-size: 12px;
  background: color-mix(in srgb, var(--tcs-muted) 8%, var(--tcs-bg));
  border-left: 3px solid color-mix(in srgb, var(--tcs-muted) 56%, transparent);
}
.tcs-hard-event.is-shield {
  border-left-color: var(--tcs-primary);
  background: color-mix(in srgb, var(--tcs-primary) 8%, var(--tcs-bg));
}
.tcs-carryover-tray {
  border-radius: 11px; border: 1px solid color-mix(in srgb, var(--tcs-warning) 36%, var(--tcs-card-border));
  background: color-mix(in srgb, var(--tcs-warning) 6%, var(--tcs-card));
  padding: 9px 12px; display: flex; flex-direction: column; gap: 7px;
}
.tcs-friction-bar {
  border-radius: 11px; border: 1px solid color-mix(in srgb, var(--tcs-warning) 44%, var(--tcs-border));
  background: color-mix(in srgb, var(--tcs-warning) 9%, var(--tcs-card));
  padding: 10px 12px; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
  font-size: 12px;
}
.tcs-focus-strip {
  border-radius: 11px; border: 1px solid color-mix(in srgb, var(--tcs-primary) 48%, var(--tcs-border));
  background: color-mix(in srgb, var(--tcs-primary) 7%, var(--tcs-card));
  padding: 9px 13px; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
}
.tcs-inline-input {
  flex: 1; min-width: 140px; border: 1px solid var(--tcs-card-border); border-radius: 7px;
  background: var(--tcs-bg); color: var(--tcs-fg); padding: 5px 9px; font-size: 12px; font-family: inherit;
  outline: none; user-select: text;
}
.tcs-inline-input:focus { border-color: var(--tcs-primary); }
.tcs-inline-form { display: flex; align-items: center; gap: 6px; }
.tcs-blank-hint { font-size: 12px; color: var(--tcs-muted); padding: 4px 2px; }

.tcs-amber-resonate {
  border-color: var(--tcs-warning) !important;
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--tcs-warning) 32%, transparent),
              0 10px 24px -10px color-mix(in srgb, var(--tcs-warning) 45%, transparent) !important;
  transform: translateY(-2px);
}
.tcs-drop-active {
  border-color: var(--tcs-warning) !important;
  background: color-mix(in srgb, var(--tcs-warning) 16%, var(--tcs-card)) !important;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--tcs-warning) 36%, transparent) !important;
  transform: scale(1.02);
}
.tcs-highlight-ring {
  border-color: var(--tcs-primary) !important;
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--tcs-primary) 55%, transparent),
              0 10px 24px -8px color-mix(in srgb, var(--tcs-primary) 38%, transparent) !important;
}

.tcs-l0-shell { display: flex; flex-direction: column; min-width: 640px; min-height: 100%; padding-bottom: 16px; }
.tcs-l0-board { position: relative; min-width: 640px; min-height: 460px; flex: 1 0 auto; }
.tcs-area-card {
  position: absolute; width: 274px; border-radius: 13px; border: 1px solid var(--tcs-border);
  background: var(--tcs-card); padding: 13px; cursor: pointer;
  transition: transform 180ms ease, box-shadow 180ms ease, border-color 180ms ease;
  box-shadow: var(--tcs-shadow-sm);
}
.tcs-area-card:hover { transform: translateY(-2px); box-shadow: var(--tcs-shadow-md); }
.tcs-drag-handle { cursor: grab; color: var(--tcs-muted); padding: 0 3px; font-size: 12px; }
.tcs-drag-handle:hover { color: var(--tcs-fg); }
.tcs-mini-row {
  display: flex; align-items: center; justify-content: space-between; gap: 7px;
  padding: 5px 9px; border-radius: 7px; margin-top: 6px;
  background: color-mix(in srgb, var(--tcs-bg) 86%, transparent);
  border: 1px solid var(--tcs-card-border); transition: border-color 140ms;
}
.tcs-mini-row:hover { border-color: var(--tcs-primary); }

.tcs-dormant-bar {
  margin-top: 16px;
  display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
  padding: 8px 12px; border-radius: 10px; border: 1px solid var(--tcs-card-border);
  background: color-mix(in srgb, var(--tcs-card) 86%, transparent);
  font-size: 11.5px; color: var(--tcs-muted);
}

.tcs-l1-wrap { max-width: 840px; margin: 0 auto; display: flex; flex-direction: column; gap: 14px; padding-bottom: 72px; }
.tcs-l1-hero {
  position: relative; border-radius: 14px; border: 1px solid var(--tcs-border);
  background: var(--tcs-card); padding: 15px 18px; box-shadow: var(--tcs-shadow-sm);
}
.tcs-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 12px; }
.tcs-proj-card {
  position: relative; border-radius: 13px; border: 1px solid var(--tcs-border);
  background: var(--tcs-card); padding: 14px; cursor: pointer;
  transition: all 170ms ease; box-shadow: var(--tcs-shadow-sm);
  display: flex; flex-direction: column; justify-content: space-between;
}
.tcs-proj-card:hover { transform: translateY(-2px); box-shadow: var(--tcs-shadow-md); }
.tcs-card-sub {
  font-size: 11.5px; color: var(--tcs-muted); line-height: 1.45; margin-bottom: 8px;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.tcs-secondary-row {
  display: flex; align-items: center; gap: 5px; flex-wrap: wrap; margin-bottom: 8px;
}
.tcs-secondary-chip {
  font-size: 11px; padding: 1px 7px; border-radius: 999px;
  background: color-mix(in srgb, var(--tcs-primary) 8%, var(--tcs-bg));
  border: 1px solid color-mix(in srgb, var(--tcs-primary) 24%, var(--tcs-card-border));
  color: var(--tcs-muted); cursor: pointer;
}
.tcs-secondary-chip:hover { color: var(--tcs-primary); border-color: var(--tcs-primary); }
.tcs-card-foot {
  display: flex; align-items: center; justify-content: space-between; gap: 6px;
  font-size: 11.5px; color: var(--tcs-muted); padding-top: 8px;
  border-top: 1px solid var(--tcs-card-border);
}
.tcs-cross-box {
  margin-top: 4px; padding: 12px 14px; border-radius: 13px;
  border: 1px dashed var(--tcs-border);
  background: color-mix(in srgb, var(--tcs-card) 68%, var(--tcs-bg));
}
.tcs-cross-card {
  border-radius: 11px; border: 1px dashed var(--tcs-border); background: var(--tcs-card);
  padding: 11px 13px; cursor: pointer; transition: border-color 150ms, transform 150ms;
  display: flex; flex-direction: column; justify-content: space-between; gap: 6px;
}
.tcs-cross-card:hover { border-color: var(--tcs-primary); transform: translateY(-1px); }
.tcs-branch-section {
  font-size: 11.5px; font-weight: 600; color: var(--tcs-muted);
  padding: 2px 2px 0; display: flex; align-items: center; justify-content: space-between; gap: 8px;
}

.tcs-l2-wrap { position: relative; min-width: 520px; max-width: 880px; margin: 10px auto 0; padding-bottom: 80px; }
.tcs-l2-flex { position: relative; z-index: 2; display: flex; align-items: flex-start; gap: 42px; }
.tcs-l2-parent {
  width: 230px; flex-shrink: 0; border-radius: 14px; border: 1px solid var(--tcs-border);
  background: var(--tcs-card); padding: 14px; box-shadow: var(--tcs-shadow-sm); position: relative;
}
.tcs-l2-children { flex: 1; display: flex; flex-direction: column; gap: 10px; min-width: 240px; }
.tcs-l2-node {
  border-radius: 11px; border: 1px solid var(--tcs-border); background: var(--tcs-card);
  padding: 11px 13px; transition: all 160ms ease;
}
.tcs-l2-node:hover { border-color: var(--tcs-primary); }
/* Child titles are the original-block links. Keep a stable right edge for
   collaboration so appearing on hover or focus never moves the title. */
.tcs-child-line {
  display: grid; grid-template-columns: minmax(0,1fr) auto; gap: 1px 8px;
  align-items: center; padding: 2px 8px 7px; border-bottom: 1px solid var(--tcs-hair);
}
.tcs-child-line:is(:hover, :focus-within) { background: var(--tcs-subtle); }
.tcs-child-line button {
  background: none; border: 0; border-radius: 5px; padding: 0; cursor: pointer;
  font: inherit; text-align: left; overflow-wrap: anywhere;
}
.tcs-child-line button:focus-visible, .tcs-child-more>summary:focus-visible {
  outline: 2px solid var(--tcs-primary); outline-offset: 2px;
}
.tcs-child-line .tcs-child-title { font-weight: 500; line-height: 1.5; min-height: 24px; overflow-wrap: anywhere; }
.tcs-child-line button.tcs-child-title:is(:hover,:focus-visible) { color: var(--tcs-primary); }
.tcs-child-facts { grid-column: 1; color: var(--tcs-muted); font-size: 11.5px; overflow-wrap: anywhere; }
.tcs-child-line .tcs-child-collaborate {
  grid-column: 2; grid-row: 1 / span 2; padding: 6px; font-size: 12px;
  opacity: 0; pointer-events: none; color: var(--tcs-primary);
}
.tcs-child-line:is(:hover, :focus-within) .tcs-child-collaborate { opacity: 1; pointer-events: auto; }
.tcs-child-more>summary { cursor: pointer; font-size: 12px; color: var(--tcs-muted); padding: 4px 8px; }
.tcs-child-more .tcs-child-line { margin-top: 10px; }
@media (hover: none) {
  .tcs-child-line[tabindex]:not(:focus-within)::after {
    content: "···"; color: var(--tcs-muted); text-align: center;
    grid-column: 2; grid-row: 1 / span 2; pointer-events: none;
  }
  .tcs-child-line button { min-height: 36px; }
}
.tcs-l2-svg { pointer-events: none; position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; z-index: 1; }

.tcs-presence {
  position: absolute; top: -11px; right: 10px; padding: 2px 9px; border-radius: 999px;
  font-size: 11px; font-weight: 500; background: var(--tcs-primary); color: var(--tcs-primary-fg);
  box-shadow: var(--tcs-shadow-md); display: inline-flex; align-items: center; gap: 5px; z-index: 8;
}
.tcs-radar { position: absolute; top: 44px; right: 14px; z-index: 12; }
.tcs-change-pill {
  position: absolute; bottom: 14px; left: 50%; transform: translateX(-50%); z-index: 12;
  display: flex; align-items: center; gap: 9px; padding: 6px 13px; border-radius: 999px;
  background: var(--tcs-card); border: 1px solid var(--tcs-border); box-shadow: var(--tcs-shadow-lg);
  font-size: 12px; white-space: nowrap;
}
.tcs-toast {
  position: absolute; bottom: 16px; left: 50%; transform: translateX(-50%); z-index: 14;
  display: flex; align-items: center; gap: 9px; padding: 6px 15px; border-radius: 999px;
  background: var(--tcs-card); border: 1px solid var(--tcs-border); box-shadow: var(--tcs-shadow-lg);
  font-size: 12px; white-space: nowrap;
}
.tcs-l3-overlay {
  position: absolute; inset: 0; z-index: 15; display: flex; align-items: center; justify-content: center;
  padding: 20px; background: color-mix(in srgb, var(--tcs-bg) 78%, transparent);
}
.tcs-l3-card {
  max-width: 490px; width: 100%; border-radius: 16px; border: 1px solid var(--tcs-border);
  background: var(--tcs-card); padding: 20px; box-shadow: var(--tcs-shadow-lg);
  display: flex; flex-direction: column; gap: 14px;
}
.tcs-restart-overlay {
  position: absolute; inset: 0; z-index: 18; display: flex; align-items: center; justify-content: center;
  padding: 28px; background: color-mix(in srgb, var(--tcs-bg) 96%, transparent);
}
.tcs-restart-card {
  max-width: 580px; width: 100%; min-height: 310px;
  border: 0; border-radius: 0; background: var(--tcs-bg); color: var(--tcs-fg);
  padding: 18px 8px 16px;
  display: flex; flex-direction: column; justify-content: space-between; gap: 26px;
}
.tcs-restart-bars {
  display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 8px; margin-bottom: 12px;
}
.tcs-restart-bar-seg {
  height: 2px; border: 0; padding: 6px 0; background: transparent; cursor: pointer;
  display: flex; align-items: center;
}
.tcs-restart-bar-seg::before {
  content: ""; display: block; width: 100%; height: 2px; border-radius: 2px;
  background: var(--tcs-hair); transition: background-color 180ms ease;
}
.tcs-restart-bar-seg.is-done::before { background: var(--tcs-primary); opacity: 0.72; }
.tcs-restart-bar-seg.is-active::before { background: var(--tcs-fg); }
.tcs-restart-meta {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  font-size: 12px; color: var(--tcs-muted);
}
.tcs-restart-main {
  display: flex; flex-direction: column; gap: 18px;
}
.tcs-restart-heading {
  font-size: 21px; font-weight: 600; line-height: 1.38; letter-spacing: -0.02em; color: var(--tcs-fg);
}
.tcs-restart-lines {
  display: flex; flex-direction: column; gap: 12px; font-size: 14.5px; line-height: 1.75; color: var(--tcs-fg);
}
.tcs-restart-line {
  padding: 2px 0 2px 13px; border-left: 1px dashed var(--tcs-border);
}
.tcs-restart-line.is-user {
  border-left: 2px solid var(--tcs-fg);
}
.tcs-restart-line-meta {
  display: block; font-size: 11px; color: var(--tcs-faint); letter-spacing: 0.03em; margin-bottom: 2px;
}
.tcs-kw-focus { color: var(--tcs-primary); font-weight: 500; }
.tcs-kw-risk { color: var(--tcs-warning); font-weight: 500; }
.tcs-restart-link {
  align-self: flex-start; border: none; background: transparent; padding: 0;
  color: var(--tcs-primary); font-size: 12.5px; cursor: pointer; text-decoration: underline;
  text-underline-offset: 3px;
}
.tcs-restart-link:hover { opacity: 0.8; }
.tcs-restart-foot {
  display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
  padding-top: 14px; border-top: 1px solid var(--tcs-hair);
}
.tcs-restart-actions {
  display: flex; align-items: center; gap: 7px; flex-wrap: wrap; justify-content: flex-end;
}
.tcs-restart-kbd {
  font-size: 11.5px; color: var(--tcs-faint);
}
.tcs-restart-kbd kbd {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px;
  padding: 1px 5px; border-radius: 4px; border: 1px solid var(--tcs-border);
  color: var(--tcs-muted); background: var(--tcs-subtle);
}

.tcs-tether-svg { pointer-events: none; position: absolute; inset: 0; width: 100%; height: 100%; z-index: 10; overflow: visible; }
.tcs-empty {
  max-width: 520px; margin: 44px auto; text-align: center; padding: 26px;
  border-radius: 16px; border: 1px dashed var(--tcs-border); background: var(--tcs-card);
  display: flex; flex-direction: column; align-items: center; gap: 10px;
}

@keyframes tcsZoomIn { 0% { opacity: 0; transform: scale(0.93); } 100% { opacity: 1; transform: scale(1); } }
@keyframes tcsZoomOut { 0% { opacity: 0; transform: scale(1.06); } 100% { opacity: 1; transform: scale(1); } }
@keyframes tcsSprout { 0% { opacity: 0; transform: translateX(-16px) scale(0.94); } 100% { opacity: 1; transform: translateX(0) scale(1); } }
@keyframes tcsSolidify {
  0% { transform: scale(0.98); box-shadow: 0 0 0 0 color-mix(in srgb, var(--tcs-success) 52%, transparent); }
  50% { transform: scale(1.02); box-shadow: 0 0 0 7px color-mix(in srgb, var(--tcs-success) 0%, transparent); }
  100% { transform: scale(1); box-shadow: none; }
}
@keyframes tcsDash { to { stroke-dashoffset: -18; } }
@keyframes tcsBeacon {
  0% { background-color: var(--tcs-primary-soft); }
  65% { background-color: var(--tcs-primary-soft); }
  100% { background-color: transparent; }
}
.tcs-beacon-flash { animation: tcsBeacon 1500ms ease-out; border-radius: 0 6px 6px 0; }
.tcs-anim-in { animation: tcsZoomIn 300ms cubic-bezier(0.22, 1, 0.36, 1) forwards; }
.tcs-anim-out { animation: tcsZoomOut 300ms cubic-bezier(0.22, 1, 0.36, 1) forwards; }
.tcs-anim-sprout { opacity: 0; animation: tcsSprout 380ms cubic-bezier(0.22, 1, 0.36, 1) forwards; }
.tcs-anim-solidify { animation: tcsSolidify 480ms cubic-bezier(0.22, 1, 0.36, 1) forwards; }
.tcs-dash-flow { stroke-dasharray: 5 4; animation: tcsDash .36s linear 1; }

@media (prefers-reduced-motion: reduce) {
  .tcs-root *, .tcs-root *::before, .tcs-root *::after {
    /* Even a sub-frame transition implicitly animates 'all' on otherwise
       static elements. This briefly gives cqw padding the drawer's old width
       and clamps restored scroll positions. Do not transition layout at all. */
    animation-duration: 0.01ms !important; transition-duration: 0s !important;
  }
}
`;
