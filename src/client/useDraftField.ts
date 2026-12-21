import { useLayoutEffect, useRef, useState } from 'react'

/** Follow live updates until editing starts. An unrelated snapshot should never
 * discard unsaved input or replace it with someone else's instructions. */
export function useDraftField<T extends string>(owner: string, saved: T) {
  const [draft, setDraft] = useState(saved)
  const previous = useRef({ owner, saved })
  useLayoutEffect(() => {
    const last = previous.current
    previous.current = { owner, saved }
    setDraft(current => last.owner !== owner || current === last.saved || current.trim() === saved ? saved : current)
  }, [owner, saved])
  return [draft, setDraft] as const
}

export interface TextConflict {
  latest: string
  useLatest: () => void
  keepLocal: () => void
}

/** Only advance the editing baseline while clean, or after explicit reconciliation. */
export function useTextDraft(owner: string, saved: string) {
  const [draft, setDraft] = useDraftField(owner, saved)
  const [base, setBase] = useState(saved)
  useLayoutEffect(() => {
    if (draft === saved) setBase(saved)
  }, [draft, saved])
  const conflict: TextConflict | undefined = draft !== saved && saved !== base
    ? { latest: saved, useLatest: () => setDraft(saved), keepLocal: () => setBase(saved) }
    : undefined
  return [draft, setDraft, conflict] as const
}

export function useReportDirty(dirty: boolean, report?: (value: boolean) => void) {
  useLayoutEffect(() => { report?.(dirty) }, [dirty, report])
  useLayoutEffect(() => () => report?.(false), [report])
}
