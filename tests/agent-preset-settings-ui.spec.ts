import type { Page } from '@playwright/test'
import { activateButton } from './button.helpers'
import { setEditorContentSize } from './editor-window-size.helpers'
import { test, expect } from './electron.fixture'
import { importPhotos } from './import.helpers'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const chooser = (page: Page) => page.getByRole('dialog', { name: 'Choose starting settings' })
const review = (page: Page) => page.getByRole('region', { name: 'Settings preset values' })
const linked = (page: Page) => page.getByRole('region', { name: 'Linked Settings preset' })
const use = (page: Page) => button(page, 'Use on current photo')
const prompt = 'Keep the palette and adapt exposure to the scene.'

async function openAgent(page: Page) {
  await activateButton(page.getByRole('tab', { name: 'Presets', exact: true }))
  await activateButton(page.getByRole('tab', { name: 'Agent', exact: true }))
}

test('linking and replacing a Settings preset offline uses a separate searchable list and explicit review', async ({
  irodori,
}, info) => {
  test.setTimeout(75000)
  let { page } = irodori
  await setEditorContentSize(irodori.app, page, 1100, 700)
  await activateButton(page.getByTestId('console-toggle'))
  await page.evaluate(async () => {
    for (let n = 0; n < 62; n++)
      await window.irodori.createPreset({
        name: 'Colors ' + String(n).padStart(2, '0'),
        source: {
          mode: 'explicit',
          settingsVersion: 12,
          groups: ['color'],
          values: { saturation: n, vibrance: -10 },
        },
      })
  })
  await openAgent(page)
  await activateButton(button(page, '+ New…'))
  await page.getByRole('textbox', { name: 'Preset name' }).fill('Travel')
  const instructions = page.getByRole('textbox', { name: 'Instructions', exact: true })
  await instructions.fill(prompt)
  const open = button(page, 'Choose Settings preset…')
  await activateButton(open)
  const search = chooser(page).getByRole('searchbox', { name: 'Search Settings presets' })
  await expect(search).toBeFocused()
  await expect(button(page, 'Link preset')).toBeDisabled()
  await search.fill('Nonexistent')
  await expect(chooser(page)).toContainText('No matching presets.')
  await search.press('Enter')
  await expect(chooser(page)).toBeVisible()
  // Native search consumes the first Escape while the field is nonempty.
  await search.press('Escape')
  await expect(search).toHaveValue('')
  await page.keyboard.press('Escape')
  await expect(open).toBeFocused()
  await expect(instructions).toHaveValue(prompt)
  await activateButton(open)
  await expect(search).toHaveValue('')
  const list = chooser(page).getByRole('listbox', { name: 'Settings presets' })
  await expect(list.getByRole('option', { name: /Colors 00/ })).toBeVisible()
  await list.press('End')
  await expect(list.getByRole('option', { name: /Colors 61/ })).toBeFocused()
  await expect(review(page)).toContainText('Saturation: 61')
  await expect(review(page)).toContainText('Vibrance: -10')
  // The dialog can end on a fractional CSS pixel. Allow less than half a pixel on a 44px row.
  await expect(list.getByRole('option', { name: /Colors 61/ })).toBeInViewport({ ratio: 0.99 })
  await expect(button(page, 'Link revision 1')).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('settings-link-review.png'), scale: 'css' })
  await activateButton(button(page, 'Link revision 1'))
  await expect(linked(page)).toHaveText('Colors 61 · Revision 1 · Color')
  await expect(button(page, 'Review or replace…')).toBeFocused()
  await expect(button(page, 'Save preset')).toBeInViewport({ ratio: 1 })
  await activateButton(button(page, 'Save preset'))
  await expect(page.getByText('Start with Colors 61 · Revision 1 · Color')).toBeVisible()
  ;({ page } = await irodori.restart())
  await expect(page.getByText('Start with Colors 61 · Revision 1 · Color')).toBeVisible()
  await activateButton(button(page, 'Edit…'))
  await activateButton(button(page, 'Review or replace…'))
  await expect(review(page)).toContainText('Saturation: 61')
  await chooser(page).getByRole('searchbox').fill('Colors 03')
  await expect(button(page, 'Link preset')).toBeDisabled()
  await activateButton(chooser(page).getByRole('option', { name: /Colors 03/ }))
  await activateButton(button(page, 'Link revision 1'))
  await expect(linked(page)).toHaveText('Colors 03 · Revision 1 · Color')
  await activateButton(button(page, 'Save preset'))
  await expect(page.getByText('Start with Colors 03 · Revision 1 · Color')).toBeVisible()
  await activateButton(button(page, 'Edit…'))
  await activateButton(button(page, 'Detach'))
  await expect(button(page, 'Choose Settings preset…')).toBeFocused()
  await activateButton(button(page, 'Save preset'))
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const saved = await page.evaluate(async () => {
    const { presets } = await window.irodori.listAgentPresets()
    return window.irodori.getAgentPreset(presets[0].id)
  })
  expect(saved.settingsPreset).toBeUndefined()
  expect(saved.instructions).toBe(prompt)
  expect((await page.evaluate(() => window.irodori.listPresets())).total).toBe(62)
})

