import type { Page } from '@playwright/test'
import { chmod, copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { runAgentHook } from './agent-cli.helpers'
import { activateButton } from './button.helpers'
import { setEditorContentSize } from './editor-window-size.helpers'
import { test, expect } from './electron.fixture'
import { importPhotos } from './import.helpers'
import { configureManagedConsole, managedConnection, managedTurn } from './managed-console.helpers'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const use = (page: Page) => button(page, 'Use on current photo')
const indicator = (page: Page) => page.getByTestId('console-preset-use')
const look = {
  name: 'Japan 2026',
  instructions: 'Warm skies and gentle highlights. Adapt the exposure to each scene.',
}

async function chooseLook(page: Page) {
  await activateButton(page.getByRole('tab', { name: 'Presets', exact: true }))
  await activateButton(page.getByRole('tab', { name: 'Agent', exact: true }))
  await activateButton(page.getByRole('option', { name: /Japan 2026/ }))
  await expect(page.getByRole('region', { name: 'Saved instructions' })).toHaveText(
    look.instructions,
  )
}

test('disconnected selection, cancellation, navigation and stale submission leave the photo alone', async ({
  irodori,
}) => {
  const { page, app } = irodori
  await importPhotos(app, page, undefined, true, 'keyboard')
  const [a, b] = (await page.evaluate(() => window.irodori.listPhotos())).photos
  const preset = await page.evaluate((look) => window.irodori.createAgentPreset(look), look)
  await activateButton(page.getByTestId(`photo-card-${a.id}`))
  await chooseLook(page)
  await expect(indicator(page)).toHaveCount(0)
  await activateButton(use(page))
  await expect(indicator(page)).toContainText(a.filename)
  await expect(indicator(page).getByRole('img')).toHaveCount(0)
  await expect(button(page, 'Connect Codex')).toBeVisible()
  await activateButton(button(page, 'Remove preset'))
  await expect(indicator(page)).toHaveCount(0)
  await activateButton(use(page))
  await activateButton(page.getByTestId(`photo-card-${b.id}`))
  await expect(indicator(page)).toHaveCount(0)
  await activateButton(page.getByTestId('console-toggle'))
  const { env, fixture } = await configureManagedConsole(irodori)
  await activateButton(use(page))
  await expect(indicator(page)).toContainText(b.filename)
  await page.evaluate(
    (presetId) =>
      window.irodori.updateAgentPreset({ presetId, expectedPresetRevision: 1, name: 'Renamed' }),
    preset.id,
  )
  await expect(
    runAgentHook(env, {
      hook_event_name: 'UserPromptSubmit',
      session_id: fixture.session,
      turn_id: 'stale',
      prompt: 'Use the attached look.',
    }),
  ).rejects.toThrow(/revision/i)
  await expect(indicator(page)).toContainText(look.name)
  await activateButton(button(page, 'Remove preset'))
  for (const { id } of [a, b])
    expect((await page.evaluate((id) => window.irodori.getEdits(id), id)).revision).toBe(0)
})

test('a read-only preview allows preset browsing and batches on other writable photos', async ({
  irodori,
}, info) => {
  const { app, page } = irodori
  const locked = info.outputPath('read-only')
  const paths = [info.outputPath('lake.jpg'), join(locked, 'ridge.jpg')]
  await mkdir(locked)
  await copyFile('tests/fixtures/photos/alpine-lake.jpg', paths[0])
  await copyFile('tests/fixtures/photos/mountain-ridge.jpg', paths[1])
  await chmod(locked, 0o555)
  try {
    await app.evaluate(({ dialog }, filePaths) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths })
    }, paths)
    const photoId = await page.evaluate(async (look) => {
      await window.irodori.openPhotoSources('files', false)
      await window.irodori.createAgentPreset(look)
      return (await window.irodori.listPhotos()).photos.find(
        (photo) => photo.filename === 'lake.jpg',
      )!.id
    }, look)
    const lake = button(page, 'Select lake.jpg')
    const ridge = button(page, 'Select ridge.jpg')
    await activateButton(lake)
    await expect(lake).toHaveAttribute('aria-selected', 'true')
    await ridge.press('Shift+Enter')
    await expect(page.getByTestId('selection-count')).toHaveText('2 selected')
    await expect(page.getByText('This folder is read-only.', { exact: false })).toBeVisible()
    const session = await configureManagedConsole(irodori)
    await chooseLook(page)
    await expect(use(page)).toBeDisabled()
    await expect(button(page, 'Create from current photo')).toBeDisabled()
    await expect(button(page, 'Try on sample')).toBeEnabled()
    await expect(button(page, 'Use on selection')).toBeEnabled()
    await managedTurn(session, 'single', 'Use Japan 2026 on this photo.', async (context, call) => {
      await expect(
        call('irodori_use_agent_preset', {
          photoId: context.active!.photoId,
          expectedRevision: context.active!.revision,
          name: look.name,
        }),
      ).rejects.toThrow(/active Editor photo/)
    })
    await managedTurn(session, 'review', 'Use Japan 2026 on this selection.', async (_, call) => {
      await call('irodori_prepare_agent_preset_batch', { name: look.name, mode: 'selection' })
    })
    const review = page.getByRole('dialog', { name: 'Use on selection' })
    await expect(review).toContainText('1 eligible · 1 excluded')
    await expect(review).toContainText('Folder is read-only')
    await activateButton(button(page, 'Attach selection'))
    await expect(indicator(page)).toContainText('Selection · 1 photo')
    await activateButton(lake)
    await expect(lake).toHaveAttribute('aria-current', 'true')
    await activateButton(ridge)
    await expect(page.getByTestId('selection-count')).toHaveText('1 selected')
    await expect(ridge).toHaveAttribute('aria-current', 'true')
    await managedTurn(session, 'apply', 'Use the attached selection.', async (context, call) => {
      expect(context.selection).toEqual([{ photoId, revision: 0 }])
      expect((await call('irodori_next_agent_preset_photo', {})).structuredContent).toEqual({
        target: context.selection[0],
      })
    })
  } finally {
    await chmod(locked, 0o755)
  }
})

