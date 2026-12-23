import { startTransition, useOptimistic } from 'react'
import { DndContext, KeyboardSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from '@dnd-kit/sortable'
import {
  Activity, Bell, CheckCircle2, EyeOff, MessageCircleMore, RotateCcw, Target,
} from 'lucide-react'
import { applyCardOrder, mergeCardOrder } from '../../core/card-order.ts'
import type { TaskPermission, TaskRecord } from '../../core/types.ts'
import { CardPointerSensor, focusDragBounds, focusRowCollision, useCardDrop } from '../card-drop.ts'
import { tr, type Locale } from '../i18n.ts'
import { nextAttentionAt, partitionFocusTasks, timelinePosition } from '../viewFilters.ts'
import { ReturnToQueue, usePicking, useSelectionScope } from './CardOrganizer.tsx'
import { LandingSlot } from './CollectionMotion.tsx'
import { SortableTaskCard, TaskCard } from './TaskCard.tsx'
import { TaskGroup, TaskStorage, useGroupChoices } from './TaskGroup.tsx'
import type { TaskSection } from './task-facts.ts'

interface FocusViewProps {
  selectedTaskId?: string | null
  searching?: boolean
  tasks: TaskRecord[]
  locale: Locale
  sessionDefaultPermission: TaskPermission
  now: number
  showWorkspaceTag: boolean
  currentConversationTaskIds?: ReadonlySet<string>
  onOpenTask: (taskId: string) => void
  onFilterWorkspace: (wsKey: string) => void
  onToggleManualComplete: (task: TaskRecord) => void
  onToggleIgnore: (taskId: string, ignore: boolean) => void
  onTogglePin: (taskId: string, pin: boolean) => void
  onSnoozeTask?: (taskId: string, snoozeUntil: number | null) => void
  onJump: (conversationId: string, options?: { split?: 'right' }) => void
  onJumpTask?: (taskId: string, conversationId: string, options?: { split?: 'right' }) => void
  onConfirmPermission: (taskId: string) => void
  onApproveAndClose: (taskId: string) => void
  onApproveDraft?: (task: TaskRecord) => void
  onAcceptScheduleCycle?: (taskId: string) => void
  manualOrder?: string[]
  onReorderTodo?: (orderedIds: string[], reset?: boolean) => void | Promise<void>
}

export function FocusView(props: FocusViewProps) {
  const {
    tasks, locale, now, selectedTaskId, searching, manualOrder, onReorderTodo,
    currentConversationTaskIds, onOpenTask, onToggleIgnore,
  } = props
  const zh = locale === 'zh'
  const [folds, setFolds] = useGroupChoices(searching)
  const picking = usePicking()

  const { captureRelease, reorder } = useCardDrop()
  const todoSensors = useSensors(
    useSensor(CardPointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const { needsYou, inProgress, todayTodos, attention, todayClosed, quietPool, ignored } = partitionFocusTasks(tasks, now)
  const primaryEmpty = !needsYou.length && !inProgress.length && !todayTodos.length && !attention.length
  const [displayOrder, previewOrder] = useOptimistic(manualOrder, (prior, ids: string[]) =>
    mergeCardOrder(prior ?? [], ids))
  const byTime = (a: TaskRecord, b: TaskRecord) =>
    (nextAttentionAt(a, now) ?? Infinity) - (nextAttentionAt(b, now) ?? Infinity)
  const today = applyCardOrder(todayTodos.sort(byTime), displayOrder)
  const reminders = applyCardOrder(attention.sort(byTime), displayOrder)
  useSelectionScope([...today, ...needsYou, ...reminders, ...inProgress, ...todayClosed, ...quietPool, ...ignored])
  const line = !picking && !searching && timelinePosition(today, now)
  const date = new Date(now)
  const todayLabel = date.toLocaleDateString(zh ? 'zh-CN' : 'en-US', { month: zh ? 'long' : 'short', day: 'numeric', weekday: 'long' })
  const clock = date.toTimeString().slice(0, 5)
  const paused = inProgress.filter(t => t.phase === 'on_hold').length
  const open = (name: TaskSection, initial: boolean) => {
    const expanded = folds[name] ?? (!!searching || initial)
    return { open: expanded, toggle: () => setFolds(prev => ({ ...prev, [name]: !expanded })) }
  }
  const todayFold = open('today', true)

  const renderCard = (task: TaskRecord, section: TaskSection) => {
    const utilities = section === 'ignored' ? (
      <button type="button" className="btn btn-xs" onClick={() => onToggleIgnore(task.id, false)}>{tr(locale, 'recover')}</button>
    ) : section === 'later' ? <ReturnToQueue task={task} /> : null
    const cardProps = {
      task, section, locale, now, utilities, surface: 'focus' as const, selected: selectedTaskId === task.id,
      isCurrentConversation: currentConversationTaskIds?.has(task.id), sessionDefaultPermission: props.sessionDefaultPermission,
      showWorkspaceTag: props.showWorkspaceTag, onFilterWorkspace: props.onFilterWorkspace, onTogglePin: props.onTogglePin,
      onOpen: onOpenTask, onToggleManualComplete: props.onToggleManualComplete, onApproveDraft: props.onApproveDraft,
      onJump: props.onJump, onJumpTask: props.onJumpTask, onConfirmPermission: props.onConfirmPermission,
      onApproveAndClose: props.onApproveAndClose, onAcceptScheduleCycle: props.onAcceptScheduleCycle,
    }
    return section === 'today' || section === 'attention' ? (
      <SortableTaskCard key={task.id} {...cardProps} disabled={!onReorderTodo || (section === 'today' ? today : reminders).length < 2 || searching}
        timeEdge={section === 'today' && line && line.id === task.id ? line.edge : undefined} />
    ) : <TaskCard key={task.id} {...cardProps} />
  }
  const handleTodoDragEnd = (event: DragEndEvent, items: TaskRecord[]) => {
    if (picking || !onReorderTodo) return
    const next = reorder(items, event)
    if (!next) return
    startTransition(async () => {
      previewOrder(next)
      await onReorderTodo(next)
    })
  }

  const resetOrder = (items: TaskRecord[]) => !searching && !!onReorderTodo && items.some(t => displayOrder?.includes(t.id)) && (
    <button type="button" className="collection-reset" title={tr(locale, 'resetManualOrder')}
      onClick={() => onReorderTodo(items.map(t => t.id), true)}>
      <RotateCcw size={12} />{zh ? '按时间排' : 'Sort by time'}
    </button>
  )
  const renderTimeline = (items: TaskRecord[], section: 'today' | 'attention') => (
    <DndContext sensors={todoSensors} modifiers={focusDragBounds} collisionDetection={focusRowCollision}
      onDragEnd={event => handleTodoDragEnd(event, items)}>
      <SortableContext items={items.map(t => t.id)} strategy={verticalListSortingStrategy}>
        <div className="task-stack" data-testid={'focus-' + section + '-list'}>
          {items.map(task => renderCard(task, section))}
          <LandingSlot items={items} />
        </div>
      </SortableContext>
    </DndContext>
  )
  const attentionFold = open('attention', true)

  return (
    <div className="collection-scroll focus-scroll" onPointerUpCapture={captureRelease} data-testid="focus-view">
      <div className="agenda">
        <TaskGroup name="today" today icon={Target} title={tr(locale, 'todayFocus')} items={today} {...todayFold}
          hint={<>
            <span className="group-date">{todayLabel}</span>
            {todayFold.open && line && <span className="group-clock"><i />{zh ? '现在' : 'Now'} {clock}</span>}
          </>}
          actions={todayFold.open && resetOrder(today)}>
          {!today.length ? <div className="collection-hint">{zh
            ? '从任务的「更多」菜单加入今日，安排今天要做的事。'
            : 'Use the More menu on a task to add it to Today.'}</div> : renderTimeline(today, 'today')}
        </TaskGroup>

        {!!needsYou.length && <TaskGroup name="waiting" items={needsYou} icon={MessageCircleMore}
          title={zh ? '等你处理' : 'Waiting for you'} {...open('waiting', !today.length)}>
          <div className="task-stack">{needsYou.map(t => renderCard(t, 'waiting'))}</div>
        </TaskGroup>}
        {!!attention.length && <TaskGroup name="attention" items={attention} icon={Bell}
          title={zh ? '提醒与截止' : 'Reminders & deadlines'} {...attentionFold} actions={attentionFold.open && resetOrder(reminders)}>
          {renderTimeline(reminders, 'attention')}
        </TaskGroup>}
        {!!inProgress.length && <TaskGroup name="progress" items={inProgress} icon={Activity}
          title={zh ? '执行进度' : 'Execution'} {...open('progress', !today.length)}
          hint={paused > 0 && <span className="group-hint">{zh ? paused + ' 项暂停' : paused + ' paused'}</span>}>
          <div className="task-stack">{inProgress.map(t => renderCard(t, 'progress'))}</div>
        </TaskGroup>}
        {!!todayClosed.length && <TaskGroup name="closed" items={todayClosed} icon={CheckCircle2}
          title={zh ? '今日已完成' : 'Completed today'} {...open('closed', false)}>
          <div className="task-stack">{todayClosed.map(t => renderCard(t, 'closed'))}</div>
        </TaskGroup>}
        <TaskStorage tasks={quietPool} now={now} locale={locale}
          renderCard={renderCard} primaryEmpty={primaryEmpty} searching={searching} />
        {!!ignored.length && <TaskGroup name="ignored" testId="ignored-box" items={ignored} icon={EyeOff}
          title={tr(locale, 'ignoredSection')} {...open('ignored', false)}>
          <div className="task-stack">{ignored.map(t => renderCard(t, 'ignored'))}</div>
        </TaskGroup>}
      </div>
    </div>
  )
}
