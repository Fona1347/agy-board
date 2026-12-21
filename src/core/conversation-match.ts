/**
 * Pure, deterministic matching between an active Antigravity conversation
 * (and optional parent/root lineage) and Agy Board tasks.
 */
import type { ConversationTaskMatch, TaskPhase, TaskRecord } from './types.ts'

const PHASE_PRIORITY: Record<TaskPhase, number> = {
  active: 0,
  needs_you: 1,
  on_hold: 2,
  todo: 3,
  closed: 4,
}

const WORKING_ROLES = new Set(['primary', 'worker', 'reviewer'])

interface CandidateRank {
  match: ConversationTaskMatch
  tier: number // 0 = direct working, 1 = lineage working, 2 = origin/reference
  archivedRank: number // 0 = active, 1 = archived
  phaseRank: number
  recency: number
}

function findDirectWorkingRecency(task: TaskRecord, conversationId: string): number | null {
  let best = -1
  let matched = false
  for (const link of task.conversations) {
    if (link.conversationId === conversationId && WORKING_ROLES.has(link.role)) {
      matched = true
      if (link.linkedAt > best) best = link.linkedAt
    }
  }
  for (const ex of task.executions) {
    if (ex.conversationId === conversationId) {
      matched = true
      const ts = ex.endedAt ?? ex.startedAt
      if (ts > best) best = ts
    }
  }
  return matched ? Math.max(best, task.updatedAt || task.createdAt || 0) : null
}

function findOriginRecency(task: TaskRecord, conversationIds: readonly string[]): { matchedId: string; recency: number } | null {
  for (const cid of conversationIds) {
    let matched = task.originConversationId === cid
    let best = matched ? (task.updatedAt || task.createdAt || 0) : -1
    for (const link of task.conversations) {
      if (link.conversationId === cid) {
        matched = true
        if (link.linkedAt > best) best = link.linkedAt
      }
    }
    if (matched) {
      return { matchedId: cid, recency: Math.max(best, task.updatedAt || task.createdAt || 0) }
    }
  }
  return null
}

/**
 * Rank all tasks linked to `conversationId` (or any ancestor in `ancestorConversationIds`).
 * Priority order:
 *  1. Direct working session (`primary` / `worker` / `reviewer` link or `executions` entry)
 *  2. Lineage working session (parent/ancestor conversation of a subagent or `/btw` branch)
 *  3. Origin / reference link (`originConversationId` or `origin` / `reference` role)
 * Within each tier: non-archived > phase (`active` > `needs_you` > `on_hold` > `todo` > `closed`) > recency.
 */
export function matchTasksForConversation(
  tasks: readonly TaskRecord[],
  conversationId: string,
  ancestorConversationIds: readonly string[] = [],
): ConversationTaskMatch[] {
  const cleanDirect = conversationId.trim()
  if (!cleanDirect) return []

  const cleanAncestors: string[] = []
  const seen = new Set<string>([cleanDirect])
  for (const raw of ancestorConversationIds) {
    const cid = raw?.trim()
    if (!cid || seen.has(cid)) continue
    seen.add(cid)
    cleanAncestors.push(cid)
  }

  const ranked: CandidateRank[] = []

  for (const task of tasks) {
    const archivedRank = task.archivedAt !== undefined ? 1 : 0
    const phaseRank = PHASE_PRIORITY[task.phase] ?? 9

    const directRecency = findDirectWorkingRecency(task, cleanDirect)
    if (directRecency !== null) {
      ranked.push({
        match: {
          taskId: task.id,
          kind: 'working',
          matchedConversationId: cleanDirect,
        },
        tier: 0,
        archivedRank,
        phaseRank,
        recency: directRecency,
      })
      continue
    }

    let lineageHit: { cid: string; recency: number } | null = null
    for (const anc of cleanAncestors) {
      const rec = findDirectWorkingRecency(task, anc)
      if (rec !== null) {
        lineageHit = { cid: anc, recency: rec }
        break
      }
    }
    if (lineageHit) {
      ranked.push({
        match: {
          taskId: task.id,
          kind: 'lineage',
          matchedConversationId: lineageHit.cid,
        },
        tier: 1,
        archivedRank,
        phaseRank,
        recency: lineageHit.recency,
      })
      continue
    }

    const originHit = findOriginRecency(task, [cleanDirect, ...cleanAncestors])
    if (originHit) {
      ranked.push({
        match: {
          taskId: task.id,
          kind: 'origin',
          matchedConversationId: originHit.matchedId,
        },
        tier: 2,
        archivedRank,
        phaseRank,
        recency: originHit.recency,
      })
    }
  }

  ranked.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier
    if (a.archivedRank !== b.archivedRank) return a.archivedRank - b.archivedRank
    if (a.phaseRank !== b.phaseRank) return a.phaseRank - b.phaseRank
    return b.recency - a.recency
  })

  return ranked.map((r) => r.match)
}

/**
 * Only direct/lineage working conversations auto-open the task detail view on Aux Pane mount.
 * Pure `origin` / `reference` links surface via a non-intrusive Current Session banner instead,
 * preventing daily brainstorming chats that drafted multiple todos from hijacking the board.
 */
export function shouldAutoOpenConversationMatch(match: ConversationTaskMatch | undefined): boolean {
  return Boolean(match && (match.kind === 'working' || match.kind === 'lineage'))
}