test('an attached reference and the current photo reach one accepted Console turn across navigation', async ({
  irodori,
}, info) => {
  test.setTimeout(150000)
  const { app, page } = irodori
  await importPhotos(app, page, undefined, true, 'keyboard')
  const [a, b] = (await page.evaluate(() => window.irodori.listPhotos())).photos
  await activateButton(page.getByTestId(`photo-card-${a.id}`))
  const { preset, data } = await page.evaluate(
    async ({ id, look }) => {
      const { photoId, expectedRevision, sha256, data } =
        await window.irodori.captureAgentPresetSource(id)
      const preset = await window.irodori.createAgentPreset(look, {
        photoId,
        expectedRevision,
        sha256,
        includeReference: true,
        includeSettings: true,
      })
      return { preset, data }
    },
    { id: a.id, look },
  )
  await expect(page.getByTestId(`photo-card-${a.id}`)).toHaveAttribute('aria-current', 'true')
  await expect(page.getByTestId(`photo-card-${a.id}`)).toHaveAttribute('aria-pressed', 'true')
  await page.getByTestId(`photo-card-${b.id}`).press('Shift+Enter')
  await expect(page.getByTestId('selection-count')).toHaveText('2 selected')
  await expect(page.getByTestId('preview-filename')).toHaveText(b.filename)
  await expect(page.getByTestId('main-preview')).toHaveAttribute('data-editing', 'ready')
  const session = await configureManagedConsole(irodori)
  await setEditorContentSize(app, page, 1100, 700)
  await chooseLook(page)
  const instructions = page.getByRole('region', { name: 'Saved instructions' })
  await expect(instructions).toBeInViewport({ ratio: 1 })
  expect(await instructions.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true)
  await expect(use(page)).toBeInViewport({ ratio: 1 })
  await activateButton(use(page))
  const pending = indicator(page)
  await expect(pending).toContainText(look.name)
  await expect(pending).toContainText(b.filename)
  await expect(pending).toContainText('Online Codex')
  await expect(pending.getByAltText('Attached SDR reference')).toHaveAttribute(
    'src',
    'data:image/jpeg;base64,' + data,
  )
  await expect(button(page, 'Remove preset')).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('agent-preset-use.png'), scale: 'css' })
  const prompt = 'Use the attached look, but keep the sky cooler this time.'
  await expect(
    runAgentHook(
      {
        ...session.env,
        IRODORI_AGENT_REQUEST: join(irodori.userDataDir, 'missing-dir/request.json'),
      },
      {
        hook_event_name: 'UserPromptSubmit',
        session_id: session.fixture.session,
        turn_id: 'failed',
        prompt,
      },
    ),
  ).rejects.toThrow(/ENOENT/)
  await expect(pending).toBeVisible()
  const photoId = b.id
  await managedTurn(session, 'apply', prompt, async (context, call) => {
    expect(context.agentPresetUse).toEqual({
      presetId: preset.id,
      name: look.name,
      revision: 1,
      hasReference: true,
    })
    expect(context.active).toEqual({ photoId, revision: 0 })
    expect(context.selection).toEqual([context.active])
    expect(context.folder).toBeUndefined()
    await expect(pending).toHaveCount(0)
    await activateButton(page.getByTestId(`photo-card-${a.id}`))
    const target = { photoId, expectedRevision: 0 }
    const result = await call('irodori_use_agent_preset', target)
    expect(result.structuredContent).toMatchObject({ preset, target: context.active })
    expect(result.content).toContainEqual({ type: 'image', mimeType: 'image/jpeg', data })
    await call('irodori_get_edit_capabilities', {})
    await call('irodori_get_edits', { photoId })
    const before = await call('irodori_get_photo_preview', target)
    const edit = await call('irodori_update_edits', { ...target, patch: { exposureEv: 0.35 } })
    expect(edit.structuredContent).toMatchObject({
      photoId,
      revision: 1,
      settings: { exposureEv: 0.35 },
    })
    const after = await call('irodori_get_photo_preview', { photoId, expectedRevision: 1 })
    const jpeg = (content: unknown) =>
      (content as { type: string; data?: string }[]).find((block) => block.type === 'image')?.data
    expect(jpeg(before.content)).toBeTruthy()
    expect(jpeg(after.content)).toBeTruthy()
    expect(jpeg(after.content)).not.toBe(jpeg(before.content))
  })
  expect((await page.evaluate((id) => window.irodori.getEdits(id), a.id)).revision).toBe(0)
  expect(await page.evaluate((id) => window.irodori.getAgentPreset(id), preset.id)).toEqual(preset)
  await managedTurn(session, 'independent', 'Inspect this photo.', async (context) => {
    expect(context.agentPresetUse).toBeUndefined()
  })
  await activateButton(button(page, 'New conversation'))
  const fresh = await managedConnection(irodori.userDataDir, session.fixture.session)
  await managedTurn(fresh, 'named', 'Use Japan 2026 on this photo.', async (context, call) => {
    expect(context.agentPresetUse).toBeUndefined()
    const { photoId, revision } = context.active!
    const named = await call('irodori_use_agent_preset', {
      photoId,
      expectedRevision: revision,
      name: look.name,
    })
    expect(named.structuredContent).toMatchObject({ preset, target: context.active })
    expect(named.content).toContainEqual({ type: 'image', mimeType: 'image/jpeg', data })
  })
})

