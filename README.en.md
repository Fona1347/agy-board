<p align="center">
  <a href="./LICENSE"><img src="./.github/mitnc.svg" alt="MIT + NO CLAUDE License (MITNC-1.0)" width="328"></a>
</p>

<div align="center">

<img src="assets/logo.svg" alt="Agy Board Logo" width="72" height="72" />

# Agy Board

**Workspace-linked AI Task Board, Draft Approval Gate & Cross-Session Handoff Console for Antigravity**

[![Release](https://img.shields.io/badge/GitHub-Releases-B45309?style=flat-square)](https://github.com/Fona1347/agy-board/releases/latest)
[![Node](https://img.shields.io/badge/node-22.13%2B-339933?style=flat-square)](#quick-install)
[![Antigravity](https://img.shields.io/badge/Antigravity-2.34%2B%20(2.35%2B%20native)-2563EB?style=flat-square)](#quick-install)

**English** | [简体中文](README.md)

[Workflow](#why-agy-board) · [Quick Install](#quick-install) · [Views & Features](#three-views--core-capabilities) · [MCP & Guardrails](#mcp-tools-hooks--guardrails) · [CLI & Dev](#cli-preview--development) · [Acknowledgments](#acknowledgments--inspiration)

</div>

<p align="center">
  <a href="https://github.com/Fona1347/agy-board/releases/download/v0.1.0/antigravity-board-promo-60s.mp4">
    <img src="https://github.com/Fona1347/agy-board/releases/download/v0.1.0/antigravity-board-preview.gif" alt="Antigravity Board Demo Preview" />
  </a>
</p>

<p align="center">
  <sub>Click the preview above (or download <a href="https://github.com/Fona1347/agy-board/releases/download/v0.1.0/antigravity-board-promo-60s.mp4"><code>antigravity-board-promo-60s.mp4</code></a>) for the 60s HD narrated walkthrough. Demo recorded in Chinese UI; Agy Board supports instant English / Chinese and Light / Dark theme switching.</sub>
</p>

---

## Why Agy Board?

**Keep the decision, the next handoff and the evidence for acceptance on one card.** This is useful when engineering or research work spans conversations and days.

For a daily upstream version check, use [Antigravity automations](https://antigravity.google/docs/commands/automation/). Bring an update to the board when you need to decide whether to adopt it, set checks, delegate a trial and have a separate reviewer verify the results. Schedule a recurring job in one place to avoid duplicate launches.

Here is a typical four-step workflow.

1. **AI Stages a Draft** — During any chat, your agent calls `board_create` to park follow-up work in `todo/draft` with provenance (`originConversationId`, `discoveredFromTaskId`, `originSummary`), subgoals, and file refs. Drafts cannot auto-run.
2. **You Review & Approve** — Inspect or edit the goal, subgoals, and permissions in the dual-tab detail drawer, then click **Approve → Ready** (elevated permissions always require human confirmation in the UI).
3. **Dispatch in a Clean Session** — Launch a fresh conversation with a distilled **Context Capsule** (pinned `★` conversation summaries, freeze handover, and key refs), optionally isolated in its own Git worktree.
4. **Auto-Return for Review** — Lifecycle hooks detect completion or `ask_question` pauses and bounce the card into **Needs Attention**, where you **Accept**, **Accept Round** (for recurring tasks), or send inline **Rework**.

---

## Quick Install

Requires **Node.js 22.13+** (uses built-in `node:sqlite`). The release zip is self-contained and needs **zero `node_modules`** on disk.

1. Download `agy-board-v*.zip` from [GitHub Releases](https://github.com/Fona1347/agy-board/releases/latest). Source archives require a separate build.
2. Save your work and exit Antigravity. On a fresh install, skip to the next step. **Before upgrading**, back up both the old plugin folder and the complete board data folder, usually `~/.gemini/antigravity/agy-board/`. If you changed the data location, use the actual directory. Keep the files next to `board.db` as well.
3. If upgrading, move the old plugin out of the plugins directory first. Extract the `agy-board` folder into `~/.gemini/config/plugins/`. On Windows, check that `%USERPROFILE%\.gemini\config\plugins\agy-board\plugin.json` exists with a single `agy-board` directory in the path.
4. Restart Antigravity and enable **Agy Board** in **Customizations → Plugins**. Open it from the left Plugins sidebar or the `+` in the right auxiliary pane. Both views share the same board. Check your tasks, archive and recent runs.

The board upgrades its data on first open. In To Do, older AI-created tasks marked Ready without a valid human approval record return to Draft for review. To roll back, exit the app, save a separate copy of the upgraded data, then restore the old plugin and its matching data backup together.

<details>
<summary>What can I say to my Antigravity agent right after installing?</summary>

Agy Board bundles workspace rules (`rules/AGENTS.md`) and a built-in skill (`skills/agy-board/SKILL.md`), so your agent knows how to cooperate immediately. Try prompts like:

- `"Show my active and needs-attention tasks across workspaces on Agy Board"`
- `"Stage the remaining cleanup items we just found as drafts on Agy Board with subgoals and file refs"`
- `"Break down this feature into required subgoals on Agy Board and save a freeze snapshot before we switch tasks"`

</details>

---

## Four ways to get started

These examples use `v0.3.0` in this checkout. The public release may be older. For a five-second preview, open **Filters & Settings → Demo Sandbox**. You can reset the sample tasks at any time. Dispatches are simulated.

### 1. Turn an idea into a plan you can check

> Compare the totals in two monthly reports, flag mismatched rows and have a separate session review the result.

Choose **+ → 💡 Capture idea**, select a workspace and give it a short title such as “Check report totals”. Put any extra requirements in the description. Save it and choose **Plan read-only** in the task details. The planner inspects the project and returns a draft. Expand each step to check prerequisites, required files and commands.

The planner can submit just the work steps. The board reuses your idea and fills in the next action and final review when needed. If the planner repeats the same invalid steps or fails three times, the board stops accepting submissions from that session. Your idea stays intact. Check the message, clarify the requirements and choose **Plan read-only** to try again.

Planning is always read-only. Put any limits that still apply after approval in **My Notes**, such as “Keep the original spreadsheets read-only.” The agent receives each step’s **Requirements**. Leave **Additional instructions** blank unless you have something to add. If both fields are empty, the agent uses the step title.

- In **board details**, press `A` to review the workspace and verification commands. Press `D` to open the dispatch dialog. Check the session workspace and permission level before granting access.
- On an **inline chat card**, check the box if the draft lists commands, elevated access or a separate session workspace. Both **Approve** and **Approve & Run** confirm the permissions shown. If the settings change, refresh the card and check again.
- In **List**, select several cards and choose **Set Ready**. Review skipped cards individually. These include plans edited since selection and cards that specify commands, elevated access or a session workspace.

If an agent uses MCP to change approved instructions, add or revise steps, or change execution settings, the task returns to draft. The board retires the old assignment and queued handoffs. Review the new draft before starting again. Use comments or file references to report progress.

### 2. Pause for an appointment and hand back to AI

> Check the equipment booking today. Wait for me to upload tomorrow’s measurements, then list any missing entries.

Create a **Human-AI Relay**. Paste these lines into the subgoals field.

```text
[AI] Check the booking
[human] Attend the appointment and upload the measurements
[AI] List missing entries
```

On the board and in chat, **AI agent** marks work the agent performs. **Human** means you carry out the step yourself. **Human check** pauses the task for your confirmation.

Click the text of step two to set a reminder. On step three, choose **Auto dispatch next**. The task pauses on your turn. Upload the file before ticking step two. You can edit **My Notes** during a run to record a change of date or a new constraint. The AI has read-only access to your notes.

If two windows edit the same field, the board and the inline card keep your draft and show the version saved in the other window. Choose **Use latest** or keep your edit, compare the two versions and click **Save** when ready.

### 3. Run two branches, then compare the results

> Run the baseline and the new algorithm independently. Compare both outputs and summarize the results, checks and any risk in one sentence (aim for 40 characters in Chinese).

Choose **Isolated branches** at the bottom of task details. Leave the two runs independent. Select both as **Prerequisites** for the comparison and choose **Checks + independent review** on the last step. Each branch uses a separate Git worktree or a `runs/bc-*` folder outside Git. Enter required files relative to each execution directory. After checking the changes and closing the accepted task, choose **Merge accepted branches**. Confirming also commits outstanding branch changes locally.

For sequential work, choose **⚡ Run continuously**. The same session moves through the steps until it needs human input or stops making progress. Address any issues the reviewer sends back. If the reviewer ran on a different model, check the verdict yourself when prompted.

### 4. Schedule a check without writing cron

> Every weekday at 9 am, check the last build. List new failures and wait for my review.

Link the AI task to a workspace. For a new schedule, open **Agent Control → Add schedule…** in task details and select **Auto-dispatch AI**, **Weekdays** and the time. For a simple alert, select **Remind only**. After a missed run, choose **Catch Up Now** or **Skip** when prompted. On the board or an inline card, choose **Accept Round** for AI and relay tasks or **Complete round** for personal reminders to keep the next run scheduled. While the board is running, you can enable **Filters & Settings → Desktop notifications**, set the deadline warning and quiet hours, then choose **Save notification settings**.

**Board shortcuts** only work when the board has focus. Use `Tab` to focus a card or click one to open its details. Shortcuts pause during text entry, IME composition, dragging and modal interactions. Press `?` for help. Permanent deletion requires confirmation and has no shortcut.

| Key | Action |
| --- | --- |
| `↑` / `↓` / `Enter` | Move between cards and open details |
| `X` | Select or deselect the focused card. During multi-select, `E` and `L` apply only to the selection |
| `Ctrl+A` / `⌘A` | In selection mode, select all eligible tasks matching the filters, including collapsed groups. Count each task once. |
| `E` | Archive a card or restore it in the archive box |
| `L` | Move a card to or out of Later when the card menu allows it |
| `B` | Open or close the archive box |
| `A` | In details, review a draft and move it to Ready |
| `D` | In details, open dispatch confirmation when ready. Approve drafts first. During a run, question or review, open the relevant chat |
| `Z` | Undo the latest reversible action, including archiving. With no undo history, use this in details to return an idle AI-created Ready task to draft |
| `F` | In details, add to or remove from Today |
| `S` | In details, snooze for two hours or clear a snooze |

---

## Check figures and manuscripts with research templates

Under **New task → Research templates**, choose a simulation comparison, a report from existing data or a literature review with an offline handoff. Enter the claim, baseline, relative input path and units, such as `data/counts.csv` and “items”. Choose **Create relay draft**, then review and approve it. For a group, supply the same relative input path in each workspace. The main task gathers references from the branches.

- **Handoffs** use a one-page brief and separate output folders under `runs/<runId>/`. **Run selected steps** includes the last selected step and stops for inspection. **Save as research template** extracts reusable steps and checks while preserving the original notes.
- **Review** starts with a PNG check. The default minimum is 1200 × 800. Each file must fit within 8 MiB, 64 megapixels and 256 MiB of decoded scanlines. The read-only reviewer must fetch the image and check overlap, type size, units, the legend and consistency with the text. A reviewer that cannot inspect images should reject the submission. Manuscript revisions must address open issues by ID. Two rounds without resolving issues trigger a suggestion to change approach. Three failed attempts return control to you by default.
- **Changed inputs** turn affected steps amber. While running, the board periodically checks SHA-256 and modification times, including completed tasks that are still unarchived. Choose **Check inputs**, review the files and confirm the rerun. Unaffected steps and human checkpoints separate the ranges. Outputs stay intact until you confirm. For optional alerts, enable **Input data changed** in **Desktop notifications**.

---

## Three Views & Core Capabilities

### Three Views, Three Jobs

| View | Question It Answers | What It Shows | Signature Actions |
| :--- | :--- | :--- | :--- |
| **Focus** | What should I do today? | Today's Focus, Waiting for you, Reminders & deadlines, Execution, Completed today and Task storage. | Add to Today, reorder within a group, snooze and archive. |
| **Kanban** | What is running or blocked? | Work to start, active work, tasks waiting for you and completions from the last seven days. The workspace filter applies by default. | Reorder a column, move cards, confirm a dispatch or open a chat. |
| **List** | How much work remains across projects? | Separate counts for open, later and completed cards. The archive holds historical records. | Group by workspace, track, status, schedule or tag. Shift-click to select a range. |

Open a card for full details. At 720 pixels of available width or more, all three views show tasks and details side by side with independent scrolling. The split button expands or restores the details pane. In narrower windows, use **Back** to return to the card. Resizing preserves edits in progress.

### Organize a card

- **Today's Focus** shows your own picks, including previously starred tasks. Adding and removing tasks here preserves their priority, approval and schedule. Drag to reorder within the group.
- **Reminders & deadlines** shows other urgent or overdue tasks, deadlines within 48 hours, and reminders or scheduled runs due by the end of today. Adding a task to Today removes it from this group. It returns if you remove it from Today and it still qualifies.
- **Unscheduled** holds undated items you are still considering. AI drafts still need review.
- **Set due date** opens on today for a new deadline. The selected day is filled. Today stays outlined when you choose another day. Select **Today** to jump back. Today's suggestion starts at 09:00 and leaves at least 30 minutes to spare, or stays blank if it's too late. Other dates default to 09:00. Changing days preserves saved or manually entered times. **Done** applies the change. Esc or a click outside discards it. A deadline alone never dispatches a task.
- **Board theme** includes separate light and dark pairs for Maple and Spring. Use the sun or moon button to switch within a pair. Your selection is shared across the sidebar and standalone window, even after a restart. Select **Follow agy** to match the host again. The board stores just the selection in `theme-preference.json` in its data directory. Your host and application defaults stay unchanged. Theme changes in the demo last only for that demo.
- **Scheduled & snoozed** groups items with a date, reminder, schedule or timed snooze. Near deadlines and due reminders return to your attention. A date does not approve a draft.
- **Later** is a deliberate decision to set something aside. On an idle, undated to-do choose **⋯ → Move to Later**. This removes the task from Today, preserves approval and prevents dispatch. Low priority alone never moves a card here. **Return** restores normal eligibility without launching a session.
- **Archive** keeps the record when you no longer need to follow up. Use the archive icon, right-click the card or press **E** with the card focused. Use **Undo** or **Z** for a recent archive, or open **Archive box** in the toolbar to restore older cards. Restoring a card does not restart sessions or reverse conversation archival.
- **Reorder** cards within a Focus group or a Kanban column. The two views keep separate orders. Use **Sort by time** in Focus or **Restore auto sort** in a Kanban column to reset the displayed tasks.
- **Select** across groups by clicking individual cards or Shift-clicking a range. **Select group** and **Clear group** affect only that group. In all three views and the archive, **Select all** includes collapsed groups matching the current filters and skips locked tasks. Cards with multiple tags count once.
- For batch moves, **2/5** means only two out of five selected cards qualify. Check the names before confirming. **Delete** requires confirmation and is permanent.
- **Archive Finished Chats** in Filters & Settings checks completed and archived cards in the selected workspace. The count excludes archived or missing chats, sources, references and conversations still in use. Refresh only checks status. Any failures appear below the button with a reason. Task history and links are kept.

### Core Capabilities

| Capability | Highlights |
| :--- | :--- |
| **Dual-Tab Detail Drawer** | Separates **My View** (human summary, subgoals, priority, DDL, reminders) from **Agent Control** (execution prompt, linked sessions, worktree diff, write gate, run logs). Syncs theme with Antigravity (`Follow Agy` / `Light` / `Dark`) and switches EN/中文 live. |
| **AI Draft Gate & Context Capsule** | MCP-created tasks default to `todo/draft` with provenance links (safely resolving untransferred `/btw` side chats back to parent conversations). Mark valuable sessions with `★ Include in handoff` so new clean sessions inherit distilled conclusions instead of stale chat logs. |
| **Zero-Cron Scheduler** | Visual scheduler for one-time reminders, `once`, DST-safe 5-field `cron`, and `after_completion` loops; supports `remind`-only mode, `Accept Round` without killing recurring rules, sleep misfire banner (`Catch Up Now` / `Skip`), and `SidecarOwner` single-leader locking across windows. |
| **Workspaces, 2.34+/2.35+ Bridge & Worktrees** | Auto-discovers multi-folder Antigravity workspaces (`~/.gemini/config/projects/*.json`) with live `[This Workspace]` sync. Runs on Antigravity **2.34+** (`agentapi` CLI fallback) and automatically uses native `product.v1.ConversationService` on **2.35+**. Optional Git worktree isolation (`.worktrees/agy-board-<taskId>`) with in-panel diff preview and cleanup. |

---

## MCP Tools, Hooks & Guardrails

Agy Board exposes **17 tools to the model** and **6 app-only actions**. Inline cards use `ui://agy-board/card.html`. Four lifecycle hooks handle context, write restrictions and progress.

<details>
<summary>MCP tools and inline card actions</summary>

| Group | Tools | Notes |
| :--- | :--- | :--- |
| **Read & Inline UI** | `board_list`, `board_get`, `board_card`, `board_workspaces`, `next_ready_task` | `board_list` returns search data without an inline list. `board_get` shows one task and `board_card` can group selected IDs. |
| **Stage & Update** | `board_create`, `board_update`, `board_transition`, `board_comment_add`, `board_ref_add` | `board_create` lands in `todo/draft`; AI cannot bypass human approval or self-confirm elevated permissions (`confirm_permission` is intentionally omitted from MCP). |
| **Plan & Dispatch** | `board_plan_breakdown`, `plan_to_board`, `board_subgoal_update`, `board_review_image`, `board_subgoal_verdict`, `board_dispatch`, `board_schedule` | Planners submit drafts. Workers submit steps. Only the assigned read-only reviewer can fetch a submitted image by index and give a verdict. |
| **App only** | `board_app_approve_draft`, `board_app_approve_and_dispatch`, `board_app_confirm_permission`, `board_app_human_step`, `board_app_accept_round`, `board_app_save_user_notes` | Review drafts, confirm permissions, complete human steps, accept a round and edit personal notes. |

</details>

<details>
<summary>Lifecycle Hooks, Dual Write Gate & Secret Redaction</summary>

| Mechanism | Behavior |
| :--- | :--- |
| **Lifecycle hooks (`hooks.json` → `dist/hook.mjs`)** | `SessionStart` supplies the current step. `PreToolUse` checks write boundaries. `PostToolUse` records outputs from the executing session. `Stop` decides whether to continue, pause or finish. Verification commands run when submitting the step. |
| **Dual Write Gate** | Enforced in both `PreToolUse` and MCP handlers. When `writeGate` is `locked`, file/shell mutations and destructive task transitions are blocked until unlocked in the UI. Even when `unlocked`, Antigravity tool calls and shell commands targeting `board.db*`, `taskspace/`, or linked `handover.references` are blocked (and `on_hold`/`closed` tasks prompt for confirmation). |
| **Freeze & Handover Hygiene** | `FreezeSnapshot` automatically redacts credentials (`sk-`, `Bearer`, `ghp_`, `gho_`, `github_pat_`, `glpat-`, `xox[bpars]-`, `AKIA`, `AIza`, PEM private keys), rejects `/command` lines, and caps each field at 8 KiB UTF-8. |

</details>

---

## CLI, Preview & Development

Requires **Node.js 22.13+** (tested on Node 24 with native `node:sqlite`).

```bash
npm install
npm run build                                           # typecheck and build UI and runtime bundles
npx vitest run --maxWorkers=2                           # full suite
npm run dev                                             # Vite dev server (:5179 proxying :17910)
node dist/cli.mjs serve --port 17910 --db ./.data/dev.db # standalone browser preview (http://127.0.0.1:17910)
```

<details>
<summary>CLI Commands & Environment Variables</summary>

| Command | Purpose |
| :--- | :--- |
| `node dist/cli.mjs serve [--port 17910] [--db <path>]` | Start loopback HTTP+SSE server serving the compiled UI and APIs. |
| `node dist/cli.mjs doctor [--db <path>] [--json]` | Inspect DB health, discovered workspaces, and host paths. |
| `node dist/cli.mjs workspaces [--db <path>] [--json]` | List discovered Antigravity projects and custom workspaces. |
| `node dist/cli.mjs list [--phase ...] [--workspace ...] [--all\|--archived] [--json]` | Filter and list tasks (`needs_you`, `active`, `on_hold`, `todo`, `closed`). |
| `node dist/cli.mjs create --title "..." [--priority ...] [--due ...] [--reminder ...] [--use-worktree] [--json]` | Create a task from CLI (also supports `--description`, `--prompt`, `--workspace`, `--workspace-id`, `--next-action`, `--mode`, `--model`, `--due-at`/`--dueAt`, `--reminder-at`/`--reminderAt`). |
| `node dist/cli.mjs dispatch <taskId> [--mode auto\|new\|resume\|rework] [--rework "..."] [--use-worktree] [--dry-run] [--json]` | Dispatch or rework a task session from CLI (also supports `--task`, `--subgoal`, `--model`, `--profile`). |

| Environment Variable | Default / Purpose |
| :--- | :--- |
| `AGY_BOARD_PORT` | Default `17910`; used by both `cli.mjs serve` (when `--port` is omitted) and standalone `server.mjs`. |
| `AGY_BOARD_DB_PATH` / `AGY_BOARD_DATA_DIR` / `AGY_BOARD_PLUGIN_DATA` | Override SQLite database path or data directory (defaults to `<antigravityDataDir>/agy-board/board.db`). |
| `AGY_BOARD_GEMINI_CONFIG_DIR` / `AGY_BOARD_ANTIGRAVITY_DATA_DIR` | Override `~/.gemini/config` or `~/.gemini/antigravity` discovery roots. |
| `AGY_BOARD_CDP_PORT` / `AGY_BOARD_DEVTOOLS_PORT_FILE` | Loopback CDP port or port-file override for standalone browser conversation jumping. |
| `ANTIGRAVITY_LS_ADDRESS` / `ANTIGRAVITY_CSRF_TOKEN` / `ANTIGRAVITY_AGENTAPI_EXE` / `ANTIGRAVITY_SIDECAR_SDK_PATH` | Host-injected runtime variables when running inside Antigravity. |

</details>

<details>
<summary>Architecture & Repository Layout</summary>

| Layer | Path | Responsibility |
| :--- | :--- | :--- |
| **Core Domain** | `src/core/` | Zero-dependency TypeScript logic (`types`, `freeze`, `handover`, `subgoals`, `schedule`, `session-reuse`, `workspace`). |
| **Host Engine** | `src/host/` | `node:sqlite` WAL DB + migrations, `BoardService`, workspace/session discovery, `ConversationService`/`agentapi` bridge, Git worktrees, `BoardScheduler`/`SidecarOwner`, refs guard, and fair launch queue. |
| **Entrypoints** | `src/entry/` | Dual-mode `SidecarApp` (single-file inline HTML via `app.page('/')` + async `/_sidecar/*` overrides) and loopback HTTP+SSE server, plus MCP, Hook, and CLI bundles. |
| **Frontend** | `src/client/` | React 19 + `@dnd-kit` UI (Focus / Kanban / List / Dual-Tab Drawer / Zero-Cron Composer / in-memory Demo Sandbox). |

```text
agy-board/
├── plugin.json                 # Antigravity native plugin manifest
├── mcp_config.json             # MCP stdio server entry (${PLUGIN_ROOT}/dist/mcp.mjs)
├── hooks.json                  # Antigravity lifecycle hooks (dist/hook.mjs)
├── agy-kit.compat.json         # agy-kit Scheme B isolation & runtime_entries manifest
├── assets/logo.svg             # Plugin icon
├── rules/AGENTS.md             # Workspace agent guidance
├── skills/agy-board/SKILL.md   # Agent skill instructions
├── sidecars/board/             # sidecar.json, compiled server.mjs, single-file public/index.html
├── dist/                       # Compiled Node 22+ bundles (mcp.mjs, hook.mjs, cli.mjs)
├── src/                        # TypeScript source (core / host / entry / client)
└── tests/                      # Vitest unit, host integration, MCP/Hook E2E, HTTP/CLI, and React UI tests
```

</details>

---

## Integrating into `agy-kit` (Optional)

Developing inside this repository never touches `~/.gemini/config/` or external `agy-kit` installations by default. To pin `agy-board` inside [agy-kit](https://github.com/Fona1347/agy-kit):

1. Run `npm run check` to produce verified bundles.
2. Copy or pin the 8 self-contained `runtime_entries` listed in [agy-kit.compat.json](agy-kit.compat.json) (`assets`, `dist`, `hooks.json`, `mcp_config.json`, `plugin.json`, `rules`, `sidecars`, `skills`) plus `LICENSE` and `THIRD_PARTY_NOTICES.md`.
3. Register the plugin via `plugin.json`, `mcp_config.json`, `hooks.json` (`agy-board-lifecycle`), and `sidecars/board/sidecar.json`.
4. Keep Scheme B spatial separation invariants intact (declared in [agy-kit.compat.json](agy-kit.compat.json): zero DOM injection, zero composer-footer hooks, zero shortcut overrides).

---

## Acknowledgments & Inspiration

`agy-board` is an original codebase licensed under MITNC-1.0, deeply informed by open-source engineering patterns and agent-workflow pioneers across the community:

### Antigravity Ecosystem References & Coexistence

| Project | License | What We Learned / How We Coexist |
| :--- | :--- | :--- |
| [ATtacK030130/antigrative-dashboard](https://github.com/ATtacK030130/antigrative-dashboard) | MIT | Pioneered native Antigravity sidecar patterns including `SidecarOwner` single-leader locking, Windows CWD handle release before updates, multi-path `sidecar_sdk` loading, host theme reading, and verified `daemon/*.json` discovery. |
| [Fona1347/agy-kit](https://github.com/Fona1347/agy-kit) | MITNC-1.0 | Defines the Scheme B spatial-separation contract ([agy-kit.compat.json](agy-kit.compat.json)) and shared warm-paper / warm-charcoal caramel palette variables. |
| [0DNANCY/agy-claude-style](https://github.com/0DNANCY/agy-claude-style) | MIT | Coexists cleanly via the `data-ag-no-i18n="true"` convention and zero DOM injection. |
| [Lumidarin/agy-capsule](https://github.com/Lumidarin/agy-capsule) | MIT | Coexists cleanly under Scheme B (`composer_footer: false`), keeping telemetry capsules in the footer and task boards in the side pane. |

### Agent Workflow & UX Inspiration

| Project | License | Inspired Mechanism |
| :--- | :--- | :--- |
| [gastownhall/beads](https://github.com/gastownhall/beads) | MIT | Cross-session memory lineage and `discovered-from` provenance tracking (`discoveredFromTaskId`). |
| [MrLesk/Backlog.md](https://github.com/MrLesk/Backlog.md) | MIT | Structured task handoff tickets and the "1 task = 1 clean context window" capsule workflow. |
| [BloopAI/vibe-kanban](https://github.com/BloopAI/vibe-kanban) | Apache-2.0 | Kanban as an agent dispatch console with Git worktree isolation, inline diff review, and rework loops. |
| [Fission-AI/OpenSpec](https://github.com/Fission-AI/OpenSpec) · [github/spec-kit](https://github.com/github/spec-kit) · [coleam00/Archon](https://github.com/coleam00/Archon) | MIT | Shift-left human review gates (`todo/draft` approval before agent execution). |
| [johannesjo/super-productivity](https://github.com/johannesjo/super-productivity) | MIT | Clean separation of deferral/scheduling (`Snooze`) from hard deadlines (`dueAt`) and single catch-up misfire handling. |
| [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) | MIT | Collapsible detail sections and restrained, low-noise visual hierarchy. |

Additional UX inspiration comes from Linear, Things 3, Raycast, and Claude Cowork. Built with [React](https://react.dev/), [@dnd-kit](https://dndkit.com/), [@modelcontextprotocol/sdk](https://github.com/modelcontextprotocol/typescript-sdk), [Lucide](https://lucide.dev/), [Zod](https://zod.dev/), [Vite](https://vite.dev/), [esbuild](https://esbuild.github.io/), [Vitest](https://vitest.dev/), and Node.js `node:sqlite`.

---

## Changelog

### `v0.3.0` (unreleased)

- **Organize cards** across Today, reminders, unscheduled tasks, scheduled items and Later. All three views and the archive support cross-group selection. Focus and Kanban keep independent orders. Wide layouts show full details beside the task list.
- **Clean up finished chats** with a checked count, clear failure reasons and preserved history. Archived, missing and still-needed conversations are skipped.
- **Set a deadline** by confirming date and time together.
- **Choose a theme** from 21 light and dark pairs, including Maple and Spring. Your selection persists across windows and restarts.
- **Share work with AI** using separate labels for human work, human confirmation and AI execution. Press `Esc` after confirming a step to return to its card. Planning stays read-only. Explicit restrictions on the approved work carry over to execution.
- **Research templates** add one-page briefs, selected runs, visual checks, review history and input change alerts.
- **Step execution and review** now support read-only planning, approval, file and command checks, continuous runs, isolated parallel branches and independent review.
- **Desktop notifications** are opt-in, with deadline warnings and quiet hours.
- **3-Layer Task Model & Dispatch Snapshots**: Split Task Brief (`description`), human-exclusive never-locked notes (`userNotes`, injected at highest priority), and Agent Execution Contract (`prompt`) with per-round immutable snapshots instead of blocking freezes.
- **Interactive MCP App Cards & Precision Board Focus**: Use `board_create`, `board_get` or `board_card({ taskId })` for one editable card with a shortcut to the sidebar. Pass `taskIds` to `board_card` for a selection. Request an overview with `overview: true` or `workspacePath`. Lists initially show three entries and expand to twelve.
- **Antigravity 2.35+ Sidebar Governance**: Added automatic `[Board]` title prefixing, `agy-board` tagging, sidebar grouping, auto-archiving on task close/archive, and one-click cleanup for finished chats.
- **Review Shortcuts & Unbounded Chat History**: Added `A` / `F` / `S` / `D` keyboard shortcuts (with input/IME guards), one-click Worktree Diff in review banners, and full-history workspace conversation search/pagination.
- **Theme & Layout Polish**: Derived theme surface/status tokens from host CSS variables and repaired vertical scrolling across drawers, lists, modals, and narrow panes.

### `v0.1.0`

- Initial public release with Focus / Kanban / List views, Dual Write Gate, Zero-Cron schedules, Git worktree isolation, Demo Sandbox, and single-file inline Antigravity Sidecar bundle.

---

## License

[MITNC-1.0](./LICENSE) · Third-party bundle notices in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
