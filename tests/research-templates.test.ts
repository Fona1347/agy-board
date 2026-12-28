import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildAdversarialReviewPrompt, buildDispatchPrompt, RESEARCH_TAGS, type ResearchRequest, type TaskRecord } from '../src/core/index.ts'
import { builtinTemplates } from '../src/core/research-templates.ts'
import { buildBoardApiRoutes } from '../src/entry/router.ts'
import { BoardDatabase, BoardService } from '../src/host/index.ts'
import { createRunnerFixture } from './runner-fixture.ts'

function project(index = 1): ResearchRequest {
  return {
    title: 'Compare trial counts', locale: 'en', template: builtinTemplates('en')[index], group: false,
    workspaceIds: ['fixture'], claim: 'Compare paired counts', baseline: 'Reference run', constraints: 'Use all rows',
    inputs: [{ path: 'trial.csv', units: 'items' }],
  }
}

describe('Native research templates', () => {
  let fx: ReturnType<typeof createRunnerFixture>
  beforeEach(() => { fx = createRunnerFixture() })
  afterEach(async () => { await fx.cleanup() })
  const route = (suffix: string, data: Record<string, unknown>) =>
    buildBoardApiRoutes(fx.service).find((r) => r.path === '/api/research/' + suffix)!.handler(data)
  const approve = (id: string) => fx.service.transitionPhase(id, 'todo', { subPhase: 'ready' })

  it('loads all three localized defaults, persists edits across windows, detects stale writes and restores defaults', () => {
    const catalog = fx.service.getResearchTemplates('zh')
    expect(catalog.items).toHaveLength(3)
    expect(catalog.items[2].stages.map((s) => s.role)).toEqual(['baseline', 'analysis', 'appointment', 'figure', 'writing'])
    expect(catalog.items[0].name).not.toEqual(fx.service.getResearchTemplates('en').items[0].name)
    const edit = { ...catalog.items[0], name: '改过的预设', tags: [...RESEARCH_TAGS] }
    const { template } = route('template/save', { template: edit }) as { template: typeof edit }
    expect(template.revision).toBe(1)
    expect(() => fx.service.saveTemplate(edit)).toThrow(/template-changed/)
    const db = new BoardDatabase(fx.paths.dbPath, { recoverOrphans: false })
    try {
      const peer = new BoardService(db, fx.paths)
      expect(peer.getResearchTemplates('en').items[0]).toMatchObject({ name: edit.name, tags: [...RESEARCH_TAGS] })
      peer.changeTemplate({ id: template.id, restore: false, revision: 1 })
      const removed = fx.service.getResearchTemplates('zh')
      expect(removed.items).toHaveLength(2)
      expect(removed.deletedRevisions?.[template.id]).toBe(2)
      expect(() => fx.service.saveTemplate(template)).toThrow(/template-changed/)
      route('template/change', { id: template.id, revision: removed.deletedRevisions?.[template.id], restore: true })
      expect(peer.getResearchTemplates('zh')).toEqual({
        ...catalog, items: catalog.items.map(t => t.id === template.id ? { ...t, revision: 3 } : t),
      })
      expect(peer.getResearchTemplates('en').items[0].name).toBe(builtinTemplates('en')[0].name)
    } finally { db.close() }
  })

  it.each(['zh', 'en'] as const)('rejects stale saves, deletes and restores across multiple %s preset resets', locale => {
    const { service } = fx
    const original = service.getResearchTemplates(locale).items[1]
    const { id } = original
    const read = () => service.getResearchTemplates(locale).items.find(t => t.id === id)!
    const change = (revision: number, restore: boolean) => service.changeTemplate({ id, revision, restore })
    const earlier = service.saveTemplate({ ...original, name: 'Earlier' })
    change(earlier.revision, false)
    const removed = service.getResearchTemplates(locale).deletedRevisions![id]
    change(removed, true)
    expect(read().name).toBe(original.name)
    const current = service.saveTemplate({ ...read(), name: 'Current' })
    const version = fx.db.getRevision()
    expect(() => service.saveTemplate(earlier)).toThrow(/template-changed/)
    expect(() => change(earlier.revision, false)).toThrow(/template-changed/)
    expect(fx.db.getRevision()).toBe(version)
    expect(read()).toEqual(current)
    change(current.revision, false)
    expect(() => change(removed, true)).toThrow(/template-changed/)
    change(service.getResearchTemplates(locale).deletedRevisions![id], true)
    expect(() => service.saveTemplate(original)).toThrow(/template-changed/)
    expect(read().name).toBe(original.name)
    expect(read().revision).toBeGreaterThan(current.revision)
  })

  it('preserves old deleted presets until explicitly restored, and ignores damaged override values', () => {
    const { db, service } = fx
    const [original, other] = builtinTemplates('en')
    const insert = db.db.prepare('INSERT INTO board_meta(key, value) VALUES(?,?)')
    insert.run('research-template/' + original.id, 'deleted')
    insert.run('research-template/' + other.id, '{bad')
    expect(service.getResearchTemplates('en')).toMatchObject({
      deleted: [original.id], deletedRevisions: { [original.id]: 0 },
    })
    service.changeTemplate({ id: original.id, revision: 0, restore: true })
    expect(() => service.saveTemplate({ ...original, revision: 1 })).toThrow(/template-changed/)
    const restored = service.getResearchTemplates('en')
    expect(restored.deleted).toEqual([])
    expect(restored.items.map(t => t.name)).toEqual(builtinTemplates('en').map(t => t.name))
  })

  it.each(['zh', 'en'] as const)('learns canonical %s guards from the parent and all workspaces without copying the notes', locale => {
    const { root, service, get } = fx
    const alt = join(root, 'second')
    mkdirSync(alt)
    const ws = service.registerCustomWorkspace({ rootPath: alt, name: 'Validation' })
    const parent = service.instantiateResearch({ ...project(), group: true, workspaceIds: ['fixture', ws.id] })
    const ids = [parent.id, ...parent.researchBranches!.map(b => b.id)]
    const notes = ['PrivateA units', 'PrivateB sample', 'PrivateC privacy legend units']
    ids.forEach((id, i) => service.updateTask(id, { userNotes: notes[i] }))
    const before = ids.map(get)
    const saved = service.saveTaskAsTemplate(parent.id, locale)
    expect(saved.guards).toHaveLength(4)
    expect(saved.guards.join()).toMatch(locale === 'zh' ? /脱敏/ : /identifying details/)
    expect(saved.guards.join()).toMatch(locale === 'zh' ? /图例/ : /legends/)
    expect(saved.stages).toHaveLength(3)
    expect(JSON.stringify(saved)).not.toMatch(/Private|Validation|trial\.csv|userNotes/)
    expect(ids.map(get)).toEqual(before)
  })

  it('compiles each preset to exactly one editable relay draft, with manual confirmation and separate output folders', async () => {
    for (let i = 0; i < 3; i++) {
      const input = project(i)
      const { task } = route('instantiate', { ...input }) as { task: TaskRecord }
      expect(task).toMatchObject({ taskKind: 'relay', phase: 'todo', subPhase: 'draft', runnerMode: 'goal_continuous' })
      expect(task.approvedAt).toBeUndefined()
      await expect(fx.service.dispatchTask(task.id)).rejects.toThrow(/draft-not-approved/)
      expect(task.subgoals.map((s) => s.research?.role)).toEqual(input.template.stages.map((s) => s.role))
      for (const [j, s] of task.subgoals.entries()) {
        expect(s.dependencies).toEqual(j ? [task.subgoals[j - 1].id] : [])
        expect(s.detail).not.toContain('{{')
        if (s.assignee === 'human') expect(s).toMatchObject({ gateMode: 'manual', reminderTime: '09:00' })
        else expect(s.sandboxDir).toBe('runs/' + task.research?.runId + '/' + s.id)
      }
      expect(task.subgoals.slice(-2).map((s) => s.gateMode)).toEqual(['review', 'review'])
      expect(existsSync(join(fx.workspace, 'runs'))).toBe(false)
    }
    expect(fx.db.listTasks()).toHaveLength(3)
    expect(fx.launches).toEqual([])
  })

  it('adds, moves and removes a human appointment without detaching the following stage', () => {
    const task = fx.service.instantiateResearch(project())
    const next = fx.service.addSubgoal(task.id, { title: 'Appointment', assignee: 'human', reminderTime: '15:00' })
    const id = next.subgoals.at(-1)!.id
    const moved = fx.service.reorderSubgoals(task.id, ['s1', id, 's2', 's3'])
    expect(moved.subgoals[1]).toMatchObject({ dependencies: ['s1'], reminderTime: '15:00', research: { role: 'appointment' } })
    expect(moved.subgoals[2].dependencies).toEqual([id])
    const converted = fx.service.updateSubgoal(task.id, id, { assignee: 'agent' })
    expect(converted.subgoals[1]).toMatchObject({ assignee: 'agent', gateMode: 'auto', sandboxDir: expect.stringMatching(/^runs\//) })
    expect(converted.subgoals[1].reminderTime).toBeUndefined()
    const removed = fx.service.deleteSubgoal(task.id, id)
    expect(removed.subgoals[1].dependencies).toEqual(['s1'])
    const extra = fx.service.addSubgoal(task.id, { title: 'Appendix' }).subgoals.at(-1)!
    expect(extra.sandboxDir).toMatch(/^runs\//)
    expect(extra.dependencies).toEqual(['s3'])
  })

  it('preserves independent research stages when adding, moving and deleting an appointment', () => {
    const task = fx.service.instantiateResearch(project())
    fx.service.updateSubgoal(task.id, 's2', { dependencies: [] })
    const added = fx.service.addSubgoal(task.id, { title: 'Appointment', assignee: 'human' })
    const id = added.subgoals.at(-1)!.id
    const dependencies = (plan: TaskRecord) => plan.subgoals.map(s => [s.id, s.dependencies])
    expect(dependencies(added)).toEqual([['s1', []], ['s2', []], ['s3', ['s2']], [id, []]])

    const moved = fx.service.reorderSubgoals(task.id, ['s1', id, 's2', 's3'])
    expect(dependencies(moved)).toEqual([['s1', []], [id, []], ['s2', []], ['s3', ['s2']]])
    const removed = fx.service.deleteSubgoal(task.id, id)
    expect(dependencies(removed)).toEqual([['s1', []], ['s2', []], ['s3', ['s2']]])
  })

  it('only schedules an offline appointment on handoff and cancels it when it is finished early', async () => {
    const input = project(2)
    const task = fx.service.instantiateResearch(input)
    fx.service.reorderSubgoals(task.id, ['s3', 's1', 's2', 's4', 's5'])
    writeFileSync(join(fx.workspace, 'trial.csv'), 'count\n3\n')
    const draft = fx.service.updateSubgoal(task.id, 's3', { reminderTime: '16:30' })
    expect(draft.schedule).toBeUndefined()
    await expect(fx.service.updateSubgoalAndHandoff(task.id, 's3', { status: 'done' })).rejects.toThrow(/draft-not-approved/)
    const handoff = approve(task.id)
    expect(handoff.subPhase).toBe('human_turn')
    expect(handoff.schedule).toMatchObject({ enabled: true, action: 'remind', atHour: 16, atMinute: 30 })
    fx.asCaller('source')
    expect((await fx.call('board_subgoal_update', { taskId: task.id, subgoalId: 's3', status: 'done' })).ok).toBe(false)
    expect(fx.launches).toHaveLength(0)
    await fx.service.updateSubgoalAndHandoff(task.id, 's3', { status: 'done' })
    expect(fx.get(task.id).schedule?.enabled).toBe(false)
    expect(fx.get(task.id).reminderAt).toBeUndefined()
    await fx.service.drainBatons()
    expect(fx.launches).toHaveLength(1)
    expect(fx.get(task.id).executions[0].subgoalId).toBe('s1')
  })

  it('keeps review-only outputs and step directories bound to the approved plan', () => {
    const task = fx.service.instantiateResearch(project())
    expect(() => fx.service.updateSubgoal(task.id, 's2', { gateMode: 'auto' })).toThrow(/research-review/)
    expect(() => fx.service.updateSubgoal(task.id, 's3', { expectedRefs: [] })).toThrow(/research-review/)
    expect(() => fx.service.updateSubgoal(task.id, 's2', { sandboxDir: task.subgoals[0].sandboxDir })).toThrow(/research-isolation/)
    const current = fx.get(task.id)
    expect(current.subgoals[1].gateMode).toBe('review')
    expect(current.subgoals[1].sandboxDir).toEqual(task.subgoals[1].sandboxDir)
  })

  it('rolls back a bad branch and aggregates references from distinct workspaces without executing or copying files', () => {
    const input = { ...project(), group: true }
    const revision = fx.db.getRevision()
    expect(() => fx.service.instantiateResearch({ ...input, workspaceIds: ['fixture', 'missing'] })).toThrow(/workspace-not-found/)
    expect(fx.db.getRevision()).toBe(revision)
    expect(fx.db.listTasks()).toHaveLength(0)
    const alt = join(fx.root, 'second')
    mkdirSync(alt)
    const ws = fx.service.registerCustomWorkspace({ rootPath: alt, name: 'Validation' })
    const parent = fx.service.instantiateResearch({ ...input, workspaceIds: ['fixture', ws.id] })
    expect(parent.researchBranches).toHaveLength(2)
    expect(parent.taskKind).toBe('human')
    const branches = parent.researchBranches!.map((b) => fx.get(b.id))
    expect(branches.map((b) => b.workspaceId)).toEqual(['fixture', ws.id])
    expect(new Set(branches.map((b) => b.research!.runId)).size).toBe(2)
    for (const [i, b] of branches.entries()) {
      expect(b).toMatchObject({ taskKind: 'relay', parentTaskId: parent.id, subPhase: 'draft' })
      fx.service.addTaskRef(b.id, { kind: 'file', target: 'outputs/' + i + '.csv' })
      fx.service.addTaskRef(b.id, { kind: 'command', target: 'do not share this command' })
    }
    const projection = readFileSync(join(fx.root, 'taskspace', parent.id + '.md'), 'utf8')
    expect(projection).toContain('outputs/0.csv')
    expect(projection).toContain('outputs/1.csv')
    expect(projection).not.toContain('do not share')
    expect(() => fx.service.transitionPhase(parent.id, 'closed', { subPhase: 'done' })).toThrow(/required-subgoals-open/)
    expect(fx.launches).toEqual([])
    expect(fx.service.saveTaskAsTemplate(parent.id, 'en').stages).toHaveLength(3)
  })

  it('sends a bounded handoff and verified references instead of old chat or previous output text', async () => {
    const task = fx.service.instantiateResearch(project())
    fx.service.addTaskComment(task.id, { bodyMd: 'Long private comment'.repeat(300) })
    fx.service.linkConversation(task.id, { conversationId: 'source', role: 'origin', summary: 'Long private summary'.repeat(300), includeInHandoff: true })
    fx.service.updateTask(task.id, { prompt: 'Long private prompt'.repeat(300) })
    const current = approve(task.id)
    const first = current.subgoals[0]
    for (const prompt of [buildDispatchPrompt(current), buildAdversarialReviewPrompt(current)]) {
      expect(prompt).toContain('Reference run')
      expect(prompt).toContain('trial.csv · items')
      expect(prompt).toContain('Use all rows')
      expect(prompt).not.toContain('Long private')
      expect(prompt.length).toBeLessThan(4000)
    }
    writeFileSync(join(fx.workspace, 'trial.csv'), 'count\n3\n')
    const worker = await fx.service.dispatchTask(task.id)
    expect(fx.launches[0].prompt).not.toContain('Long private')
    const output = join(fx.workspace, first.sandboxDir!, 'summary.csv')
    writeFileSync(output, 'count\n3\n')
    fx.asCaller(worker.conversationId)
    const done = await fx.call('board_subgoal_update', { taskId: task.id, subgoalId: first.id, status: 'done' })
    expect(done.ok).toBe(true)
    fx.stop(worker.conversationId)
    await fx.service.drainBatons()
    const ref = first.sandboxDir + '/summary.csv'
    expect(fx.get(task.id).refs.some((r) => r.target === ref)).toBe(true)
    expect(fx.launches.at(-1)!.prompt).toContain(ref)
    expect(fx.launches.at(-1)!.prompt).not.toContain('Long private')
    expect(fx.get(task.id).executions.at(-1)?.contractSnapshot?.handoffConclusions).toBeUndefined()
  })

  it('creates reusable slots and generic checks without storing source strings or changing notes', () => {
    const notes = 'CaseToken · 不要遗漏单位和图例，确保脱敏'
    const task = fx.service.createTask({ title: 'CaseToken', userNotes: notes, workspaceId: 'fixture',
      subgoals: [{ title: 'CaseToken draw plot', detail: 'CaseToken secret', expectedRefs: ['CaseToken.png'], verifyCmd: 'echo CaseToken' }] })
    const saved = fx.service.saveTaskAsTemplate(task.id, 'zh')
    expect(saved.stages[0].role).toBe('figure')
    expect(saved.guards.join()).toMatch(/单位/)
    expect(saved.guards.join()).toMatch(/图例/)
    expect(saved.guards.join()).toMatch(/脱敏/)
    expect(JSON.stringify(saved)).toContain('{{claim}}')
    expect(JSON.stringify(saved)).not.toMatch(/CaseToken|verifyCmd|userNotes/)
    expect(fx.get(task.id).userNotes).toBe(notes)
    expect(fx.get(task.id).updatedAt).toBe(task.updatedAt)
    expect(fx.service.getResearchTemplates('zh').items).toHaveLength(4)
    fx.service.changeTemplate({ id: saved.id, revision: saved.revision, restore: false })
    expect(fx.service.getResearchTemplates('zh').items).toHaveLength(3)
  })

  it('rejects invalid paths, arbitrary commands, missing figures and duplicate workspaces before creating cards', () => {
    const input = project()
    for (const file of ['../other.csv', 'bad:part', 'AUX', 'a/./b', 'bad\\file']) {
      expect(() => fx.service.instantiateResearch({ ...input, inputs: [{ path: file, units: 'g' }] })).toThrow(/invalid-research/)
    }
    const figure = input.template.stages[1]
    for (const s of [{ ...figure, verifyCmd: 'echo no' }, { ...figure, output: 'empty.txt' }, { ...figure, minWidth: 0 }]) {
      expect(() => fx.service.instantiateResearch({ ...input, template: { ...input.template, stages: [s] } })).toThrow(/invalid-research/)
    }
    expect(() => fx.service.instantiateResearch({ ...input, group: true, workspaceIds: ['fixture', 'fixture'] })).toThrow(/invalid-research/)
    expect(fx.db.listTasks()).toHaveLength(0)
  })
})
