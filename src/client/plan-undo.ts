import type { TaskRecord } from '../core/types.ts'
import { boardApi } from './api.ts'
import type { UndoActionEntry } from './shortcuts.ts'

export function undoPlanChange(
  before: TaskRecord,
  after: TaskRecord,
  restore: (displayed: TaskRecord) => Promise<{ task: TaskRecord }>,
): Pick<UndoActionEntry, 'plan' | 'undo'> {
  return {
    plan: { before: before.planReceipt, after },
    undo: async (displayed = after) => (await restore(displayed)).task,
  }
}

/** Undo only the cards actually archived by this click. Never relaunch sessions. */
export function undoArchive(archived: TaskRecord[]): UndoActionEntry {
  const taskIds = archived.map(t => t.id)
  const planReceipts = Object.fromEntries(archived.map(t => [t.id, t.planReceipt]))
  return {
    id: `archive-${Date.now()}-${taskIds[0]}`,
    labelZh: '归档卡片',
    labelEn: 'Archive cards',
    taskIds,
    undo: async () => {
      await boardApi.batchTasks({ action: 'unarchive', taskIds, planReceipts })
    },
  }
}

export function undoPhase(before: TaskRecord, after: TaskRecord) {
  return undoPlanChange(before, after, displayed => boardApi.transitionTask(before.id, before.phase, {
    subPhase: before.subPhase,
    blockedReason: before.blockedReason ?? null,
  }, displayed))
}

/** Restoring the previous phase produces a fresh receipt. Carry it to the preceding
 * local edit only when the two writes actually touched the same version of this card. */
export function linkPreviousUndo(stack: UndoActionEntry[], undone: UndoActionEntry, restored: TaskRecord): UndoActionEntry[] {
  if (!undone.plan?.before || restored.id !== undone.plan.after.id || !restored.planReceipt) return stack
  for (let i = stack.length - 1; i >= 0; i--) {
    const previous = stack[i]
    const plan = previous.plan
    if (!plan || plan.after.id !== restored.id) continue
    if (plan.after.planReceipt !== undone.plan.before ||
        plan.after.phase !== restored.phase || plan.after.subPhase !== restored.subPhase) break
    const result = stack.slice()
    result[i] = { ...previous, plan: { ...plan, after: restored } }
    return result
  }
  return stack
}
