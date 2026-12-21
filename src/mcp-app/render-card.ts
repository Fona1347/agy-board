import { getMcpAppCardJs } from './card-bundle.ts'

const CARD_CSS = `
  :root {
    color-scheme: dark;
    --bg: var(--color-background-primary, #262624);
    --fg: var(--color-text-primary, #C9C5BC);
    --fg-strong: var(--color-text-primary, #F0EDE6);
    --fg-muted: var(--color-text-secondary, #9D988E);
    --fg-subtle: color-mix(in srgb, var(--fg) 56%, var(--bg));
    --s0: var(--color-background-primary, #262624);
    --s1: var(--color-background-tertiary, color-mix(in srgb, var(--fg) 6%, var(--s0)));
    --s1-hover: color-mix(in srgb, var(--fg) 10%, var(--s0));
    --s2: var(--color-background-secondary, color-mix(in srgb, var(--fg) 3.5%, var(--s0)));
    --accent: var(--color-ring-primary, var(--color-text-info, #E59846));
    --accent-fg: #1F1912;
    --accent-ink: color-mix(in srgb, var(--accent) 82%, #ffffff);
    --accent-soft: color-mix(in srgb, var(--accent) 14%, transparent);
    --ok: var(--color-text-success, #4ADE80);
    --ok-bg: var(--color-background-success, color-mix(in srgb, #4ADE80 14%, transparent));
    --active: var(--color-text-info, #7CB3F4);
    --active-bg: var(--color-background-info, color-mix(in srgb, #60A5FA 14%, transparent));
    --warn: var(--color-text-warning, #FBBF24);
    --warn-bg: var(--color-background-warning, color-mix(in srgb, #FBBF24 14%, transparent));
    --danger: var(--color-text-danger, #F87171);
    --danger-bg: var(--color-background-danger, color-mix(in srgb, #F87171 14%, transparent));
    --hairline: var(--color-border-primary, color-mix(in srgb, var(--fg) 10%, transparent));
    --hairline-strong: var(--color-border-secondary, color-mix(in srgb, var(--fg) 18%, transparent));
    --font: var(--font-sans, "Inter", -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei UI", "Segoe UI", sans-serif);
    --font-code: "JetBrains Mono", "Cascadia Code", Consolas, "PingFang SC", "Microsoft YaHei", monospace;
    --t-micro: 11px;
    --t-label: 12px;
    --t-body: 13.5px;
    --t-title: 15px;
    --r-sm: 6px;
    --r-md: 10px;
    --r-pill: 999px;
  }
  :root[data-theme="light"] {
    color-scheme: light;
    --bg: var(--color-background-primary, #F9F9F7);
    --fg: var(--color-text-primary, #2D2D2B);
    --fg-strong: var(--color-text-primary, #171715);
    --fg-muted: var(--color-text-secondary, #6B6A64);
    --fg-subtle: color-mix(in srgb, var(--fg) 54%, var(--bg));
    --s0: var(--color-background-primary, #F9F9F7);
    --s1: var(--color-background-tertiary, color-mix(in srgb, var(--fg) 5%, var(--s0)));
    --s1-hover: color-mix(in srgb, var(--fg) 9%, var(--s0));
    --s2: var(--color-background-secondary, #FFFFFF);
    --accent: var(--color-ring-primary, var(--color-text-info, #B45309));
    --accent-fg: #FFFFFF;
    --accent-ink: color-mix(in srgb, var(--accent) 88%, #000000);
    --accent-soft: color-mix(in srgb, var(--accent) 11%, transparent);
    --ok: var(--color-text-success, #15803D);
    --ok-bg: var(--color-background-success, color-mix(in srgb, #16A34A 10%, transparent));
    --active: var(--color-text-info, #1D4ED8);
    --active-bg: var(--color-background-info, color-mix(in srgb, #2563EB 10%, transparent));
    --warn: var(--color-text-warning, #B45309);
    --warn-bg: var(--color-background-warning, color-mix(in srgb, #D97706 10%, transparent));
    --danger: var(--color-text-danger, #B91C1C);
    --danger-bg: var(--color-background-danger, color-mix(in srgb, #DC2626 10%, transparent));
    --hairline: var(--color-border-primary, color-mix(in srgb, var(--fg) 10%, transparent));
    --hairline-strong: var(--color-border-secondary, color-mix(in srgb, var(--fg) 18%, transparent));
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    overflow-x: hidden;
    background: transparent;
    color: var(--fg);
    font-family: var(--font);
    font-size: var(--t-body);
    line-height: 1.5;
  }
  body { padding: 2px; }
  :focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .agy-card, .agy-card > * { min-width: 0; overflow-wrap: anywhere; }
  button, input, textarea { font: inherit; color: inherit; }
  .tabular-nums { font-variant-numeric: tabular-nums; }
  .pre-wrap { white-space: pre-wrap; word-break: break-word; }

  .agy-card {
    background: var(--s2);
    border: 1px solid var(--hairline);
    border-radius: var(--r-md);
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 7px;
    max-width: 100%;
  }

  .row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
  .between { justify-content: space-between; }
  .nav-strip { margin-bottom: -2px; }
  .header-row { gap: 8px; align-items: flex-start; flex-wrap: wrap; }
  .title-group { display: flex; align-items: flex-start; gap: 8px; flex: 1 1 180px; min-width: 0; }
  .card-title {
    margin: 0;
    font-size: var(--t-title);
    font-weight: 600;
    line-height: 1.35;
    color: var(--fg-strong);
    word-break: break-word;
  }
  .pills-group { flex-shrink: 0; gap: 5px; }

  .pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 8px;
    border-radius: var(--r-pill);
    font-size: var(--t-micro);
    font-weight: 600;
    background: var(--s1);
    color: var(--fg);
    white-space: nowrap;
  }
  .pill-xs { font-size: var(--t-micro); padding: 1px 6px; }
  .pill-warn { background: var(--warn-bg); color: var(--warn); }
  .pill-active { background: var(--active-bg); color: var(--active); }
  .pill-ok { background: var(--ok-bg); color: var(--ok); }
  .pill-danger { background: var(--danger-bg); color: var(--danger); }

  /* Custom PopoverMenu replacing native <select> */
  .prio-menu-wrap { position: relative; display: inline-flex; flex-shrink: 0; }
  .prio-pill-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 22px;
    padding: 0 8px;
    border-radius: var(--r-pill);
    border: 1px solid var(--hairline);
    background: var(--s1);
    color: var(--fg);
    font-size: var(--t-micro);
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }
  .prio-pill-btn:hover:not(:disabled) { background: var(--s1-hover); }
  .prio-pill-btn.prio-urgent { background: var(--danger-bg); color: var(--danger); border-color: transparent; }
  .prio-pill-btn.prio-high { background: var(--accent-soft); color: var(--accent-ink); border-color: transparent; }
  .prio-menu-pop {
    position: absolute;
    top: calc(100% + 4px);
    right: 0;
    z-index: 40;
    min-width: 112px;
    padding: 4px;
    border-radius: var(--r-md);
    background: var(--s2);
    border: 1px solid var(--hairline-strong);
    box-shadow: 0 8px 24px color-mix(in srgb, #000000 32%, transparent);
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .agy-card:has(.prio-menu-pop) { min-height: 204px; }
  .prio-menu-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    padding: 5px 8px;
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--fg);
    font-size: var(--t-label);
    text-align: left;
    cursor: pointer;
    white-space: nowrap;
  }
  .prio-menu-item:hover { background: var(--s1-hover); }
  .prio-menu-item.is-selected { background: var(--accent-soft); color: var(--accent-ink); font-weight: 600; }

  .meta-row { gap: 8px; margin-top: -3px; }
  .ws-chip, .meta-chip, .tag-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--t-label);
    color: var(--fg-muted);
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .ws-chip { font-weight: 500; }
  .meta-mono { font-family: var(--font-code); }
  .tag-chip { font-size: var(--t-micro); }
  .meta-row > * + * { border-inline-start: 1px solid var(--hairline-strong); padding-inline-start: 8px; }

  /* Quiet Workbench Gate Notice (--s1 recessed pill-surface, zero harsh yellow stripe) */
  .gate-banner {
    padding: 6px 9px;
    border-radius: var(--r-sm);
    background: var(--s1);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .gate-warn { background: color-mix(in srgb, var(--accent) 8%, var(--s1)); }
  .gate-danger { background: color-mix(in srgb, var(--danger) 10%, var(--s1)); }
  .gate-text { flex: 1 1 150px; min-width: 0; }
  .gate-title { font-size: var(--t-label); font-weight: 600; color: var(--fg-strong); }
  .gate-body { font-size: var(--t-micro); color: var(--fg-muted); margin-top: 1px; }

  /* Human Notes surface (--s1, frameless click-to-edit) */
  .human-notes-box {
    padding: 9px 11px;
    border-radius: var(--r-md);
    background: var(--s1);
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .human-notes-title {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--t-label);
    font-weight: 600;
    color: var(--accent-ink);
  }
  .notes-body { font-size: var(--t-body); color: var(--fg-strong); line-height: 1.5; }
  .notes-placeholder { font-size: var(--t-label); color: var(--fg-subtle); }

  .brief-text { font-size: var(--t-body); color: var(--fg); line-height: 1.55; }
  .brief-preview { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
  .origin-note {
    padding: 6px 9px;
    border-radius: var(--r-sm);
    background: var(--s1);
    border-left: 2px solid color-mix(in srgb, var(--accent) 45%, var(--hairline));
    font-size: var(--t-label);
    line-height: 1.5;
    color: var(--fg);
    word-break: break-word;
  }
  .inline-callout {
    padding: 6px 10px;
    border-radius: var(--r-sm);
    background: var(--s1);
    font-size: var(--t-label);
    color: var(--fg);
  }
  .callout-label { font-weight: 600; color: var(--fg-muted); }

  .section {
    padding-top: 9px;
    border-top: 1px solid var(--hairline);
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .sec-title { font-size: var(--t-label); font-weight: 600; color: var(--fg-muted); }
  .muted-xs { font-size: var(--t-micro); color: var(--fg-muted); }

  .steps > summary { cursor: pointer; list-style: none; width: fit-content; max-width: 100%; min-height: 26px;
    border-radius: var(--r-sm); padding: 0 6px 0 2px; font-size: var(--t-label); color: var(--fg-muted); }
  .steps > summary:hover { background: var(--s1); }
  .steps > summary::-webkit-details-marker { display: none; }
  .steps:not([open]) > summary svg { transform: rotate(-90deg); }
  .steps-body { display: flex; flex-direction: column; gap: 6px; padding: 4px 0; }
  .bar-wrap { width: 64px; height: 4px; border-radius: var(--r-pill); background: var(--hairline); overflow: hidden; }
  .bar-fill { display: block; height: 100%; background: var(--accent); }

  .sg-list { display: flex; flex-direction: column; gap: 3px; }
  .runner-options { flex-wrap: wrap; gap: 4px; }
  .runner-options .btn[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent-ink); opacity: 1; }
  .gate-commands label.row { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: start; cursor: pointer; }
  .gate-commands .sg-check { margin-top: 2px; }
  .gate-commands pre, .sg-inspector pre { margin: 0; direction: ltr; unicode-bidi: isolate; }
  .gate-commands, .sg-inspector, .pre-wrap { overflow-wrap: anywhere; min-width: 0; }
  .gate-tag { margin-inline-start: 6px; color: var(--accent); font-size: var(--t-micro); }
  .sg-item { display: flex; flex-direction: column; gap: 4px; }
  .sg-row {
    display: flex;
    align-items: center;
    gap: 7px;
    min-height: 30px;
    padding: 2px 5px;
    border-radius: var(--r-sm);
  }
  .sg-row:hover { background: var(--s1); }
  .sg-row.is-done .sg-title-btn { text-decoration: line-through; color: var(--fg-muted); }
  .sg-check { cursor: pointer; accent-color: var(--accent); flex-shrink: 0; margin: 0; }
  .sg-title-btn {
    flex: 1 1 0%;
    min-width: 0;
    border: none;
    background: transparent;
    padding: 3px 2px;
    text-align: left;
    font-size: var(--t-body);
    color: var(--fg);
    cursor: pointer;
    word-break: break-word;
  }
  .sg-inspector {
    margin: 0 0 4px 22px;
    padding: 7px 10px;
    border-radius: var(--r-sm);
    background: var(--s1);
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: var(--t-micro);
    color: var(--fg-muted);
  }
  .sg-req-badge {
    font-size: var(--t-micro);
    padding: 1px 7px;
    border-radius: var(--r-pill);
    border: none;
    background: var(--s1);
    color: var(--fg-muted);
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
  }
  .sg-req-badge.is-required { color: var(--fg-muted); font-weight: 500; }
  .next-owner { margin-inline-start: 4px; color: var(--fg); font-weight: 500; }
  .sg-owner { display: inline-flex; align-items: center; justify-content: flex-start; gap: 4px;
    min-width: calc(4em + 17px); flex-shrink: 0; font-size: var(--t-label); white-space: nowrap; color: var(--fg); }
  .sg-owner[data-owner=agent] { color: var(--active); }
  .sg-time { margin-inline-start: 6px; font-size: var(--t-label); color: var(--fg-muted); }
  .sg-add-row { padding-inline: 5px; }
  .sg-add-row .sg-owner { color: var(--fg-muted); }
  .sg-add-row .sg-add-btn { padding-inline: 6px; }
  .sg-req-badge { min-width: 38px; }
  @media (max-width: 360px) {
    .sg-owner { font-size: var(--t-micro); }
    .sg-row, .sg-add-row { gap: 4px; padding-inline: 0; }
  }

  .sg-add-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .sg-add-row .field-input { flex: 1 1 0%; min-width: 0; }
  .sg-add-btn { flex-shrink: 0; white-space: nowrap; }

  .edit-form {
    padding: 10px;
    border-radius: var(--r-md);
    background: var(--s1);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .field-label { display: flex; flex-direction: column; gap: 3px; }
  .field-caption { font-size: var(--t-micro); font-weight: 600; color: var(--fg-muted); }
  .field-input, .field-textarea {
    width: 100%;
    padding: 6px 9px;
    border-radius: var(--r-sm);
    border: 1px solid var(--hairline-strong);
    background: var(--s2);
    color: var(--fg-strong);
    font-size: var(--t-body);
  }
  .field-input-sm { padding: 5px 8px; font-size: var(--t-label); }
  .field-mono { font-family: var(--font-code); font-size: var(--t-label); }
  .edit-actions { justify-content: flex-end; }

  .details-panel { display: flex; flex-direction: column; gap: 8px; }
  .detail-block { display: flex; flex-direction: column; gap: 3px; }
  .contract-pre {
    padding: 8px 10px;
    border-radius: var(--r-sm);
    background: var(--s1);
    font-family: var(--font-code);
    font-size: var(--t-label);
    max-height: 220px;
    overflow-y: auto;
  }
  .ref-list { margin: 2px 0 0; padding-left: 16px; }
  .ref-item { font-size: var(--t-micro); color: var(--fg); margin: 2px 0; word-break: break-all; }

  .action-footer {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    padding-top: 7px;
    border-top: 1px solid var(--hairline);
    gap: 6px;
    flex-wrap: wrap;
  }
  .action-btns { gap: 2px; flex-wrap: wrap; }
  .action-btns:first-child { margin-inline-start: -6px; }
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    border-radius: var(--r-sm);
    border: 1px solid var(--hairline);
    background: var(--s1);
    color: var(--fg-strong);
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
    transition: background 0.12s ease, opacity 0.12s ease;
  }
  .btn:hover:not(:disabled) { background: var(--s1-hover); }
  .btn:disabled { opacity: 0.45; cursor: not-allowed; }
  .btn-sm { height: 28px; padding: 0 10px; font-size: var(--t-label); }
  .btn-xs { height: 24px; padding: 0 8px; font-size: var(--t-micro); }
  .btn-ghost { background: transparent; border-color: transparent; color: var(--fg-muted); }
  .btn-ghost:hover:not(:disabled) { color: var(--fg-strong); background: var(--s1); }
  .btn-primary { background: var(--accent); border-color: var(--accent); color: var(--accent-fg); font-weight: 600; }
  .btn-primary:hover:not(:disabled) { opacity: 0.92; background: var(--accent); }
  .btn-accent-outline { border-color: color-mix(in srgb, var(--accent) 45%, transparent); color: var(--accent-ink); background: transparent; }

  .feedback-bar {
    padding: 7px 10px;
    border-radius: var(--r-sm);
    font-size: var(--t-label);
  }
  .feedback-ok { background: var(--ok-bg); color: var(--ok); }
  .feedback-info { background: var(--active-bg); color: var(--active); }
  .feedback-error { background: var(--danger-bg); color: var(--danger); }

  .count { font-size: var(--t-label); margin-inline-start: 8px; color: var(--fg-muted); font-weight: 500; }
  .list-wrap { padding-block-start: 0; gap: 0; }
  .list-row { padding: 7px 0; border-bottom: 1px solid var(--hairline); }
  .list-row:last-child { border-bottom: 0; padding-bottom: 0; }
  .list-text { flex: 1 1 150px; min-width: 0; }
  .list-toggle { align-self: flex-start; }
  .list-toggle[aria-expanded=true] svg { transform: rotate(180deg); }
  .list-title-btn {
    border: 0;
    background: transparent;
    padding: 0;
    text-align: left;
    font-weight: 600;
    font-size: var(--t-body);
    color: var(--fg-strong);
    cursor: pointer;
    word-break: break-word;
  }
  .list-title-btn:hover:not(:disabled) { text-decoration: underline; }
  .list-title-btn:disabled { cursor: default; }
  .list-sub { margin-top: 1px; }
  @media (max-width: 480px) {
    .agy-card { padding: 10px; }
    .header-row { row-gap: 5px; }
    .btn-sm { padding-inline: 5px; }
    .action-btns:first-child .btn { padding-inline: 4px; }
    .action-btns:last-child { margin-inline-start: auto; }
    .list-text { flex-basis: 116px; }
    .pills-group { max-width: 100%; }
    .prio-menu-pop { min-width: 86px; }
  }
`

export function renderMcpAppCardHtml(): string {
  const safeJs = getMcpAppCardJs()
    .replace(/<\/script/gi, '<\\/script')
    .replace(/<!--/g, '<\\!--')

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Agy Board Task Card</title>
<style>${CARD_CSS}</style>
</head>
<body>
  <div id="app"><div class="agy-card"><div class="muted-xs">Loading Agy Board card...</div></div></div>
  <script>${safeJs}</script>
</body>
</html>`
}
