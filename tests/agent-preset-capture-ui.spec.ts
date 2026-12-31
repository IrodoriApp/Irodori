import type { Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { activateButton } from './button.helpers'
import { setEditorContentSize } from './editor-window-size.helpers'
import { test, expect } from './electron.fixture'
import { importPhotos } from './import.helpers'
import { navigateInspector, openInspectorTool } from './inspector.helpers'
import { configureManagedConsole, managedConnection, managedTurn } from './managed-console.helpers'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const picture = (page: Page) => page.getByRole('img', { name: 'SDR reference preview' })
const instructions = (page: Page) =>
  page.getByRole('textbox', { name: 'Instructions', exact: true })
const fixturePath = 'tests/fixtures/photos/alpine-lake.jpg'
const prose = 'Protect warm highlights. Choose exposure for each scene. Keep skies natural.'
const name = 'Mountain light'

async function openCapture(page: Page) {
  await activateButton(page.getByRole('tab', { name: 'Presets', exact: true }))
  await activateButton(page.getByRole('tab', { name: 'Agent', exact: true }))
  await activateButton(button(page, 'Create from current photo'))
  await expect(picture(page)).toBeVisible({ timeout: 60000 })
  await expect
    .poll(() => picture(page).evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0)
}

test('the last manual edit reaches the managed draft and an approved SDR reference survives restart in a fresh conversation', async ({
  irodori,
}, info) => {
  test.setTimeout(150000)
  let { page } = irodori
  await importPhotos(irodori.app, page, [fixturePath], true, 'keyboard')
  const photoId = (await page.evaluate(() => window.irodori.listPhotos())).photos[0].id
  const session = await configureManagedConsole(irodori)
  await setEditorContentSize(irodori.app, page, 1100, 700)
  // A prior detail request must not limit the whole-photo inspection.
  await activateButton(button(page, 'Inspect region'))
  const x = page.getByRole('textbox', { name: 'Inspection X', exact: true })
  await x.fill('200')
  await x.press('Enter')
  await expect(page.getByTestId('console-inspection-context')).toBeVisible()
  const field = page.getByRole('spinbutton', { name: 'Exposure value', exact: true })
  await expect(field).toBeEnabled()
  await field.fill('0.35')
  await openCapture(page)
  const approved = (await picture(page).getAttribute('src'))!.split(',')[1]
  const bytes = Buffer.from(approved, 'base64')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  expect(bytes.length).toBeLessThanOrEqual(1024 * 1024)
  const metadata = await sharp(bytes).metadata()
  expect(metadata.format).toBe('jpeg')
  expect(Math.max(metadata.width!, metadata.height!)).toBeLessThanOrEqual(1024)
  for (const key of ['exif', 'iptc', 'xmp'])
    expect(metadata[key as keyof typeof metadata]).toBeUndefined()
  const source = { photoId, expectedRevision: 1 }
  await expect(page.getByRole('dialog')).toContainText('online Codex')
  await activateButton(button(page, 'Draft in Console'))
  await expect(button(page, 'Cancel draft')).toBeVisible()
  await managedTurn(session, 'derive', 'Mountain light', async (context, call) => {
    expect(context.agentPresetDraft).toEqual(source)
    expect(context.inspection).toBeUndefined()
    await expect(button(page, 'Cancel draft')).toHaveCount(0)
    const result = await call('irodori_inspect_agent_preset_source', source)
    expect(result.structuredContent).toMatchObject({
      ...source,
      sha256,
      settings: { exposureEv: 0.35 },
    })
    expect(result.content).toContainEqual({ type: 'image', mimeType: 'image/jpeg', data: approved })
    expect(
      (await call('irodori_draft_agent_preset', { ...source, name, instructions: prose }))
        .structuredContent,
    ).toEqual({ status: 'review' })
  })
  const review = page.getByRole('dialog', { name: 'Review agent preset' })
  await expect(review).toBeVisible()
  expect((await page.evaluate(() => window.irodori.listAgentPresets())).total).toBe(0)
  await expect(instructions(page)).toHaveValue(prose)
  const edited = prose + ' Preserve the framing.'
  await instructions(page).fill(edited)
  const retain = page.getByRole('checkbox', { name: 'Save visual reference' })
  await expect(retain).not.toBeChecked()
  await retain.press('Space')
  await page.getByRole('checkbox', { name: 'Include reference settings' }).press('Space')
  await expect(page.getByRole('region', { name: 'Reference settings' })).toContainText('0.35')
  await expect(button(page, 'Save preset')).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('draft-review-minimum.png'), scale: 'css' })
  await activateButton(button(page, 'Save preset'))
  await expect(review).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Saved instructions' })).toHaveText(edited)
  const presetId = (await page.evaluate(() => window.irodori.listAgentPresets())).presets[0].id
  expect((await page.evaluate((id) => window.irodori.getEdits(id), photoId)).revision).toBe(1)
  await page.evaluate((id) => window.irodori.deletePhotos([id]), photoId)
  ;({ page } = await irodori.restart(true))
  expect((await page.evaluate(() => window.irodori.listPhotos())).photos).toHaveLength(0)
  await activateButton(button(page, 'New conversation'))
  const fresh = await managedConnection(irodori.userDataDir, session.fixture.session)
  await managedTurn(
    fresh,
    'recall',
    'Read Mountain light and inspect its reference.',
    async (context, call) => {
      expect(context.agentPresetDraft).toBeUndefined()
      const preset = await call('irodori_get_agent_preset', { presetId })
      expect(preset.structuredContent).toMatchObject({
        name,
        instructions: edited,
        source,
        reference: { sha256 },
      })
      expect(preset.content).toHaveLength(1)
      const retained = await call('irodori_get_agent_preset_reference', {
        presetId,
        expectedPresetRevision: 1,
      })
      expect(retained.structuredContent).toMatchObject({ sha256, settings: { exposureEv: 0.35 } })
      expect(retained.content).toContainEqual({
        type: 'image',
        mimeType: 'image/jpeg',
        data: approved,
      })
    },
  )
})

