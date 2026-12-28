import { useEffect, useId, useState, type ReactNode } from 'react'
import { CalendarDays, ChevronRight, Inbox, Layers, MoonStar, type LucideIcon } from 'lucide-react'
import type { TaskRecord } from '../../core/types.ts'
import { tr, type Locale } from '../i18n.ts'
import { splitQuietPool } from '../viewFilters.ts'
import { SelectGroup, usePicking } from './CardOrganizer.tsx'
import { Fold } from './CollectionMotion.tsx'

const empty: Record<string, boolean> = {}

/** Search reveals matches even inside a collapsed group. A disclosure change
 * while filtering must not overwrite the normal view or the archive. */
export function useGroupChoices(searching?: boolean, initial: Record<string, boolean> = empty) {
  const normal = useState(initial)
  const [matches, update] = useState(empty)
  useEffect(() => { if (!searching) update(empty) }, [searching])
  return searching ? [matches, update] as const : normal
}

interface GroupProps {
  name: string
  icon: LucideIcon
  title: string
  items: TaskRecord[]
  children: ReactNode
  open: boolean
  toggle: () => void
  hint?: ReactNode
  actions?: ReactNode
  testId?: string
  today?: boolean
}

export function TaskGroup({ name, icon: Icon, title, hint, actions, items, children, open, toggle, testId, today }: GroupProps) {
  const id = useId()
  const picking = usePicking()
  const Heading = today ? 'h1' : 'h2'
  return (
    <section className="task-group" aria-label={title} data-group={name} data-testid={testId}>
      <div className="group-line">
        <Heading>
          <button type="button" className="group-toggle" aria-expanded={open} aria-controls={id} onClick={toggle}>
            <Icon size={today ? 20 : 15} aria-hidden="true" />
            <span className="group-label">{title}</span>
            {(!today || picking) && <span className="group-count">{items.length}</span>}
            {!picking && hint}
            <ChevronRight className="group-caret" size={14} aria-hidden="true" />
          </button>
        </Heading>
        {picking ? <SelectGroup items={items} /> : actions}
      </div>
      <Fold open={open} id={id}>{children}</Fold>
    </section>
  )
}

export type Pool = 'queue' | 'dated' | 'later'

/** Focus and Kanban share the same three decisions. Search reveals matching
 * groups without overwriting the user's folds in the normal view. */
export function TaskStorage({ tasks, now, locale, renderCard, primaryEmpty, searching, summary, actions }: {
  tasks: TaskRecord[]
  now: number
  locale: Locale
  renderCard: (task: TaskRecord, section: Pool) => ReactNode
  primaryEmpty?: boolean
  searching?: boolean
  summary?: ReactNode
  actions?: ReactNode
}) {
  const [folds, setFolds] = useGroupChoices(searching)
  if (!tasks.length && !summary) return null
  const pools = splitQuietPool(tasks, now)
  const groups = [
    { key: 'queue', icon: Inbox, title: tr(locale, 'quietPoolTitle'), hint: tr(locale, 'quietPoolHint') },
    { key: 'dated', icon: CalendarDays, title: tr(locale, 'datedPool'), hint: tr(locale, 'datedPoolHint') },
    { key: 'later', icon: MoonStar, title: tr(locale, 'laterPool'), hint: tr(locale, 'laterPoolHint') },
  ] as const
  const opened = folds.storage ?? !!(primaryEmpty || searching)
  return (
    <TaskGroup name="storage" icon={Layers} title={locale === 'zh' ? '任务收纳' : 'Task storage'} items={tasks}
      open={opened} toggle={() => setFolds(prev => ({ ...prev, storage: !opened }))} testId="quiet-pool-box" actions={actions}
      hint={summary ?? (!opened && <span className="group-hint">
        {groups.filter(g => pools[g.key].length).map(g => g.title).join(' · ')}
      </span>)}>
      <div className="task-storage">
        {groups.map(({ key, icon, title, hint }) => {
          const items = pools[key]
          if (!items.length) return null
          const open = folds[key] ?? (!!searching || key !== 'later')
          return (
            <TaskGroup key={key} name={key} icon={icon} title={title} items={items}
              open={open} toggle={() => setFolds(prev => ({ ...prev, [key]: !open }))}
              hint={<span className="group-hint">{hint}</span>} testId={'pool-' + key}>
              {key === 'queue' && primaryEmpty && !searching && <div className="collection-hint">{tr(locale, 'quietPoolEmptyHint')}</div>}
              <div className="task-stack">{items.map(task => renderCard(task, key))}</div>
            </TaskGroup>
          )
        })}
      </div>
    </TaskGroup>
  )
}
