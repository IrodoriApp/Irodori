import type { Page } from '@playwright/test'
import { activateButton } from './button.helpers'
import { setEditorContentSize } from './editor-window-size.helpers'
import { expect, test } from './electron.fixture'
import { importPhotos } from './import.helpers'
import { allGroupPhotos, createGroup, numberedGroupSources } from './stack-group-actions.helpers'
import {
  configureManagedConsole,
  managedConnection,
  managedTurn,
  type ManagedCall,
} from './managed-console.helpers'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const look = { name: 'Alpine album', instructions: 'Keep the snow bright and the shadows cool.' }

async function applyAndReview(call: ManagedCall, photoId: string, instructions: string) {
  const target = { photoId, expectedRevision: 0 }
  const selected = await call('irodori_use_agent_preset', target)
  expect(selected.structuredContent).toMatchObject({ preset: { instructions } })
  await call('irodori_get_edit_capabilities', {})
  await call('irodori_get_edits', { photoId })
  await call('irodori_get_photo_preview', target)
  await call('irodori_apply_agent_preset_base', target)
  const edits = await call('irodori_get_edits', { photoId })
  expect(edits.structuredContent).toMatchObject({ revision: 1, settings: { vibrance: 22 } })
  await call('irodori_get_photo_preview', { photoId, expectedRevision: 1 })
  await call('irodori_finish_agent_preset_photo', {
    photoId,
    expectedRevision: 1,
    outcome: 'reviewed',
  })
}

