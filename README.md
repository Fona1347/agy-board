<p align="center">
  <a href="./LICENSE"><img src="./.github/mitnc.svg" alt="MIT + NO CLAUDE License (MITNC-1.0)" width="328"></a>
</p>

<div align="center">

<img src="assets/logo.svg" alt="Agy Board Logo" width="72" height="72" />

# Agy Board

**嵌在 Antigravity 侧边栏的多工作区 AI 任务看板、草稿审校闸门与跨会话交接台**

[![Release](https://img.shields.io/badge/GitHub-Releases-B45309?style=flat-square)](https://github.com/Fona1347/agy-board/releases/latest)
[![Node](https://img.shields.io/badge/node-22.13%2B-339933?style=flat-square)](#快速安装)
[![Antigravity](https://img.shields.io/badge/Antigravity-2.34%2B%20(2.35%2B%20原生桥接)-2563EB?style=flat-square)](#快速安装)

**简体中文** | [English](README.en.md)

[核心工作流](#为什么用-agy-board) · [快速安装](#快速安装) · [三视图与能力](#三视图与核心能力) · [MCP 与防护](#mcp-工具生命周期钩子与安全防护) · [CLI 与开发](#cli独立预览与本地开发) · [致谢](#致谢与灵感来源)

</div>

<p align="center">
  <a href="https://github.com/Fona1347/agy-board/releases/download/v0.1.0/antigravity-board-promo-60s.mp4">
    <img src="https://github.com/Fona1347/agy-board/releases/download/v0.1.0/antigravity-board-preview.gif" alt="Antigravity Board 演示预览" />
  </a>
</p>

<p align="center">
  <sub>点击上方动图（或下载 <a href="https://github.com/Fona1347/agy-board/releases/download/v0.1.0/antigravity-board-promo-60s.mp4"><code>antigravity-board-promo-60s.mp4</code></a>）观看 60 秒高清解说宣传演示。插件内置中/英文与浅色/深色主题一键切换。</sub>
</p>

---

## 为什么用 Agy Board？

**从一个想法到交付，把你的决定、下一位接手的人和验收依据留在同一张卡上。** 适合需要跨会话、跨天推进的研发和科研任务。

只想每天检查一次上游版本，可以直接用 [Antigravity 原生自动化](https://antigravity.google/docs/commands/automation/)。当一次更新需要你决定是否采纳、安排验证、交给 AI 试跑、再由另一位审阅者核对结果时，把这件事放到 Board。每项周期工作只在一处设置触发时间，避免两边重复启动。

一次典型的协作分为四步。

1. **AI 暂存草稿** — 对话中途发现衍生任务时，Agent 通过 `board_create` 把任务暂存进 `todo/draft` 草稿箱，自动记录来源会话、衍生血缘（`discoveredFromTaskId`）、拆解子目标与关键文件引用；草稿态无法自动派发。
2. **人类审校放行** — 在双 Tab 详情页里检查或微调目标、子目标与权限，确认后一键 **审校通过 → Ready**（涉及提权的操作强制只能由人在 UI 点击确认）。
3. **带提纯胶囊开干净新会话** — 派发时默认拉起干净新对话，自动注入你标星（`★ 纳入交接`）的历史会话结论、Freeze 交接快照与关键文件，可选在独立 Git Worktree 中隔离执行。
4. **自动回弹验收** — 生命周期钩子监听到任务结束或触发 `ask_question` 提问时，自动把卡片弹回 **待处理 / 需要你确认**，由你一键 **验收通过**、**验收本轮**（周期任务）或发送 **同会话返工**。

---

## 快速安装

前置要求：**Node.js 22.13+**（依赖内置 `node:sqlite`）。发布包自带全部编译产物，插件目录**无需安装 `node_modules`**。

1. 从 [GitHub Releases](https://github.com/Fona1347/agy-board/releases/latest) 下载对应版本的 `agy-board-v*.zip`。源码压缩包需要自行构建。
2. 保存工作并退出 Antigravity。首次安装直接进入下一步。**升级前**请先备份原插件目录和看板数据目录，后者通常是 `~/.gemini/antigravity/agy-board/`。如果改过存储位置，请备份实际目录，连同 `board.db` 旁的日志文件一起保留。
3. 解压后把整个 `agy-board` 文件夹放到 `~/.gemini/config/plugins/`。升级时先将旧插件移出插件目录，避免新旧文件混用。在 Windows 上，确认 `%USERPROFILE%\.gemini\config\plugins\agy-board\plugin.json` 可以直接找到，中间只有一层 `agy-board`。
4. 重新打开 Antigravity，在 **Customizations → Plugins** 确认插件已启用。左侧 Plugins 和右侧辅助面板的 `+` 都能打开同一块看板。升级后先检查待办、归档箱和最近的执行记录。

首次打开会升级数据。旧版待办中，AI 创建且缺少有效人工批准记录的「就绪」卡会回到草稿。核对后可重新批准。要回退时，先退出应用、另存升级后的数据，再一起恢复旧插件及同一时间备份的看板数据。

<details>
<summary>装好后可以直接对 Agent 说什么？</summary>

插件已内置工作区协作规则（`rules/AGENTS.md`）与技能说明（`skills/agy-board/SKILL.md`），装完即可直接对话调用：

- 「帮我看下 Agy Board 上各个工作区正在跑和待处理的任务」
- 「把刚才查出来的几个遗留问题先作为草稿记到 Agy Board，补上子目标和相关文件」
- 「把这个需求的必达验收项拆进 Agy Board，并写一份 Freeze 交接快照方便下次接着做」

</details>

---

## 四个场景上手

以下步骤适用于仓库里的 `v0.3.0`，公开发布包可能较早。想用 5 秒看个样例，打开 **筛选与设置 → 演示沙箱模式**。样本可重置，派发只做模拟。

### 1. 把一句想法变成可审校的计划

> 核对两份月报差异，列异常行并独立复核。

点 **+ → 💡 记个想法**，选工作区，填一个短标题，把额外要求写进说明。保存后在详情点 **只读拆计划**。规划会话只读项目，交回一张草稿。展开步骤，检查前置步骤、必交文件和验证命令。

规划会话只需提交工作步骤，看板沿用原卡信息，按需补上下一步和独立复核。同一轮重复提交相同的无效步骤，或连续三次提交失败，看板就停止接收这轮计划。原想法会保留。你可以查看提示，补充要求后再点 **只读拆计划**。

拆计划时 AI 自动只读。审批后仍须遵守的限制，例如「原始表格只读」，可以写进 **我的备注**。执行时，AI 会收到每步的 **完成要求**。**本步补充指令** 可以留空，有额外要求再填。两处都留空时，AI 会参考步骤标题。

- **看板详情**里按 `A` 审校，核对工作区和验证命令。按 `D` 打开派发确认框。需要提权时，检查会话工作区和权限级别再授权。
- **对话内嵌卡**用按钮操作。有验证命令、提权或指定会话工作区时，先勾选确认，再点 **审校通过** 或 **审校并开跑**。这两种操作都会确认卡片列出的权限。设置变动后，刷新卡片再核对。
- 在**列表**里勾选多张卡后点 **设 Ready**。勾选后改过计划的卡、含验证命令、提权或指定会话工作区的卡会被跳过。打开详情逐张核对。

AI 通过 MCP 改写已批准的执行指令、增改步骤或变更执行设置后，任务会退回草稿，原有派发和接力失效。重新审校后才能启动。只需汇报进度时，添加评论或登记产出即可。

### 2. 让人机接力跨过一次线下预约

> 今天帮我核对仪器预约清单，明天等我上传测量表，再汇总缺失项。

新建 **人机接力**，把下面三行粘贴到子目标栏。

```text
[AI] 核对预约清单
[人工] 按预约到场并上传测量表
[AI] 汇总缺失项
```

看板和对话卡都标明每一步由谁负责。**AI 执行**由智能体处理，**人工执行**需要你亲自完成，**人工确认**会停下来等你核对。原来的 `[我]` 写法仍然有效。

点第二步的文字设置提醒，点第三步选 **完成后自动开下一棒**。轮到你时任务会停下。上传文件后再勾完第二步。改期或补充约束可随时写进 **我的备注**，执行期间也能编辑，AI 只读。

如果两个窗口同时编辑同一段文字，看板详情和对话内嵌卡都会保留本地输入，并显示另一窗口保存的内容。选择 **采用最新内容**，或保留自己的编辑，核对后再点 **保存**。

### 3. 让两条支线独立执行，再汇总验收

> 分别跑基线和新算法，等两组结果齐了再比较。用 40 字以内概括结果、验证和遗留风险。

在详情底部选 **并发隔离**。两组计算互不依赖，汇总步的 **前置步骤** 同时勾选两组，末步选 **检查后独立 AI 复核**。Git 项目每支使用独立 worktree，其他目录写入 `runs/bc-*`。必交文件按各自执行目录填写相对路径。核对改动并验收整张任务卡后，可手动 **合回已验收分支**，确认时会在本地提交分支内尚未提交的改动。

需要逐一完成的任务可选 **⚡ 闭环追击到底**。同一会话会接着做下一步，遇到人工确认或连续无进展就停下。复核打回时查看缺陷再重修，裁判换用其他模型时按提示人工确认。

### 4. 不写 Cron 的定时巡检

> 每个工作日上午 9 点检查上次构建，只列出新增失败项，等我验收。

给 AI 任务绑定工作区。首次设置时，在详情的 **Agent 控制面 → 添加定时…** 选 **自动拉起 AI 会话**、**工作日** 和时间。只想收到提示时选 **仅到点提醒我**。电脑休眠错过巡检时，按提示选择 **立即补跑** 或 **跳过本次**。在看板或对话内嵌卡上，AI 和接力任务点 **验收本轮**，个人周期提醒点 **完成本轮**，都能保留下一轮。看板运行期间，可在 **筛选与设置 → 桌面通知** 打开提醒、调整临期提前量和免打扰时段，再点 **保存通知设置**。

**看板快捷键**只在看板获得焦点时生效。用 `Tab` 聚焦一张卡，或点击卡片打开详情。编辑文字、中文输入法组词、拖动排序和弹窗操作期间暂停。按 `?` 查看帮助。永久删除没有快捷键，仍需确认。

| 按键 | 操作 |
| --- | --- |
| `↑` / `↓` / `Enter` | 在卡片间移动焦点，按回车查看详情 |
| `X` | 勾选或取消勾选当前卡片。多选时，`E` 和 `L` 只作用于勾选的卡片 |
| `Ctrl+A` / `⌘A` | 多选时选中当前筛选范围内可整理的全部任务，包含折叠组，按卡片去重 |
| `E` | 归档。归档箱里按同一个键恢复 |
| `L` | 移到远期或从远期移回。沿用卡片菜单的可用条件 |
| `B` | 打开或关闭归档箱 |
| `A` | 在详情中审校草稿并转为 Ready |
| `D` | 在详情中，可执行时打开派发确认，草稿须先审校。运行、待答或需核验时打开对应会话 |
| `Z` | 撤销归档等最近一次可撤销的操作。如果没有记录，在详情中可把尚未执行的 AI Ready 卡退回草稿 |
| `F` | 在详情中加入或移出今日聚焦 |
| `S` | 在详情中延后两小时或取消延后 |

---

## 用科研活模板核对图表与文稿

在 **新建 → 科研活模板** 选择仿真与算法对比、现成实验数据成文或文献复现与线下测样接力。填写论点、基线、相对路径和单位，例如 `data/counts.csv` 和「件」。选择 **创建接力草稿**，审校后开跑。跨工作区可建主线和支线草稿，每个工作区分别准备同一路径的输入文件，主线汇总引用。

- **交接**沿用一页任务书，各步在 `runs/<runId>/` 下分目录交付。**只跑选中步骤**包含终点，完成后等你检查。**另存为活模板**会提取通用步骤与验收要求，原卡备注保持不变。
- **复核**先检查 PNG 文件和分辨率，默认至少 1200 × 800，单图不超过 8 MiB、6400 万像素，解码后扫描行不超过 256 MiB。只读复核会话须获取实图，逐项核对遮挡、字号、单位、图例和图文一致性。模型无法看图时应退回。修改文稿后按问题编号核销，连续两轮没解决问题会提示换方法，默认三次未过交给你处理。
- **数据有变**时，看板运行中的定期检查会根据 SHA-256 和修改时间给受影响的步骤亮黄灯，包括已完成的未归档任务。点 **查看数据变化**，核对文件再确认重跑。遇到不相关步骤或人工环节会分段。未确认前保留原产物。需要系统提醒时，在 **桌面通知** 勾选 **上游数据有变化**。

---

## 三视图与核心能力

### 三个视图，各自只干一件事

| 视图 | 回答什么问题 | 展示范围 | 高频专属操作 |
| :--- | :--- | :--- | :--- |
| **焦点** | 今天要做什么，哪里需要我？ | 今日聚焦、等你处理、提醒与截止、执行进度、今日已完成、任务收纳。 | 加入今日、组内拖动排序、延后、归档。 |
| **看板** | 谁在做，哪一步卡住了？ | 待开始、执行中、等你处理、近 7 天已完成。默认沿用顶部工作区筛选，可切到单仓。 | 同列排序、跨列移动、确认派发、跳转会话。 |
| **列表** | 各项目还有多少事？ | 分开统计待办、远期和已完成。归档箱单列历史记录。 | 按工作区、主线、状态、定时或标签分组，按住 Shift 连选。 |

点击卡片可查看完整详情。三个视图都按看板的实际可用宽度布局。宽度达到 720 像素时，左边保留任务，右边显示详情，两边可独立滚动。点详情顶栏的分栏图标可展开或恢复并排。更窄时点「返回」回到原卡。调整窗口大小会保留正在编辑的内容。

### 怎样整理一张卡

- **今日聚焦**放你主动选定的待办，沿用以前的任务星标。加入或移出只改变展示，保留时间、优先级和审批状态。拖动标题或手柄只调整本组顺序，不改截止时间。手动顺序打乱时间先后时，「现在」标记会收起，点「按时间排」可恢复。
- **提醒与截止**显示没有加入今日的紧急待办、48 小时内到期或已经逾期的待办，以及今天结束前有待处理提醒或定时的待办。加入今日后只在今日显示。移出今日时，仍然临期的事项会回到这里。
- **待排期**放还没决定是否要做、暂时没有时间安排的事项。AI 草稿仍需审校。
- **设置截止时间**时，空白卡会选中今天。实心底表示已选日期，换一天后，今天仍有描边。点右上角的「今天」可跳回。今天的建议时间从 09:00 起，至少预留半小时，太晚则留空。其他日期默认 09:00。已有或手动输入的时间会保留。点「确定」应用，按 Esc 或点外面放弃。设置截止时间不会自动派发任务。
- **看板主题**按个人偏好保存。Maple 和 Spring 各有独立的深浅色，点击日月图标可在同一套主题内切换。选定预设后，侧栏和独立窗口会共用这项选择，重启后仍然保留。选「跟随 agy」可重新跟随宿主。设置保存在看板数据目录的 `theme-preference.json`，只记录主题名称，不更改宿主或软件默认值。演示沙箱中的切换只在本次演示内有效。
- **已定时间**收纳有日期、提醒或定时的事项，以及暂时延后的卡。临近截止或到了提醒时间，卡片会回到焦点的相应位置。安排了时间的草稿仍需审校。
- **远期**留给你决定近期不做的事项。在没有时间安排、没有执行中的待办上点 **⋯ → 移到远期**。这会移出今日，保留审批状态，暂停派发。低优先级不会自动进入远期。点 **移回** 后按原有规则显示，不会立即开工。
- **归档**适合不再需要跟进、希望保留记录的卡。点卡片右侧的归档图标，或用右键菜单。焦点在卡片上时也可按 **E**。点提示条的 **撤销** 或按 **Z** 可恢复刚归档的卡。更早的卡从顶栏 **归档箱** 找回。恢复卡片不会重新启动会话，也不会撤销已经同步的会话归档。
- **看板排序**与焦点分别保存。同一列内拖动卡片可调整顺序，点击列标题旁的「恢复自动排序」可重置当前显示的卡片。
- **多选**时，点卡片跨组勾选，按住 Shift 连选。**全选本组**和**取消本组**只改这一组。三个视图和归档箱的**全选**都包括当前筛选下的折叠组，排除执行锁定的任务。同一张卡分到多个标签时只计算一次。
- 批量移动时，**2/5** 表示选中的 5 张里只有 2 张适用。先核对标题，再确认移动。**删除**需要再次确认，无法撤销。
- **清理已完结会话**时，打开「筛选与设置」即可核对选定工作区内已完结或已归档的卡片。只有仍需归档的会话计入按钮数字。已归档、已失效、来源或参考会话，以及仍有任务在用的会话会跳过。右侧刷新只核对状态，失败原因显示在下方。清理保留任务和历史关联。

### 核心能力一览

| 模块 | 关键特性 |
| :--- | :--- |
| **任务详情** | **我的视图**展示任务说明、子目标分工、优先级、截止时间与提醒。**Agent 控制面**管理执行提示词、关联会话、Worktree Diff、写闸门与运行记录。 |
| **AI 草稿闸门与交接胶囊** | MCP 新建任务默认落入 `todo/draft` 并记录血缘溯源（未转正的 `/btw` 临时支线自动回溯父会话，防止跳转死链）；给重要会话点亮 `★ 纳入交接`，新开干净会话时自动打包提纯结论。 |
| **零 Cron 定时调度** | 可视化配置一次性提醒、单次定时（`once`）、带时区/夏令时安全的周期定时（`cron`）和验收后倒计时循环（`after_completion`）；支持仅提醒模式（`remind`）、`验收本轮`、设备休眠错峰后的补跑横幅（`立即补跑` / `跳过本次`）与多窗口单主锁 `SidecarOwner`。 |
| **多工作区、2.34+/2.35+ 桥接与 Worktree** | 自动发现 `~/.gemini/config/projects/*.json` 多目录工作区并实时同步当前工作区筛选；兼容 Antigravity **2.34+**（`agentapi` 回退）并在 **2.35+** 自动启用原生 `product.v1.ConversationService`；支持可选 Git Worktree 隔离（`.worktrees/agy-board-<taskId>`）与面板内查看 Diff 和清理。 |

---

## MCP 工具、生命周期钩子与安全防护

Agy Board 提供 **17 个模型可用工具**和 **6 个仅限应用界面的操作**。对话内嵌卡使用 `ui://agy-board/card.html`。4 个生命周期钩子负责上下文交接、写入约束与执行状态。

<details>
<summary>MCP 工具与内嵌卡操作</summary>

| 分组 | 工具名 | 说明 |
| :--- | :--- | :--- |
| **查询与内联卡** | `board_list`、`board_get`、`board_card`、`board_workspaces`、`next_ready_task` | `board_list` 只返回搜索结果，不在对话里铺开列表。`board_get` 显示单卡，`board_card` 可以按指定的任务编号合并展示。 |
| **暂存与更新** | `board_create`、`board_update`、`board_transition`、`board_comment_add`、`board_ref_add` | `board_create` 默认进入 `todo/draft` 草稿态；刻意不暴露 `confirm_permission`，提权与草稿放行均由人工确认。 |
| **拆解与调度** | `board_plan_breakdown`、`plan_to_board`、`board_subgoal_update`、`board_review_image`、`board_subgoal_verdict`、`board_dispatch`、`board_schedule` | 规划会话提交草稿。执行会话提交步骤，指定的只读复核会话按编号读取本轮送审图片并提交结论。 |
| **仅限应用界面** | `board_app_approve_draft`、`board_app_approve_and_dispatch`、`board_app_confirm_permission`、`board_app_human_step`、`board_app_accept_round`、`board_app_save_user_notes` | 人工审批、确认权限、完成人工步骤、验收本轮和编辑个人备注。 |

</details>

<details>
<summary>生命周期钩子、双重写闸门与脱敏防护</summary>

| 机制 | 行为说明 |
| :--- | :--- |
| **生命周期钩子（`hooks.json` → `dist/hook.mjs`）** | `SessionStart` 提供当前步骤的要求。`PreToolUse` 检查写入范围，`PostToolUse` 记录执行会话的产出。`Stop` 根据进展判断是否继续、暂停或结束。验证命令在提交步骤时运行。 |
| **双重写闸门（Dual Write Gate）** | 在 Antigravity `PreToolUse` 钩子与 MCP 工具层双重生效。任务处于 `locked` 时拦截文件/命令改动及危险状态流转；即便处于 `unlocked`，也会拦截通过 Agent 工具或命令直接篡改 `board.db*`、`taskspace/` 目录及关联任务只读 `handover.references` 的操作（对 `on_hold`/`closed` 关联任务会弹出确认）。 |
| **Freeze 与交接脱敏** | `FreezeSnapshot` 自动脱敏密钥（`sk-`、`Bearer`、`ghp_`、`gho_`、`github_pat_`、`glpat-`、`xox[bpars]-`、`AKIA`、`AIza`、PEM 私钥），拦截 `/` 开头命令注入，并限制单字段不超过 8 KiB UTF-8。 |

</details>

---

## CLI、独立预览与本地开发

需要 **Node.js 22.13+**（已在 Node 24 原生 `node:sqlite` 下通过全量测试）。

```bash
npm install
npm run build                                           # 类型检查与前后端构建
npx vitest run --maxWorkers=2                           # 全量测试
npm run dev                                             # Vite 开发服务（:5179 代理至 :17910）
node dist/cli.mjs serve --port 17910 --db ./.data/dev.db # 不装插件直接在浏览器预览（http://127.0.0.1:17910）
```

<details>
<summary>CLI 子命令与环境变量速查</summary>

| 命令 | 用途 |
| :--- | :--- |
| `node dist/cli.mjs serve [--port 17910] [--db <path>]` | 启动回环 HTTP+SSE 服务，直接访问编译后的前端与 API。 |
| `node dist/cli.mjs doctor [--db <path>] [--json]` | 检查数据库状态、已发现工作区与宿主路径。 |
| `node dist/cli.mjs workspaces [--db <path>] [--json]` | 列出自动发现的 Antigravity 项目与自定义工作区。 |
| `node dist/cli.mjs list [--phase ...] [--workspace ...] [--all\|--archived] [--json]` | 按阶段/工作区筛选列出任务（`needs_you`、`active`、`on_hold`、`todo`、`closed`）。 |
| `node dist/cli.mjs create --title "..." [--priority ...] [--due ...] [--reminder ...] [--use-worktree] [--json]` | 从命令行创建任务（另支持 `--description`、`--prompt`、`--workspace`、`--workspace-id`、`--next-action`、`--mode`、`--model`、`--due-at`/`--dueAt`、`--reminder-at`/`--reminderAt`）。 |
| `node dist/cli.mjs dispatch <taskId> [--mode auto\|new\|resume\|rework] [--rework "..."] [--use-worktree] [--dry-run] [--json]` | 从命令行派发或返工任务会话（另支持 `--task`、`--subgoal`、`--model`、`--profile`）。 |

| 环境变量 | 默认值与作用 |
| :--- | :--- |
| `AGY_BOARD_PORT` | 默认 `17910`；在 `cli.mjs serve`（未传 `--port` 时）与独立运行 `server.mjs` 时均生效。 |
| `AGY_BOARD_DB_PATH` / `AGY_BOARD_DATA_DIR` / `AGY_BOARD_PLUGIN_DATA` | 覆盖 SQLite 数据库路径或数据目录（默认 `<antigravityDataDir>/agy-board/board.db`）。 |
| `AGY_BOARD_GEMINI_CONFIG_DIR` / `AGY_BOARD_ANTIGRAVITY_DATA_DIR` | 覆盖 `~/.gemini/config` 或 `~/.gemini/antigravity` 发现根目录。 |
| `AGY_BOARD_CDP_PORT` / `AGY_BOARD_DEVTOOLS_PORT_FILE` | 独立浏览器预览模式下的回环 CDP 端口或端口文件覆盖。 |
| `ANTIGRAVITY_LS_ADDRESS` / `ANTIGRAVITY_CSRF_TOKEN` / `ANTIGRAVITY_AGENTAPI_EXE` / `ANTIGRAVITY_SIDECAR_SDK_PATH` | 运行在 Antigravity 插件宿主内时由宿主自动注入的运行时变量。 |

</details>

<details>
<summary>架构分层与仓库目录</summary>

| 分层 | 目录 | 职责 |
| :--- | :--- | :--- |
| **纯领域层** | `src/core/` | 零外部依赖的核心业务逻辑（`types`、`freeze`、`handover`、`subgoals`、`schedule`、`session-reuse`、`workspace`）。 |
| **宿主引擎层** | `src/host/` | `node:sqlite` WAL 数据库与迁移、`BoardService`、工作区与会话发现、`ConversationService`/`agentapi` 桥接、Git Worktree、`BoardScheduler`/`SidecarOwner`、白名单文件预览与公平并发队列。 |
| **入口与打包** | `src/entry/` | 双模式 `SidecarApp`（通过 `app.page('/')` 下发单文件内联 HTML 并覆盖异步 `/_sidecar/*` 路由）与回环 HTTP+SSE 服务，以及 MCP、Hook、CLI 入口。 |
| **前端界面** | `src/client/` | React 19 + `@dnd-kit` 界面（焦点 / 看板 / 列表 / 双 Tab 抽屉 / 零 Cron 调度器 / 纯内存演示沙箱）。 |

```text
agy-board/
├── plugin.json                 # Antigravity 原生插件清单
├── mcp_config.json             # MCP stdio 服务配置 (${PLUGIN_ROOT}/dist/mcp.mjs)
├── hooks.json                  # Antigravity 生命周期钩子配置 (dist/hook.mjs)
├── agy-kit.compat.json         # agy-kit 方案 B 隔离与 runtime_entries 清单
├── assets/logo.svg             # 插件图标
├── rules/AGENTS.md             # 面向 Agent 的看板操作规则
├── skills/agy-board/SKILL.md   # Agent 技能说明
├── sidecars/board/             # sidecar.json、编译后的 server.mjs 与单文件 public/index.html
├── dist/                       # 编译后的 Node 22+ 独立产物 (mcp.mjs / hook.mjs / cli.mjs)
├── src/                        # TypeScript 源码 (core / host / entry / client)
└── tests/                      # Vitest 单元测试、宿主集成、MCP/Hook E2E、HTTP/CLI 与 React UI 测试
```

</details>

---

## 接入 `agy-kit`（可选）

本仓库默认不改动 `~/.gemini/config/` 或外部 `agy-kit` 目录。如需将 `agy-board` 锁定集成进 [agy-kit](https://github.com/Fona1347/agy-kit)：

1. 先运行 `npm run check` 确保产物与全部测试通过。
2. 仅拷贝或锁定 [agy-kit.compat.json](agy-kit.compat.json) 中 `runtime_entries` 列出的 8 项独立产物（`assets`、`dist`、`hooks.json`、`mcp_config.json`、`plugin.json`、`rules`、`sidecars`、`skills`）以及 `LICENSE` 和 `THIRD_PARTY_NOTICES.md`。
3. 通过 `plugin.json`、`mcp_config.json`、`hooks.json`（`agy-board-lifecycle`）和 `sidecars/board/sidecar.json` 注册插件。
4. 保持 [agy-kit.compat.json](agy-kit.compat.json) 声明的方案 B 空间隔离不变量（零 DOM 注入、零底栏侵入、零快捷键篡改）。

---

## 致谢与灵感来源

`agy-board` 原创代码采用 MITNC-1.0 许可证，其工程稳定性模式与 Agent 协作范式深受以下开源项目与社区生态启发：

### Antigravity 生态工程参考与共存伙伴

| 项目仓库 | 协议 | 借鉴 / 互操作说明 |
| :--- | :--- | :--- |
| [ATtacK030130/antigrative-dashboard](https://github.com/ATtacK030130/antigrative-dashboard) | MIT | 率先沉淀了 Antigravity 原生 Sidecar 工程实践，包括 `SidecarOwner` 单主锁、Windows 更新前释放 CWD 句柄、多路径 `sidecar_sdk` 加载、宿主主题读取与 `daemon/*.json` 校验发现思路。 |
| [Fona1347/agy-kit](https://github.com/Fona1347/agy-kit) | MITNC-1.0 | 协同制定方案 B 空间隔离规范（[agy-kit.compat.json](agy-kit.compat.json)），共享暖纸白 / 暖炭黑焦糖琥珀宿主配色变量体系。 |
| [0DNANCY/agy-claude-style](https://github.com/0DNANCY/agy-claude-style) | MIT | 通过 `data-ag-no-i18n="true"` 约定与零 DOM 注入实现双语界面与视觉样式无冲突共存。 |
| [Lumidarin/agy-capsule](https://github.com/Lumidarin/agy-capsule) | MIT | 在方案 B（`composer_footer: false`）下各守其位，底栏遥测胶囊与右侧任务看板互不干扰。 |

### Agent 工作流与交互设计灵感

| 项目仓库 | 协议 | 启发的核心机制 |
| :--- | :--- | :--- |
| [gastownhall/beads](https://github.com/gastownhall/beads) | MIT | 跨会话记忆血缘与 `discovered-from` 任务衍生溯源（`discoveredFromTaskId`）。 |
| [MrLesk/Backlog.md](https://github.com/MrLesk/Backlog.md) | MIT | 结构化交接工单与「1 任务 = 1 干净上下文窗口」的交接胶囊思路。 |
| [BloopAI/vibe-kanban](https://github.com/BloopAI/vibe-kanban) | Apache-2.0 | 「看板即调度台」范式、Git Worktree 隔离、面板内 Diff 审查与返工闭环。 |
| [Fission-AI/OpenSpec](https://github.com/Fission-AI/OpenSpec) · [github/spec-kit](https://github.com/github/spec-kit) · [coleam00/Archon](https://github.com/coleam00/Archon) | MIT | 审核左移与 `todo/draft` 人类审校门禁。 |
| [johannesjo/super-productivity](https://github.com/johannesjo/super-productivity) | MIT | 严格分离「推迟/调度（Snooze）」与「硬截止（DDL）」，以及桌面休眠唤醒后最多补跑 1 次防轰炸。 |
| [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) | MIT | 折叠详情分区与克制低噪的信息层级设计。 |

交互细节亦受 Linear、Things 3、Raycast 与 Claude Cowork 启发；底层构建依托 [React](https://react.dev/)、[@dnd-kit](https://dndkit.com/)、[@modelcontextprotocol/sdk](https://github.com/modelcontextprotocol/typescript-sdk)、[Lucide](https://lucide.dev/)、[Zod](https://zod.dev/)、[Vite](https://vite.dev/)、[esbuild](https://esbuild.github.io/)、[Vitest](https://vitest.dev/) 与 Node.js 内置 `node:sqlite`。

---

## 更新日志

### `v0.3.0`（待发布）

- **整理卡片**时可区分今日聚焦、提醒与截止、待排期、已定时间和远期。三个视图和归档箱支持跨组多选，焦点和看板各自保留排序。宽屏可并排查看卡片和详情。
- **清理会话**时会先核对会话状态，跳过已归档、已失效或仍有任务在用的会话，并说明失败原因。历史关联保留。
- **设置截止时间**时，日期和时间一起确认后生效。
- **个人主题**提供 21 组深浅色方案，包括独立的 Maple 和 Spring。侧栏与独立窗口共享选择，重启后保留。
- **人机接力**明确区分人工执行、人工确认与 AI 执行。确认步骤后可按 `Esc` 回到原卡。规划阶段的只读要求仅在规划时生效，明确要求保留的限制会随任务交接。
- **科研活模板**支持一页任务书、选步执行、图表复核、跨轮审稿和输入变化提醒。
- **子目标执行与复核**支持只读拆计划、人工审批、文件和命令验收、连续执行、隔离并发与独立复核。
- **桌面通知**默认关闭，可设置临期提醒与免打扰时段。
- **三层任务拆分与非阻断派发快照**：拆分为任务简述（`description`）、人类专属永不锁备注（`userNotes`，下轮派发最高优先级生效）与 Agent 执行合同（`prompt`），以每轮不可变快照替代阻断式冻结。
- **对话内可编辑 MCP App 任务卡与精准定位**：用 `board_create`、`board_get` 或 `board_card({ taskId })` 展示单卡，保留编辑、勾选步骤和定位。用 `board_card({ taskIds: [...] })` 只展示选定任务。需要总览时指定 `overview: true` 或 `workspacePath`。列表默认展开前三项，可展开至十二项。
- **Antigravity 2.35+ 侧栏会话治理**：派发会话自动加 `[Board]` 前缀、打标与归组折叠，任务完结/归档自动同步归档会话，并在设置弹层提供一键清理已完结会话。
- **审校快捷键与完整历史会话检索**：新增 `A` / `F` / `S` / `D` 审校快捷键（带输入框与中文输入法防误触）、待验收横幅一键查看 Worktree Diff，以及解除历史会话 50 条截断的按工作区搜索分页。
- **主题与滚动体验修复**：从宿主主题变量派生表面与语义配色，修复窄栏、列表、抽屉与弹窗的纵向滚动问题。

### `v0.1.0`

- 首个公开版本：焦点 / 看板 / 列表三视图、双写门禁、零 Cron 定时调度、Git Worktree 隔离、内存演示沙箱与单文件内联 Antigravity Sidecar 运行时。

---

## 开源协议

[MITNC-1.0](./LICENSE) · 打包内联的第三方开源组件声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
