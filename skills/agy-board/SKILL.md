---
name: agy-board
description: >-
  Manage workspace-bound Todo/Kanban cards, subgoals, deliverables, reminders,
  schedules, freeze handovers, and cross-workspace session dispatch on Agy Board.
  Use whenever the user says "记个待办", "加到看板", "记个 todo", "建张卡",
  "记一下", "先记下来", "回头再做", "后续跟进", "看板灵感", "看板想法",
  "看板直觉", "看板判断", "科研灵感", "科研想法", "记个灵感", "记个直觉",
  "临时判断", "记个想法", "放进想法池", "看板有啥", "看板待办", "看板清单",
  "哪些需要我处理", "查任务进度", "下阶段任务", "优先级最高", "下一步做什么",
  "拆解子目标", "同步计划到看板", "登记产出", "提醒我", "定个定时", "周期巡检",
  "派发任务", "开跑", "打回返工", "冻结交接", "先挂起", "验收看板任务",
  "关闭/归档任务", or in English "add a todo", "add to board", "create a card",
  "stage a draft", "save for later", "park this", "put in backlog",
  "follow up later", "research idea", "log an intuition", "capture a hunch",
  "park an idea", "save to idea pool", "check board", "show my board",
  "what's on my board", "what's running", "needs attention", "what's next",
  "highest priority", "next ready task", "break down into subgoals",
  "plan to board", "register deliverable", "remind me", "set a reminder",
  "schedule task", "run daily/weekly", "dispatch task", "resume/rework task",
  "freeze handover", "put on hold", "close/archive task", or asks to track,
  inspect, break down, schedule, hand off, or dispatch multi-session tasks on
  Agy Board.
  Don't use for trivial one-turn edits, inline code TODO comments, pure Q&A,
  or external Google Calendar events.
---

# Agy Board Workflow

Use `agy-board` MCP tools (`board_*`) whenever the user wants to track multi-session work, switch workspaces, break down a plan into subgoals, freeze context for handoff, set reminders/schedules, or dispatch follow-up sessions.

## Intent Routing (Quick Reference)

| User Intent (ZH) | User Intent (EN) | Primary MCP Tool |
| :--- | :--- | :--- |
| 记个待办 / 加到看板 / 记个 todo / 建张卡 / 记一下 / 先记下来 / 回头再做 / 后续跟进 | add a todo / add to board / create a card / stage a draft / save for later / park this / follow up later | `board_create` (lands in `todo/draft`) |
| 看板灵感 / 看板想法 / 看板直觉 / 看板判断 / 科研灵感 / 科研想法 / 记个灵感 / 记个直觉 / 临时判断 / 记个想法 / 放进想法池 | research idea / log an intuition / capture a hunch / park an idea / save to idea pool / put in backlog | `board_create` (`phase: 'todo', subPhase: 'backlog'`, tag `idea`) |
| 看板有啥 / 看板待办 / 看板清单 / 哪些需要我处理 / 正在跑什么 / 查任务进度 / 查下工作区 | check board / show my board / list tasks / what's on my board / what's running / needs attention / list workspaces | `board_list` / `board_get` / `board_card` / `board_workspaces` |
| 下阶段任务 / 优先级最高 / 下一步做什么 | next ready task / what's next / what should I work on next / highest priority | `next_ready_task` / `board_list` |
| 拆解子目标 / 同步计划到看板 / 加或完成子目标 / 登记产出或交付物 / 补条进度备注 | break down into subgoals / plan to board / update or complete subgoal / register deliverable or ref / add progress note | `board_plan_breakdown` / `plan_to_board` / `board_subgoal_update` / `board_ref_add` / `board_comment_add` |
| 提醒我 / 设个提醒 / 定个定时 / 周期巡检 / 每天或每周自动跑 | remind me / set a reminder / schedule task / run daily or weekly / recurring cron | `board_schedule` (`action: 'remind'` vs `'dispatch'`) or `board_update` (`reminderAt`) |
| 开跑 / 启动任务 / 派发任务 / 恢复或返工 / 先挂起 / 冻结交接 / 验收任务 / 标记完成 / 关闭或归档 | start or dispatch task / resume or rework / put on hold / freeze handover / review or accept / close or archive | `board_dispatch` / `board_update` (`freeze`) / `board_transition` |

## Key Practices