test('try a linked look, review the sample and resume the original selection explicitly after restart', async ({
  irodori,
}, info) => {
  test.setTimeout(150000)
  const { app, page } = irodori
  const files = ['alpine-lake', 'mountain-ridge', 'forest-light', 'coastal-dunes', 'quiet-valley']
  await importPhotos(
    app,
    page,
    files.map((file) => 'tests/fixtures/photos/' + file + '.jpg'),
    true,
    'keyboard',
  )
  const cards = page.locator('[data-testid^="photo-card-"]')
  await expect(cards).toHaveCount(5)
  const ids = await cards.evaluateAll((elements) =>
    elements.map((el) => el.getAttribute('data-testid')!.slice('photo-card-'.length)),
  )
  const photos = (await page.evaluate(() => window.irodori.listPhotos())).photos
  const [source, trial, second, remaining, neighbor] = ids.map((id) =>
    photos.find((photo) => photo.id === id)!,
  )
  await activateButton(cards.first())
  await expect(page.getByTestId('preview-filename')).toHaveText(source.filename)
  const preset = await page.evaluate(
    async ({ look, id }) => {
      await window.irodori.updateEdits(id, { vibrance: 22 }, 0)
      const base = await window.irodori.createPreset({
        name: 'Alpine colors',
        source: { mode: 'photo', photoId: id, groups: ['color'] },
      })
      const { photoId, expectedRevision, sha256 } =
        await window.irodori.captureAgentPresetSource(id)
      return window.irodori.createAgentPreset(
        {
          ...look,
          settingsPreset: { presetId: base.id, expectedPresetRevision: base.revision },
        },
        { photoId, expectedRevision, sha256, includeReference: true, includeSettings: true },
      )
    },
    { look, id: source.id },
  )
  await cards.nth(3).press('Shift+Enter')
  await expect(page.getByTestId('selection-count')).toHaveText('4 selected')
  await expect(page.getByTestId('main-preview')).toHaveAttribute('data-editing', 'ready')
  const session = await configureManagedConsole(irodori)
  await setEditorContentSize(app, page, 1100, 700)
  await activateButton(page.getByRole('tab', { name: 'Presets', exact: true }))
  await activateButton(page.getByRole('tab', { name: 'Agent', exact: true }))
  await activateButton(page.getByRole('option', { name: /Alpine album/ }))
  await expect(button(page, 'Try on sample')).toBeInViewport({ ratio: 1 })
  await expect(button(page, 'Use on selection')).toBeEnabled()

  await managedTurn(session, 'prepare', 'Use Alpine album on the selection.', async (_, call) => {
    await call('irodori_prepare_agent_preset_batch', { name: look.name, mode: 'selection' })
  })
  const review = page.getByRole('dialog', { name: 'Use on selection' })
  await expect(review).toContainText('3 photos to edit')
  await expect(review).not.toContainText(neighbor.filename)
  await page.keyboard.press('Escape')
  await expect(review).toHaveCount(0)
  expect(await page.evaluate(() => window.irodori.getAgentPresetBatch())).toBeNull()

  await activateButton(button(page, 'Try on sample'))
  const sample = page.getByRole('dialog', { name: 'Try on sample' })
  await expect(sample).toContainText('3 eligible · 1 excluded')
  await expect(sample.getByAltText('Saved SDR reference')).toBeVisible()
  await expect(sample).toContainText('Alpine colors · Revision 1 · Color')
  await expect(sample).toContainText('Trial edits are real and undoable')
  await expect(button(page, 'Attach sample')).toBeDisabled()
  const list = sample.getByRole('listbox')
  await expect(list.getByRole('option', { name: /Protected/ })).toBeDisabled()
  const search = sample.getByRole('searchbox')
  await search.fill(trial.filename)
  await expect(list.getByRole('option')).toHaveCount(1)
  await list.press('Space')
  await search.fill('')
  await list.press('End')
  await list.press('Home')
  await expect(list.getByRole('option', { selected: true })).toContainText(trial.filename)
  await search.fill(second.filename)
  await expect(list.getByRole('option')).toHaveCount(1)
  await list.press('Space')
  await search.fill('')
  await expect(sample).toContainText('2 photos to edit')
  const temporary = 'Keep a little extra color just for this trial.'
  await sample.getByLabel('Temporary instructions').fill(temporary)
  await expect(button(page, 'Attach sample')).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('agent-preset-sample.png'), scale: 'css' })
  await activateButton(button(page, 'Attach sample'))
  const pending = page.getByTestId('console-preset-use')
  await expect(pending).toContainText('Sample · 2 photos')
  await activateButton(page.getByTestId('photo-card-' + neighbor.id))
  await expect(page.getByTestId('preview-filename')).toHaveText(neighbor.filename)
  await expect(page.getByTestId('main-preview')).toHaveAttribute('data-editing', 'ready')
  await expect(pending).toBeVisible()
  await managedTurn(session, 'trial', 'Apply the trial.', async (context, call) => {
    expect(context.agentPresetBatch).toMatchObject({
      presetId: preset.id,
      mode: 'sample',
      total: 2,
    })
    expect(context.selection).toEqual(
      [trial, second].map(({ id }) => ({ photoId: id, revision: 0 })),
    )
    const next = await call('irodori_next_agent_preset_photo', {})
    expect(next.structuredContent).toMatchObject({
      target: context.selection[0],
      instructions: temporary,
    })
    await activateButton(button(page, 'Batch report'))
    const report = page.getByRole('dialog', { name: 'Batch report' })
    await expect(report).toContainText('In progress')
    expect((await page.evaluate(() => window.irodori.getAgentPresetBatch()))?.progress).toEqual({
      completed: 0,
      total: 2,
    })
    await expect(report.getByRole('button', { name: 'Stop', exact: true })).toBeEnabled()
    await activateButton(report.getByRole('button', { name: 'Close', exact: true }))
    await applyAndReview(call, trial.id, look.instructions)
    expect((await call('irodori_next_agent_preset_photo', {})).structuredContent).toMatchObject({
      target: context.selection[1],
      instructions: temporary,
    })
    await applyAndReview(call, second.id, look.instructions)
    expect((await call('irodori_next_agent_preset_photo', {})).structuredContent).toEqual({
      target: null,
    })
  })
  expect(
    (await page.evaluate((id) => window.irodori.getEdits(id), trial.id)).settings.vibrance,
  ).toBe(22)
  for (const id of [remaining.id, neighbor.id])
    expect((await page.evaluate((id) => window.irodori.getEdits(id), id)).revision).toBe(0)
  await activateButton(button(page, 'Report…'))
  const report = page.getByRole('dialog', { name: 'Batch report' })
  await expect(report).toContainText('2 completed · 1 remaining · 1 excluded')
  await expect(report).toContainText('Outside sample')
  await page.screenshot({ path: info.outputPath('agent-preset-report.png'), scale: 'css' })
  await activateButton(report.getByRole('button', { name: 'Close', exact: true }))
  const revised = 'Use gentler contrast for the rest of the album.'
  await activateButton(button(page, 'Edit…'))
  await page.getByRole('textbox', { name: 'Instructions', exact: true }).fill(revised)
  await activateButton(button(page, 'Save preset'))
  await expect(page.getByRole('region', { name: 'Saved instructions' })).toHaveText(revised)

  const { page: reopened } = await irodori.restart()
  await activateButton(reopened.getByRole('tab', { name: 'Presets', exact: true }))
  await activateButton(reopened.getByRole('tab', { name: 'Agent', exact: true }))
  await activateButton(button(reopened, 'Report…'))
  await expect(reopened.getByRole('dialog')).toContainText('2 completed · 1 remaining · 1 excluded')
  await activateButton(button(reopened, 'Review remaining'))
  const continuation = reopened.getByRole('dialog', { name: 'Use on selection' })
  await expect(continuation).toContainText('1 eligible · 1 excluded · 2 already completed')
  await expect(continuation).toContainText(revised)
  await expect(continuation.getByLabel('Temporary instructions')).toHaveValue('')
  await expect(continuation.getByRole('option', { name: /Eligible/ })).toContainText(
    remaining.filename,
  )
  await activateButton(button(reopened, 'Attach selection'))
  await expect(reopened.getByTestId('console-preset-use')).toContainText('Selection · 1 photo')
  await activateButton(button(reopened, 'New conversation'))
  const next = await managedConnection(irodori.userDataDir, session.fixture.session)
  await managedTurn(next, 'remaining', 'Use the updated preset.', async (context, call) => {
    expect(context.agentPresetBatch).toMatchObject({
      presetId: preset.id,
      mode: 'selection',
      revision: 2,
      total: 1,
    })
    expect(context.selection).toEqual([{ photoId: remaining.id, revision: 0 }])
    expect((await call('irodori_next_agent_preset_photo', {})).structuredContent).toEqual({
      target: context.selection[0],
    })
    await call('irodori_finish_agent_preset_photo', {
      photoId: remaining.id,
      expectedRevision: 0,
      outcome: 'skipped',
      message: 'Review the highlights first.',
    })
  })
  await activateButton(button(reopened, 'Batch report'))
  await expect(reopened.getByRole('dialog')).toContainText('Skipped · Review the highlights first.')
  await activateButton(button(reopened, 'Review remaining'))
  await activateButton(button(reopened, 'Attach selection'))
  await expect(reopened.getByTestId('console-preset-use')).toContainText('Selection · 1 photo')
  await managedTurn(next, 'retry', 'Finish the remaining photo.', async (context, call) => {
    expect(context.selection).toEqual([{ photoId: remaining.id, revision: 0 }])
    expect((await call('irodori_next_agent_preset_photo', {})).structuredContent).toEqual({
      target: context.selection[0],
    })
    await applyAndReview(call, remaining.id, revised)
  })
  await activateButton(button(reopened, 'Batch report'))
  await expect(reopened.getByRole('dialog')).toContainText('3 completed · 0 remaining · 1 excluded')
  await expect(button(reopened, 'Review remaining')).toHaveCount(0)
  for (const { id } of [trial, second])
    expect(await reopened.evaluate((id) => window.irodori.getEdits(id), id)).toMatchObject({
      revision: 1,
      settings: { vibrance: 22 },
    })
  const undo = await reopened.evaluate((id) => window.irodori.undoEdit(id, 1), remaining.id)
  expect(undo.settings.vibrance).toBe(0)
  const redo = await reopened.evaluate((id) => window.irodori.redoEdit(id, 2), remaining.id)
  expect(redo.settings.vibrance).toBe(22)
  expect((await reopened.evaluate((id) => window.irodori.getEdits(id), source.id)).revision).toBe(1)
  expect((await reopened.evaluate((id) => window.irodori.getEdits(id), neighbor.id)).revision).toBe(
    0,
  )
})

