import type { TaskRecord } from '../core/types.ts'

/**
 * Keyboard shortcut helpers and input-focus guards for Agy Board review flows.
 */

export type ReviewShortcutAction = 'approve_draft' | 'toggle_focus' | 'snooze' | 'dispatch' | 'undo'

export interface UndoActionEntry {
  id: string
  labelZh: string
  labelEn: string
  plan?: { before?: string; after: TaskRecord }
  taskIds?: string[]
  undo: (displayed?: TaskRecord) => Promise<void | TaskRecord>
}

/**
 * Returns true when an event target or active element is an editable control
 * (`input`, `textarea`, `select`, or `contenteditable`), so single-key shortcuts
 * never hijack user typing.
 */
export function isEditableElement(node: EventTarget | null | undefined): boolean {
  if (!node || typeof node !== 'object') return false
  const el = node as HTMLElement
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : ''
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (el.isContentEditable) return true
  if (typeof el.getAttribute === 'function') {
    const attr = el.getAttribute('contenteditable')
    if (attr !== null && attr.toLowerCase() !== 'false') return true
    if (el.getAttribute('aria-haspopup') === 'listbox' || el.getAttribute('role') === 'listbox') {
      return true
    }
  }
  if (typeof el.closest === 'function') {
    if (el.closest('[contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="searchbox"], [role="spinbutton"]')) return true
  }
  return false
}

export interface ShortcutKeyEventLike {
  key: string
  target?: EventTarget | null
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  isComposing?: boolean
  keyCode?: number
  repeat?: boolean
}

/** An embedded board can retain its last activeElement when chat or another window has focus. */
export function boardKeyTarget(shell: HTMLElement, e: KeyboardEvent): HTMLElement | null {
  const doc = shell.ownerDocument
  const active = doc.activeElement
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229 ||
      !doc.hasFocus() || doc.hidden || !(active instanceof HTMLElement) ||
      active !== e.target || !shell.contains(active)) return null
  if (shell.querySelector('.is-dragging, [aria-roledescription="sortable"][aria-pressed="true"]')) return null
  return active
}

export function boardOverlayOpen(shell: HTMLElement): boolean {
  // Theme, date and choice popovers are portals in document.body, outside the shell.
  if (shell.ownerDocument.querySelector('.theme-studio-popover, .popover-menu-list, .dt-popover-panel')) return true
  return !!shell.querySelector(
    'dialog[open], [role="dialog"]:not(.drawer-panel), [role="listbox"], [role="menu"], ' +
    '[data-testid="ref-preview-modal"], [data-testid="new-task-modal"], .popover-backdrop',
  )
}

/** Keep undo in the board after removing the focused card. Never reclaim focus after an async request. */
export function keepBoardFocus(shell: HTMLElement | null) {
  if (shell?.ownerDocument.hasFocus() && shell.contains(shell.ownerDocument.activeElement)) {
    shell.focus({ preventScroll: true })
  }
}

/**
 * Guards against modifier chords (`Ctrl`/`Meta`/`Alt`), IME composition, and
 * active/targeted editable elements.
 */
export function shouldIgnoreBoardShortcut(e: ShortcutKeyEventLike, doc?: Document | null): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || (e.shiftKey && e.key !== '?') || e.repeat) return true
  if (e.isComposing || e.keyCode === 229) return true
  if (isEditableElement(e.target)) return true
  if (doc && isEditableElement(doc.activeElement)) return true
  return false
}

/**
 * Returns true for `Cmd+Z` / `Ctrl+Z` (without Alt/Shift) when focus is not in an editable field.
 */
export function isUndoChord(e: ShortcutKeyEventLike, doc?: Document | null): boolean {
  if (!!e.ctrlKey === !!e.metaKey || e.altKey || e.shiftKey || e.repeat) return false
  if (e.isComposing || e.keyCode === 229) return false
  if (e.key.toLowerCase() !== 'z') return false
  if (isEditableElement(e.target)) return false
  if (doc && isEditableElement(doc.activeElement)) return false
  return true
}

/**
 * Maps a single-letter review key (`A` / `F` / `S` / `D` / `Z`) to its semantic action.
 */
export function resolveReviewShortcut(key: string): ReviewShortcutAction | null {
  switch (key.toLowerCase()) {
    case 'a':
      return 'approve_draft'
    case 'f':
      return 'toggle_focus'
    case 's':
      return 'snooze'
    case 'd':
      return 'dispatch'
    case 'z':
      return 'undo'
    default:
      return null
  }
}