test('renames follow the same ID while changed and missing settings block use until approved or relinked', async ({
  irodori,
}, info) => {
  const { page, app } = irodori
  await importPhotos(app, page, ['tests/fixtures/photos/alpine-lake.jpg'], true, 'keyboard')
  await setEditorContentSize(app, page, 1100, 700)
  const { id, settingsId, photoId } = await page.evaluate(async (instructions) => {
    const photoId = (await window.irodori.listPhotos()).photos[0].id
    const base = await window.irodori.createPreset({
      name: 'Japan Colors',
      source: { mode: 'photo', photoId, groups: ['color'] },
    })
    const agent = await window.irodori.createAgentPreset({
      name: 'Japan 2026',
      instructions,
      settingsPreset: { presetId: base.id, expectedPresetRevision: base.revision },
    })
    return { id: agent.id, settingsId: base.id, photoId }
  }, prompt)
  await openAgent(page)
  await activateButton(page.getByRole('option', { name: /Japan 2026/ }))
  await expect(use(page)).toBeEnabled()
  await page.evaluate(
    (presetId) =>
      window.irodori.updatePreset({ presetId, expectedPresetRevision: 1, name: 'Tokyo' }),
    settingsId,
  )
  await expect(page.getByText('Start with Tokyo · Revision 2 · Color')).toBeVisible()
  await activateButton(use(page))
  const pending = page.getByTestId('console-preset-use')
  await expect(pending).toContainText('Start with Tokyo · Revision 2 · Color')
  await expect(button(page, 'Remove preset')).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('settings-link-console.png'), scale: 'css' })
  await activateButton(button(page, 'Remove preset'))
  await page.evaluate(
    (presetId) =>
      window.irodori.updatePreset({
        presetId,
        expectedPresetRevision: 2,
        source: {
          mode: 'explicit',
          settingsVersion: 12,
          groups: ['color'],
          values: { saturation: -20, vibrance: 7 },
        },
      }),
    settingsId,
  )
  await expect(page.getByText('Settings changed · Edit to review')).toBeVisible()
  await expect(use(page)).toBeDisabled()
  await activateButton(button(page, 'Edit…'))
  await expect(linked(page)).toHaveText('Tokyo · Revision 3 · Color')
  await expect(page.getByRole('dialog')).toContainText('Settings changed since revision 1')
  await page.screenshot({ path: info.outputPath('settings-link-changed.png'), scale: 'css' })
  await activateButton(button(page, 'Review or replace…'))
  await expect(review(page)).toContainText('Saturation: -20')
  await activateButton(button(page, 'Link revision 3'))
  await activateButton(button(page, 'Cancel'))
  await expect(use(page)).toBeDisabled()
  await activateButton(button(page, 'Edit…'))
  await activateButton(button(page, 'Review or replace…'))
  await activateButton(button(page, 'Link revision 3'))
  await activateButton(button(page, 'Save preset'))
  await expect(page.getByText('Start with Tokyo · Revision 3 · Color')).toBeVisible()
  await expect(use(page)).toBeEnabled()
  const replacement = await page.evaluate(
    async ({ presetId, photoId }) => {
      await window.irodori.deletePreset({ presetId, expectedPresetRevision: 3 })
      return window.irodori.createPreset({
        name: 'Tokyo',
        source: { mode: 'photo', photoId, groups: ['light'] },
      })
    },
    { presetId: settingsId, photoId },
  )
  await expect(page.getByText('Settings missing · Edit to relink or detach')).toBeVisible()
  await expect(use(page)).toBeDisabled()
  await activateButton(button(page, 'Edit…'))
  await activateButton(button(page, 'Relink…'))
  await expect(button(page, 'Link preset')).toBeDisabled()
  await activateButton(chooser(page).getByRole('option', { name: /Tokyo/ }))
  await expect(review(page)).toContainText('Exposure (EV)')
  await activateButton(button(page, 'Link revision 1'))
  await activateButton(button(page, 'Save preset'))
  await expect(page.getByText('Start with Tokyo · Revision 1 · Light')).toBeVisible()
  await expect(use(page)).toBeEnabled()
  const { settingsPreset } = await page.evaluate((id) => window.irodori.getAgentPreset(id), id)
  expect(settingsPreset?.presetId).toBe(replacement.id)
  expect((await page.evaluate((id) => window.irodori.getEdits(id), photoId)).revision).toBe(0)
})
