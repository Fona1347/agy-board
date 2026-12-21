import type { TaskTextField } from '../../core/types.ts'
import type { TextConflict } from '../useDraftField.ts'

interface Props {
  field: TaskTextField
  conflict?: TextConflict
  busy: boolean
  locale: 'en' | 'zh'
}

/** The draft stays editable. Neither choice submits a change. */
export function DraftConflict({ field, conflict, busy, locale }: Props) {
  if (!conflict) return null
  const zh = locale === 'zh'
  return <div className="text-conflict" role="alert" data-testid={'text-conflict-' + field}>
    <strong>{zh ? '其他窗口已更改这段文字。最新内容如下' : 'Another window saved this version'}</strong>
    <div className="text-conflict-latest" tabIndex={0}>{conflict.latest || (zh ? '（空）' : '(empty)')}</div>
    <div className="row-wrap">
      <button type="button" className="btn btn-xs" disabled={busy} data-action="use-latest" onClick={conflict.useLatest}>
        {zh ? '采用最新内容' : 'Use latest'}
      </button>
      <button type="button" className="btn btn-xs" disabled={busy} data-action="keep-local" onClick={conflict.keepLocal}>
        {zh ? '保留我的编辑，稍后保存' : 'Keep my edit for now'}
      </button>
    </div>
  </div>
}