1. **Stage Drafts with Clean 3-Layer Separation & 3-Second Cold-Start Clarity**:
   - `board_create` from an agent lands in `todo/draft` (AI 草稿 · 待审); it cannot be dispatched until the human clicks `审校通过 → Ready`.
   - **`title` (Short Self-Explanatory Headline)**: Keep scannable (**target ~15 chars, ≤25 chars**). Must carry **Object/Project + Purpose/Action** (`对象/项目 + 目的/动作`) so a reader understands it 3 days later without reopening the original chat. **Strictly forbid** subjectless jargon and **forbid** manual `[Reminder]` / `[TODO]` prefixes (use `taskKind` / `humanSubKind` / `tags` instead).
   - **`description` (Task Brief — 3 Elements)**: Keep strictly to **1–3 concise human-readable sentences (≤200 chars, target 180–200)** that explicitly cover **Why (context/origin) → What (core action) → Done / Follow-up** (`为什么 → 做什么 → 怎么算完/后续动作`). Never dump multi-paragraph plans/code blocks here, and never offload core context solely to `originSummary` or bury it in Tab 2 `prompt`.
   - **`nextAction` (Card Cover Action)**: Fill in a 1-sentence immediate action summary at creation time (especially for `human` reminder/schedule cards) so the card cover is immediately readable in Focus/List/Kanban views without opening the drawer.
   - For `board_create`, put the implementation plan and constraints in `prompt`, with acceptance steps in `subgoals` and deliverable pointers in `refs`. An assigned read-only planner follows section 3.
   - **`userNotes` (Human-Exclusive Notes & Alignment Overrides)**: 100% human-owned, never locked, and strictly forbidden for agents/MCP to overwrite. Always read `userNotes` as the **highest-priority alignment override** when present, and use `board_comment_add` to append agent progress updates instead.
   - **Dispatch Snapshot Model**: Editing a task's title, brief, human notes, or contract is never blocking-frozen (even during active execution); each dispatch captures an immutable `contractSnapshot` on `task_executions` and increments `planRevision`, so edits made mid-run apply cleanly on the next dispatch or rework.
   - Record provenance: `discoveredFromTaskId` when the card came from another task, `originSummary` ("while checking X I noticed Y"), and `parentConversationId` for an untransferred `/btw` side chat so the link points to the mainline conversation.

2. **Explicit `taskKind` / `humanSubKind` & Separate Human-Led Reminders from Agent Tasks**:
   - Always pass `taskKind` (`'agent'` | `'human'` | `'relay'`) explicitly on `board_create` so non-agent cards never fall back to `'agent'` by accident:
     - **`taskKind: 'agent'` (Default AI Task)**: Call `board_workspaces` to look up Antigravity registered projects or custom workspace paths, pass `workspaceId` or `workspacePath` to `board_create`, write a full `prompt` + `subgoals` + `refs`, and use `board_dispatch` (or `schedule.action: 'dispatch'`).
     - **`taskKind: 'human'` + `humanSubKind` (`'reminder'` | `'schedule'`)**: When the user wants a personal reminder (`humanSubKind: 'reminder'`) or human-executed scheduled work (`humanSubKind: 'schedule'`), pass `taskKind: 'human'`, `humanSubKind`, `description` (with full Why/What/Done context), and `nextAction` (1-sentence cover summary). Keep `prompt`/`subgoals` minimal or use `subgoals` for human steps (do not hide critical human instructions solely inside `prompt`); do not force workspace binding if none applies, and use `reminderAt` or `board_schedule` with `action: 'remind'` (which surfaces in `needs_you/reminder_due` without launching an AI session). Route calendar-bound time-block events to Google Calendar (`gcalendar`) instead of Agy Board unless the user explicitly asks to track them on the board.
     - **`taskKind: 'relay'` (Human ↔ AI Baton Handoff)**: Use for multi-step workflows alternating between `assignee: 'agent'` and `assignee: 'human'` subgoals.
   - When explaining a step, use its read-only `responsibility` field. Say **人工确认** (human confirmation), **AI 执行** (AI execution), or **人工执行** (human execution). An AI-assigned step with `gateMode: 'manual'` must wait for human confirmation. A manual handoff trigger alone only controls when the next step starts.
   - **Research ideas, intuitions & interim judgments (`todo/backlog`)**: When capturing fleeting research ideas, hunches, or judgments, call `board_create` with `phase: 'todo', subPhase: 'backlog'` and `tags: [{ name: 'idea' }]` so they land in the Backlog pool without cluttering `todo/draft` review or Kanban. Keep `description` to 1–2 concise sentences of the core insight, skip heavy `prompt`/`subgoals`, and record `originSummary` / `refs` (binding the active workspace when contextually relevant, or leaving unbound for cross-project thoughts).
   - **Tag Hygiene (Curated + Reuse-Only; Never Auto-Create)**: Keep tags small and memorable so users actually recognize and reuse them. Default to omitting `tags` or picking **at most 1 tag** from the curated 6-tag vocabulary (`idea`, `research`, `dev`, `reminder`, `ops`, `docs`) or an already-active board tag (inspect `availableTags` returned by `board_list`). **Never invent per-card keyword tags** (do not copy title words, paper topics, or version numbers into `tags`). MCP enforces this gate automatically: unapproved tag names are omitted and returned as `recommendedTags` so you can suggest them to the human in chat instead of creating clutter.