test('collapsed group members span chunks, the sample stays bounded and Stop interrupts the full selection', async ({
  irodori,
}) => {
  test.setTimeout(90000)
  const { app, page } = irodori
  const files = await numberedGroupSources(irodori.userDataDir, 64)
  await importPhotos(app, page, files, true, 'keyboard')
  const photos = await allGroupPhotos(page)
  const group = await createGroup(
    page,
    photos.map((photo) => photo.id),
  )
  const cover = page.getByTestId('photo-card-' + group.coverId)
  await expect(page.getByRole('button', { name: /Expand stack for .*64 photos/ })).toBeVisible()
  await activateButton(cover)
  await cover.press('Shift+Enter')
  await expect(page.getByTestId('selection-count')).toHaveText('64 selected')
  await expect(page.locator('[data-testid^="photo-card-"]')).toHaveCount(1)
  await page.evaluate((look) => window.irodori.createAgentPreset(look), look)
  const session = await configureManagedConsole(irodori)
  await activateButton(page.getByRole('tab', { name: 'Presets', exact: true }))
  await activateButton(page.getByRole('tab', { name: 'Agent', exact: true }))
  await activateButton(page.getByRole('option', { name: /Alpine album/ }))
  await activateButton(button(page, 'Try on sample'))
  const sample = page.getByRole('dialog', { name: 'Try on sample' })
  await expect(sample).toContainText('64 eligible')
  const list = sample.getByRole('listbox')
  await list.press('End')
  await expect(list.locator('[aria-posinset="64"]')).toBeInViewport()
  expect(await list.getByRole('option').count()).toBeLessThan(20)
  await list.press('Space')
  await list.press('Home')
  for (let i = 0; i < 10; i++) {
    await list.press('Space')
    await list.press('ArrowDown')
  }
  await expect(sample).toContainText('10 photos to edit')
  await list.press('End')
  await expect(list.locator('[aria-posinset="64"]')).toHaveAttribute('aria-selected', 'true')
  await list.press('Space')
  await expect(sample).toContainText('9 photos to edit')
  await page.keyboard.press('Escape')
  await expect(button(page, 'Try on sample')).toBeFocused()
  await activateButton(button(page, 'Use on selection'))
  await expect(page.getByRole('dialog')).toContainText('64 photos to edit')
  await activateButton(button(page, 'Attach selection'))
  await managedTurn(session, 'stop', 'Edit this selection.', async (context, call) => {
    expect(context.agentPresetBatch?.total).toBe(64)
    await call('irodori_next_agent_preset_photo', {})
    await activateButton(button(page, 'Batch report'))
    const report = page.getByRole('dialog', { name: 'Batch report' })
    await activateButton(report.getByRole('button', { name: 'Stop', exact: true }))
    await expect(report).toContainText('Selection interrupted')
    await expect(report).toContainText('0 completed · 64 remaining')
    await expect(report).toContainText('Check photo history')
    await expect(button(page, 'Review remaining')).toBeEnabled()
  })
  const results = await page.evaluate(() => window.irodori.getAgentPresetBatch())
  expect(results?.photos).toHaveLength(64)
  expect(results?.photos.every((photo) => photo.outcome === 'interrupted')).toBe(true)
})