test('offline drafts reject changed revisions and let the photographer replace, cancel and remove a reference', async ({
  irodori: { app, page },
}) => {
  test.setTimeout(120000)
  await importPhotos(app, page, [fixturePath], true, 'keyboard')
  const photoId = (await page.evaluate(() => window.irodori.listPhotos())).photos[0].id
  await openCapture(page)
  await activateButton(button(page, 'Draft in Console'))
  await activateButton(button(page, 'Cancel draft'))
  await expect(button(page, 'Cancel draft')).toHaveCount(0)
  const start = async () => {
    await openCapture(page)
    await activateButton(button(page, 'Write instructions'))
    await page.getByRole('textbox', { name: 'Preset name' }).fill(name)
    await instructions(page).fill(prose)
  }
  await start()
  await page.evaluate((id) => window.irodori.updateEdits(id, { contrast: 14 }, 0), photoId)
  await activateButton(button(page, 'Save preset'))
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('fresh draft')
  await activateButton(button(page, 'Cancel'))
  expect((await page.evaluate(() => window.irodori.listAgentPresets())).total).toBe(0)
  await start()
  await activateButton(button(page, 'Save preset'))
  await expect(button(page, 'Edit…')).toBeEnabled()
  const presetId = (await page.evaluate(() => window.irodori.listAgentPresets())).presets[0].id
  const read = () => page.evaluate((id) => window.irodori.getAgentPreset(id), presetId)
  expect(await read()).toMatchObject({
    name,
    instructions: prose,
    source: { photoId, expectedRevision: 1 },
  })
  expect((await read()).reference).toBeUndefined()
  await activateButton(button(page, 'Edit…'))
  await activateButton(button(page, 'Use current photo'))
  await expect(picture(page)).toBeVisible()
  await activateButton(button(page, 'Save preset'))
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const original = await read()
  expect(original.reference).toMatchObject({ expectedRevision: 1 })
  expect(original.reference?.settings).toBeUndefined()
  await page.evaluate((id) => window.irodori.updateEdits(id, { contrast: -10 }, 1), photoId)
  for (const action of ['Cancel', 'Save preset']) {
    await activateButton(button(page, 'Edit…'))
    await expect(picture(page)).toBeVisible()
    await activateButton(button(page, 'Replace with current photo'))
    await expect(page.getByRole('dialog')).toContainText('Photo revision 2')
    await activateButton(button(page, action))
    await expect(page.getByRole('dialog')).toHaveCount(0)
    if (action === 'Cancel') expect(await read()).toEqual(original)
    else expect((await read()).reference?.sha256).not.toBe(original.reference?.sha256)
  }
  await activateButton(button(page, 'Edit…'))
  await activateButton(button(page, 'Remove reference'))
  await activateButton(button(page, 'Save preset'))
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await read()).reference).toBeUndefined()
  expect((await page.evaluate((id) => window.irodori.getEdits(id), photoId)).revision).toBe(2)
})

test('capturing a reference leaves an unfinished crop and mask in the editor', async ({
  irodori: { app, page },
}) => {
  await importPhotos(app, page, [fixturePath], true, 'keyboard')
  const photoId = (await page.evaluate(() => window.irodori.listPhotos())).photos[0].id
  const capture = () => page.evaluate((id) => window.irodori.captureAgentPresetSource(id), photoId)
  const history = () => page.evaluate((id) => window.irodori.getEditHistory(id), photoId)
  const before = await history()
  await openInspectorTool(page, 'Crop')
  await activateButton(button(page, 'Crop and straighten'))
  await expect(button(page, 'Cancel crop')).toBeVisible()
  await expect(capture()).rejects.toThrow('Apply or cancel the crop')
  await activateButton(button(page, 'Cancel crop'))
  await navigateInspector(page, 'Masks')
  await expect(page.getByTestId('main-preview')).toHaveAttribute('data-editing', 'ready')
  await activateButton(button(page, 'Create mask'))
  await activateButton(
    page
      .getByRole('menu', { name: 'Create mask', exact: true })
      .getByRole('menuitem', { name: 'Linear gradient', exact: true }),
  )
  await expect(button(page, 'Place centered')).toBeVisible()
  await expect(capture()).rejects.toThrow('Finish or cancel')
  await expect(button(page, 'Place centered')).toBeVisible()
  await page.getByTestId('main-preview').press('Escape')
  expect(await history()).toEqual(before)
  expect((await page.evaluate(() => window.irodori.listAgentPresets())).total).toBe(0)
})