3. **Plan Breakdown with Lightweight Subgoals**:
   - Stay in the assigned planning session. Never create or invoke helpers or schedule a retry. Correct only a repairable error. On `stop: true` or success, end the turn immediately. Only the owner can start a fresh planning session.
   - Use `board_plan_breakdown` to decompose work into `required` (gate completion) vs `optional` subgoals with dependencies.
   - As the assigned read-only planner, call `plan_to_board` with `subgoals`. Give each step a `title` and instructions in `detail`. Write for execution after approval. Keep planning-only instructions in the planning conversation. Preserve standing restrictions, read-only inputs, specified IDs, dependencies and human handoffs. Use relative `expectedRefs` or `verifyCmd` for automatic checks.
   - The board uses the assigned idea and its workspace. Supply brief fields only when requested. It adds independent review unless you supply a final `gateMode: "review"` step for specific evidence or checks. Leave approval to the owner.
   - In ordinary conversations, use `board_update` to edit just the brief of an existing draft. Resubmitting steps can append duplicates.
   - Report progress with `board_comment_add` or `board_ref_add`. Changes to approved instructions, execution settings or step definitions can withdraw approval. Submit status separately and check `approvalRequired` before continuing. The owner must review a revised draft.
   - As a worker, stay in the assigned directory. Respect dependencies and the inclusive end of `runScope`. Submit `status: 'done'` via `board_subgoal_update` for verification. Use the returned `nextStep` and `instruction` when provided. Stop on `stop: true`, pending review or a human checkpoint. Report failed checks and address the specific defect. Changing a verification command requires fresh human approval.
   - As an assigned read-only reviewer, inspect the submitted evidence. For figures, fetch every image by index with `board_review_image` and supply `visualChecks` for each. Return `board_subgoal_verdict` with concrete issues or evidence, including `resolutions` for every open review issue. Reject unavailable evidence. Do not change files or run commands.
   - For research steps, use the one-page brief and referenced files. Keep the original inputs read-only. If inputs change, point the owner to **Check inputs** in the board. Reruns require human confirmation.
   - When completing the final required subgoal with `board_subgoal_update` (or moving a no-subgoal task to `needs_you/review` via `board_transition`), pass a concise 1-sentence factual `summary` (**target ≤40 Chinese chars**, max 240 chars): what was done + verification status + any unverified risks (plain text, no code blocks/tables/filler).

4. **TaskSpace Deliverable Pointers**:
   - Register produced files, URLs, commands, or artifacts via `board_ref_add`. Only registered pointers can be previewed in the Aux Pane.

5. **Freeze Snapshot for Handoffs**:
   - When pausing or handing off across sessions, capture `{ goal, progress, next }` (or a `<<<FREEZE ... >>>FREEZE` block). Never embed credentials or lines starting with `/`.

6. **Permission Confirmation Safety**:
   - Elevated permissions (`workspace-write` / `danger-full-access` above session default) require human confirmation inside the Agy Board UI (`Confirm Elevated Permission`). Never try to bypass the gate.

7. **Aux Pane Navigation Pill & Precision Focus**:
   - Use `board_list` for silent discovery, including repeated searches before edits. For one requested task, `board_get` or `board_card({ taskId })` shows its interactive card. Do not repeat a card already shown by `board_create` or `board_get`. When the user wants to see several tasks, pass only their IDs to `board_card({ taskIds: [...] })` once. Never use a workspace or board overview as a lookup or a fallback for an uncertain match. Only show `board_card({ workspacePath })` or `board_card({ overview: true })` for an explicit overview request.
   - Inline cards may collapse under `Worked for ...`. Whenever you **create or update** tasks on Agy Board (and the `agy-board` plugin is enabled/running), attach **one** clickable navigation pill at the end of your final response:
     `[Agy Board](sidecar://agy-board/board/)`
   - Do not repeat multiple pills to the same view in a single reply, and omit the pill if the plugin is not enabled/running.
   - Inside the inline MCP App card, clicking **「在右侧看板查看」** or **「去看板审校 → Ready」** triggers `board_card({ taskId, focusInBoard: true })`, which writes a cross-process focus signal (`board_meta.focus_request`) so the right-hand Agy Board automatically opens that exact task's detail drawer (both via Sidecar `/api/revision` polling and Standalone SSE). Opening the board with `?taskId=<id>` also opens the target task drawer directly.
   - Draft approval (`todo/draft → ready`) remains a human gate: never attempt to bypass it via MCP; guide the user to click **「审校通过 → Ready」** inside the Agy Board sidebar.
