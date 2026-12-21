// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/client/App.tsx'
import { createDemoSandboxController } from '../src/client/demoSandbox.ts'
import { setBoardApiSandbox } from '../src/client/api.ts'
import { ResearchTemplates } from '../src/client/components/ResearchTemplates.tsx'
import { ResearchBrief, SaveAsTemplate } from '../src/client/components/ResearchBrief.tsx'
import { resolveTaskCta } from '../src/client/cta.ts'

afterEach(() => { cleanup(); setBoardApiSandbox(null); localStorage.clear(); vi.restoreAllMocks() })

const start = () => {
  const ctrl = createDemoSandboxController()
  setBoardApiSandbox(ctrl.api)
  return ctrl
}

function fill() {
  for (const [name, value] of Object.entries({ claim: 'Trial count', baseline: 'Earlier counts', path: 'data/trial.csv', units: 'items' })) {
    fireEvent.change(screen.getByTestId('research-' + name), { target: { value } })
  }
}

describe('Research template library and brief', () => {
  it('builds a draft and can insert an offline appointment without changing the default template', async () => {
    const ctrl = start()
    const spy = vi.spyOn(ctrl.api, 'instantiateResearch')
    render(<App initialSnapshot={ctrl.getSnapshot()} />)
    fireEvent.click(screen.getByRole('button', { name: /New Todo|新建待办/i }))
    fireEvent.click(screen.getByTestId('research-open'))
    const preset = await screen.findByTestId('research-preset')
    fireEvent.change(preset, { target: { value: 'existing-data' } })
    expect(screen.getAllByTestId('research-stage')).toHaveLength(3)
    fireEvent.click(screen.getByTestId('research-appointment'))
    expect(screen.getAllByTestId('research-stage')).toHaveLength(4)
    fill()
    fireEvent.click(screen.getByTestId('research-create'))
    await waitFor(() => expect(spy).toHaveBeenCalledOnce())
    expect((await screen.findAllByTestId('research-brief'))[0]).toHaveTextContent('Earlier counts')
    const created = ctrl.getSnapshot().tasks.find((t) => t.research)!
    expect(created).toMatchObject({ taskKind: 'relay', subPhase: 'draft', executions: [] })
    expect(created.subgoals[1]).toMatchObject({ assignee: 'human', reminderTime: '09:00' })
    expect((await ctrl.api.researchTemplates('en')).items[1].stages).toHaveLength(3)
    expect(ctrl.reset().tasks.some((t) => t.research)).toBe(false)
  })

  it('saves definitions separately from filled slots, deletes, restores and resets in the demo', async () => {
    const ctrl = start()
    const save = vi.spyOn(ctrl.api, 'saveTemplate')
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<ResearchTemplates workspaces={ctrl.getSnapshot().workspaces} locale="en" onCreated={vi.fn()} onBack={vi.fn()} />)
    await screen.findByTestId('research-preset')
    fireEvent.click(screen.getByText('Template settings and checks'))
    fireEvent.change(screen.getByLabelText('Template name'), { target: { value: 'New comparison' } })
    fireEvent.click(screen.getByText('Theory'))
    fill()
    fireEvent.click(screen.getByTestId('research-save'))
    expect(await screen.findByRole('status')).toHaveTextContent('Template saved')
    expect(JSON.stringify(save.mock.calls[0])).not.toContain('data/trial.csv')
    expect((await ctrl.api.researchTemplates('en')).items[0].tags).toContain('theory')
    fireEvent.click(screen.getByTestId('research-delete'))
    expect(screen.getByTestId('research-preset')).toHaveTextContent('New comparison')
    confirm.mockReturnValue(true)
    fireEvent.click(screen.getByTestId('research-delete'))
    const restore = await screen.findByText(/Restore · Simulation/)
    expect(screen.getByTestId('research-preset')).not.toHaveTextContent('New comparison')
    fireEvent.click(restore)
    await waitFor(() => expect(screen.getByTestId('research-preset')).toHaveTextContent('Simulation and algorithm comparison'))
    expect(screen.getByTestId('research-path')).toHaveValue('data/trial.csv')
    ctrl.reset()
    expect((await ctrl.api.researchTemplates('en')).items[0].tags).not.toContain('theory')
  })

  it('keeps a conflicting local edit until reload is confirmed, with the task brief intact', async () => {
    const ctrl = start()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const first = (await ctrl.api.researchTemplates('en')).items[1]
    const { template } = await ctrl.api.saveTemplate({ ...first, name: 'Earlier' })
    render(<ResearchTemplates workspaces={ctrl.getSnapshot().workspaces} locale="en" onCreated={vi.fn()} onBack={vi.fn()} />)
    const preset = await screen.findByTestId('research-preset')
    fireEvent.change(preset, { target: { value: template.id } })
    fireEvent.click(screen.getByText('Template settings and checks'))
    const field = () => screen.getByLabelText('Template name')
    fireEvent.change(field(), { target: { value: 'Local' } })
    fill()
    await ctrl.api.changeTemplate(template.id, template.revision, false)
    const deleted = (await ctrl.api.researchTemplates('en')).deletedRevisions![template.id]
    await ctrl.api.changeTemplate(template.id, deleted, true)
    const fresh = (await ctrl.api.researchTemplates('en')).items[1]
    await ctrl.api.saveTemplate({ ...fresh, name: 'Other window' })
    fireEvent.click(screen.getByTestId('research-save'))
    const reload = await screen.findByTestId('research-reload')
    expect(screen.getByRole('alert')).toHaveTextContent('another window')
    fireEvent.click(reload)
    expect(field()).toHaveValue('Local')
    expect((await ctrl.api.researchTemplates('en')).items[1].name).toBe('Other window')
    confirm.mockReturnValue(true)
    fireEvent.click(reload)
    await waitFor(() => expect(field()).toHaveValue('Other window'))
    expect(preset).toHaveValue(template.id)
    expect(screen.getByTestId('research-path')).toHaveValue('data/trial.csv')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('navigates to branches, prevents premature acceptance and saves a group without exposing notes', async () => {
    const ctrl = start()
    const snapshot = ctrl.getSnapshot()
    const created = vi.fn()
    const selected = vi.fn()
    const toast = vi.fn()
    const { unmount } = render(<ResearchTemplates workspaces={snapshot.workspaces} locale="en" onCreated={created} onBack={vi.fn()} />)
    await screen.findByTestId('research-preset')
    fireEvent.click(screen.getByTestId('research-group'))
    fill()
    fireEvent.click(screen.getByTestId('research-create'))
    await waitFor(() => expect(created).toHaveBeenCalledOnce())
    const parent = ctrl.getSnapshot().tasks.find((t) => t.id === created.mock.calls[0][0])!
    expect(resolveTaskCta(parent).disabled).toBe(true)
    unmount()
    render(<ResearchBrief task={parent} locale="en" onSelect={selected} onToast={toast} />)
    const section = screen.getByTestId('research-brief')
    expect(section).toHaveTextContent('TaskSpace Refs')
    fireEvent.click(section.querySelector('.research-branches button')!)
    expect(selected).toHaveBeenCalledWith(parent.researchBranches![0].id)
    fireEvent.click(within(section).getByRole('button', { name: 'Save as research template' }))
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringContaining('4 anonymized steps')))
    expect((await ctrl.api.researchTemplates('en')).items).toHaveLength(4)
  })

  it('reports a failed save and keeps the source available for a retry', async () => {
    const ctrl = start()
    const task = ctrl.getSnapshot().tasks[0]
    const toast = vi.fn()
    vi.spyOn(ctrl.api, 'saveTaskAsTemplate').mockRejectedValueOnce(new Error('offline'))
    render(<SaveAsTemplate task={task} compact locale="zh" onToast={toast} />)
    const button = screen.getByRole('button', { name: '另存为活模板' })
    fireEvent.click(button)
    await waitFor(() => expect(toast).toHaveBeenCalledWith('offline'))
    expect(button).toBeEnabled()
  })
})
