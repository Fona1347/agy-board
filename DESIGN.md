---
name: Agy Board
description: Quiet, host-adaptive product workbench for multi-session AI task orchestration inside Antigravity.
colors:
  primary-light: "#B45309"
  primary-dark: "#E59846"
  primary-fg-light: "#FFFFFF"
  primary-fg-dark: "#1A1917"
  surface-0-light: "#F9F9F7"
  surface-1-light: "#F1F0EC"
  surface-2-light: "#FFFFFF"
  surface-0-dark: "#262624"
  surface-1-dark: "#1E1E1C"
  surface-2-dark: "#2F2E2B"
  ink-strong-light: "#2D2D2B"
  ink-muted-light: "#66645E"
  ink-subtle-light: "#6E6A63"
  ink-strong-dark: "#C9C5BC"
  ink-muted-dark: "#9A968C"
  ink-subtle-dark: "#8F8B81"
  hairline-light: "rgba(45, 45, 43, 0.09)"
  hairline-dark: "rgba(201, 197, 188, 0.10)"
  semantic-ok-light: "#157F3C"
  semantic-ok-dark: "#34D399"
  semantic-active-light: "#1D4ED8"
  semantic-active-dark: "#60A5FA"
  semantic-warn-light: "#B45309"
  semantic-warn-dark: "#FBBF24"
  semantic-human-light: "#7E22CE"
  semantic-human-dark: "#C084FC"
  semantic-danger-light: "#DC2626"
  semantic-danger-dark: "#F87171"
typography:
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI Variable Text', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: "-0.012em"
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI Variable Text', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', system-ui, sans-serif"
    fontSize: "13.5px"
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0em"
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI Variable Text', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', system-ui, sans-serif"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: "0em"
  micro:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI Variable Text', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 500
    lineHeight: 1.35
    letterSpacing: "0.01em"
rounded:
  sm: "6px"
  md: "10px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
---

# Design System: Agy Board

## Overview

**Creative North Star: "The Quiet Workbench"**

Agy Board operates strictly in **Operate Mode**: the user is triaging tasks, approving AI drafts, dispatching agent sessions, coordinating human-in-the-loop relay batons, and reviewing handoff deliverables inside a narrow 360px Antigravity Aux Pane, an 860px split panel, or a full-width Sidebar / Standalone window. Inspired by the restrained precision of **Linear**, the calm paper-like clarity of **Things 3**, and the keyboard-native speed of **Raycast**, the interface recedes behind the work. Depth comes from a disciplined 3-layer tonal surface ramp (`--s0` / `--s1` / `--s2`) and whitespace—never from nested 1px wireframes, decorative emojis, or competing accent buttons.

Because Agy Board lives inside Antigravity as a native sidecar panel, it is a **host-adaptive chameleon**. Its fallback palette anchors to Antigravity's canonical warm-paper Light (`#F9F9F7` / `#2D2D2B` / `#B45309`) and warm-charcoal Dark (`#262624` / `#C9C5BC` / `#E59846`) themes, while supporting all 7 Light and 12 Dark built-in Antigravity presets, custom `Background / Foreground / Accent` seed tuning, paired polarity flipping, and `Contrast: Default | Strong`.

## Colors & 3-Layer Tonal Surfaces

- **Shell Rail (`--shell-rail`)**: Full-bleed outer backdrop (`#F9F9F7` / `#262624` mixed slightly toward `--s1`) with zero outer white/black frame gaps.
- **Surface 0 — Base Canvas (`--s0`)**: Warm Paper (`#F9F9F7` Light) / Warm Charcoal (`#262624` Dark), bound to `--background`.
- **Surface 1 — Subtle Inset / Chrome (`--s1`)**: Derived via `color-mix()` (`92.5%` bg + `7.5%` fg in Light; `82%` bg + `18%` black in Dark). Used for Kanban recessed lane bays (never bordered even in Strong contrast), segmented tracks, toolbar controls, and inline composers.
- **Surface 2 — Elevated Card / Overlay (`--s2`)**: Crisp White (`#FFFFFF` Light) / Lifted Stone (`#2F2E2B` Dark), bound to `--card`. Used for elevated cards, popovers, and the floating bottom Action Island.
- **Ink Hierarchy**:
  - **Primary Ink (`--fg`)**: `#2D2D2B` (Light) / `#C9C5BC` (Dark). Preserved faithfully in Default Dark (9.14:1 on `#262624`, 7.87:1 on `#2F2E2B`).
  - **Secondary Ink (`--fg-muted`)**: `#66645E` (Light) / `#9A968C` (Dark), guarded for ≥ 4.65:1 (`Default`) or ≥ 5.4:1 (`Strong`) contrast.
  - **Tertiary Ink (`--fg-subtle`)**: `#6E6A63` (Light) / `#8F8B81` (Dark), contrast-guarded across all surfaces.
- **WCAG AA Guard**: Every foreground, muted ink, primary CTA foreground, and semantic pill ink across all 20 modes (`Follow Host` + 7 Light + 12 Dark) is verified at ≥ 4.5:1 (`Default`) and ≥ 5.4:1 (`Strong`).

## Typography & Shapes

- **4-Step Fixed Scale (`--t-micro`..`--t-title`)**: Strictly `11px`, `12px`, `13.5px`, and `15px`.
- **CJK-Safe Monospace Fallback (`--font-code`)**: `var(--font-mono, ui-monospace, "SF Mono", "Cascadia Code", Menlo, Consolas, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", monospace)` prevents CJK characters inside code/path badges from falling back to bitmap SimSun on Windows.
- **3-Step Concentric Radii**: `6px` (`--r-sm`), `10px` (`--r-md`), `999px` (`--r-pill`).
- **Tabular Figures**: Ratios (`2/3`), timers (`18:42`), timestamps, and revisions (`rev #2`) enforce `font-variant-numeric: tabular-nums`.

## Interaction & Layout Rules

1. **One Solid Primary CTA per Screen (`resolveTaskCta`)**: Driven uniquely by `taskKind` (`agent | human | relay`) and lifecycle phase (`draft`, `ready`, `active`, `needs_you/review`, `needs_you/human_turn`, `closed`). Code-change reviews apply Earned Primary flipping (`Open Session to Verify` solid before session/reviewer inspection, `Approve` solid after).
2. **Zero Emoji UI Icons**: 100% monochrome 1.5px–1.8px stroke icons (`lucide-react` or crisp inline SVGs).
3. **No `✕` Close Button on Detail Topbar**: Always `← 返回焦点 / 返回看板 / 返回列表` (plus `Esc`).
4. **Zero Horizontal Scrollbars on Desktop Kanban**: Mainline filtering uses viewport-escaped `PopoverMenu`; zero `overflow-x-auto` chip strips.
5. **Slide-Over Detail Drawer (`< 1160px` in Kanban)**: Opens as a `448px` overlay drawer with scrim so underlying Kanban columns never squish.
6. **Subgoal Anti-Misfire Split**: Only clicking the leftmost `role="checkbox"` toggles completion; clicking the subgoal text row or baton badge opens the inline `StepInspector` and scrolls clear of the floating Action Island.
7. **Frameless Auto-Save Prose**: Title (`≤ 25` chars), Task Brief, and Human Alignment Notes (`userNotes`) render as clean readable prose at rest, enter edit on click, auto-save on blur, and revert on `Esc`.
8. **Zero Native `<select>` or `<input type="date">`**: All dropdowns and schedule/snooze selectors use viewport-escaped `PopoverMenu`.
