import { VISUAL_CHECKS } from '../../core/research.ts'
import type { SubgoalRecord } from '../../core/types.ts'
import type { Locale } from '../i18n.ts'

const labels = {
  zh: ['遮挡', '字号', '单位', '图例', '图文一致'],
  en: ['Occlusion', 'Type size', 'Units', 'Legend', 'Consistency'],
}

export function ResearchEvidence({ step, locale }: { step: SubgoalRecord; locale: Locale }) {
  const zh = locale === 'zh'
  const receipt = step.lastGateReceipt
  const ledger = step.reviewLedger
  const open = ledger?.items.filter((item) => !item.resolved).length ?? 0
  if (!ledger?.items.length && !receipt?.figures?.length) return null
  return <div className="research-evidence" data-testid="research-evidence">
    {receipt?.figures?.map((figure, index) => {
      const observations = receipt.visualChecks?.find((c) => c.index === index)
      return <details key={figure.path}>
        <summary>
          {figure.path} · {figure.width} × {figure.height} px · {figure.viewedAt === undefined
            ? (zh ? '尚未取图' : 'Not retrieved')
            : (zh ? '复核会话已取图' : 'Retrieved for review')}
        </summary>
        {observations && <dl>{VISUAL_CHECKS.map((key, i) => (
          <div key={key}><dt>{labels[locale][i]}</dt><dd>{observations[key]}</dd></div>
        ))}</dl>}
      </details>
    })}
    {ledger && ledger.items.length > 0 && <details open={open > 0} data-testid="research-ledger">
      <summary>{zh ? '审稿问题' : 'Review issues'} · {zh ? '未解决 ' : 'Open '}{open}/{ledger.items.length}</summary>
      {ledger.stalled >= 2 && <div className="text-warn">
        {zh ? '连续两轮未解决问题，请换一种方法再试。' : 'Two rounds without resolving issues. Try a different approach.'}
      </div>}
      {ledger.items.map((issue) => <div className="research-issue" key={issue.id}>
        <b className={issue.resolved ? undefined : 'text-warn'}>
          {issue.id} · {issue.resolved
            ? (zh ? '第 ' + issue.resolved + ' 轮解决' : 'Resolved in round ' + issue.resolved)
            : (zh ? '待处理' : 'Open')}
        </b>
        <div>{issue.text}</div>
        {issue.evidence && <small>{issue.evidence}</small>}
      </div>)}
    </details>}
  </div>
}