test('linked Settings and an SDR reference drive distinct base and refinement steps across restart', async ({
  irodori,
}, info) => {
  test.setTimeout(120000)
  const { app, page } = irodori
  await importPhotos(app, page, undefined, true, 'keyboard')
  const [source, destination] = (await page.evaluate(() => window.irodori.listPhotos())).photos
  const photoId = destination.id
  await activateButton(page.getByTestId(`photo-card-${source.id}`))
  await expect(page.getByTestId('preview-filename')).toHaveText(source.filename)
  const { base, preset } = await page.evaluate(
    async ({ id, look }) => {
      await window.irodori.updateEdits(id, { vibrance: 22, saturation: -15, exposureEv: 0.65 }, 0)
      const base = await window.irodori.createPreset({
        name: 'Japan Colors',
        source: { mode: 'photo', photoId: id, groups: ['color'] },
      })
      const { photoId, expectedRevision, sha256 } =
        await window.irodori.captureAgentPresetSource(id)
      const preset = await window.irodori.createAgentPreset(
        {
          ...look,
          settingsPreset: { presetId: base.id, expectedPresetRevision: base.revision },
        },
        { photoId, expectedRevision, sha256, includeReference: true, includeSettings: true },
      )
      return { base, preset }
    },
    { id: source.id, look },
  )
  await chooseLook(page)
  await expect(use(page)).toBeDisabled()
  await expect(page.getByText('Choose another photo to protect the reference')).toBeVisible()
  await activateButton(page.getByTestId(`photo-card-${photoId}`))
  await expect(page.getByTestId('preview-filename')).toHaveText(destination.filename)
  const session = await configureManagedConsole(irodori)
  await setEditorContentSize(app, page, 1100, 700)
  await activateButton(use(page))
  await expect(indicator(page)).toContainText('Japan Colors')
  await expect(indicator(page).getByAltText('Attached SDR reference')).toBeVisible()
  await page.screenshot({ path: info.outputPath('linked-and-reference.png'), scale: 'css' })
  await managedTurn(
    session,
    'linked',
    'Use the preset, adapting exposure to this photo.',
    async (context, call) => {
      expect(context.agentPresetUse?.settingsPreset).toEqual(preset.settingsPreset)
      const target = { photoId, expectedRevision: 0 }
      const selected = await call('irodori_use_agent_preset', target)
      expect(selected.structuredContent).toMatchObject({ settingsPreset: base, preset })
      await call('irodori_get_edit_capabilities', {})
      const inspect = async (expectedRevision: number) => {
        const state = await call('irodori_get_edits', { photoId })
        expect(state.structuredContent).toMatchObject({ photoId, revision: expectedRevision })
        const preview = await call('irodori_get_photo_preview', { photoId, expectedRevision })
        expect(preview.structuredContent).toMatchObject({ photoId, revision: expectedRevision })
        return state.structuredContent
      }
      await inspect(0)
      const applied = await call('irodori_apply_agent_preset_base', target)
      expect(applied.structuredContent).toMatchObject({ photoId, revision: 1, outcome: 'applied' })
      expect(await inspect(1)).toMatchObject({
        settings: { vibrance: 22, saturation: -15, exposureEv: 0 },
      })
      await call('irodori_update_edits', {
        photoId,
        expectedRevision: 1,
        patch: { exposureEv: 0.2 },
      })
      expect(await inspect(2)).toMatchObject({
        settings: { vibrance: 22, saturation: -15, exposureEv: 0.2 },
      })
    },
  )
  const { page: reopened } = await irodori.restart(true)
  expect(await reopened.evaluate((id) => window.irodori.getAgentPreset(id), preset.id)).toEqual(
    preset,
  )
  expect((await reopened.evaluate((id) => window.irodori.getEdits(id), source.id)).revision).toBe(1)
  const history = await reopened.evaluate((id) => window.irodori.getEditHistory(id), photoId)
  expect(history.snapshots).toHaveLength(3)
  expect(history.settings).toMatchObject({ vibrance: 22, saturation: -15, exposureEv: 0.2 })
  const baseOnly = await reopened.evaluate((id) => window.irodori.undoEdit(id, 2), photoId)
  expect(baseOnly.settings).toMatchObject({ vibrance: 22, saturation: -15, exposureEv: 0 })
  const before = await reopened.evaluate((id) => window.irodori.undoEdit(id, 3), photoId)
  expect(before.settings).toEqual(history.snapshots[0].settings)
})
