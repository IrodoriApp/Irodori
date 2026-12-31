import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { Page } from '@playwright/test'
import { expect, test } from './electron.fixture'
import { activateButton } from './button.helpers'
import { runAgentHook } from './agent-cli.helpers'
import { configureManagedConsole, managedTransport } from './managed-console.helpers'
import { setEditorContentSize } from './editor-window-size.helpers'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const instructions = (page: Page) => page.getByRole('region', { name: 'Saved instructions' })
const nameField = (page: Page) => page.getByRole('textbox', { name: 'Preset name' })
const textField = (page: Page) => page.getByRole('textbox', { name: 'Instructions', exact: true })
const saved = 'Preserve warm lights.\nKeep dark streets dark.'
const updated = saved + '\nProtect highlights in signs.'

async function openAgentPresets(page: Page) {
  await activateButton(page.getByRole('tab', { name: 'Presets', exact: true }))
  const settings = page.getByRole('tab', { name: 'Settings', exact: true })
  await expect(settings).toHaveAttribute('aria-selected', 'true')
  await settings.press('ArrowRight')
  await expect(page.getByRole('tab', { name: 'Agent', exact: true })).toBeFocused()
}

test('save without a photo, update through the managed Console, restart and manage independent copies', async ({
  irodori,
}) => {
  test.setTimeout(60000)
  let { page } = irodori
  await openAgentPresets(page)
  await expect(page.getByRole('listbox', { name: 'Saved agent presets' })).toContainText(
    'No agent presets yet.',
  )
  await activateButton(button(page, '+ New…'))
  await expect(nameField(page)).toBeFocused()
  await nameField(page).fill('Night streets')
  await expect(button(page, 'Save preset')).toBeDisabled()
  await textField(page).fill(saved)
  await textField(page).press('ControlOrMeta+a')
  await page.keyboard.insertText('temporary')
  await expect(textField(page)).toHaveValue('temporary')
  await textField(page).press('ControlOrMeta+z')
  await expect(textField(page)).toHaveValue(saved)
  await page.getByRole('radio', { name: 'Amber', exact: true }).press('Space')
  await activateButton(button(page, 'Save preset'))
  await expect(instructions(page)).toHaveText(saved)
  await instructions(page).press('ControlOrMeta+a')
  expect(await page.evaluate(() => getSelection()?.toString())).toBe(saved)
  const original = (await page.evaluate(() => window.irodori.listAgentPresets())).presets[0]
  expect(original.appearance.color).toBe('amber')
  const { fixture, env } = await configureManagedConsole(irodori)
  const prompt = { session_id: fixture.session, turn_id: 'update-instructions' }
  const hook = JSON.parse(
    await runAgentHook(env, {
      ...prompt,
      hook_event_name: 'UserPromptSubmit',
      prompt: 'Update Night streets to protect highlights in signs.',
    }),
  )
  const { requestId } = JSON.parse(hook.hookSpecificOutput.additionalContext.split('\n')[1])
  const client = new Client({ name: 'agent-presets-ui', version: '1' })
  try {
    await client.connect(managedTransport(env))
    const result = await client.callTool({
      name: 'irodori_update_agent_preset',
      arguments: {
        requestId,
        presetRequest: { presetId: original.id, expectedPresetRevision: 1, instructions: updated },
      },
    })
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
    await expect(instructions(page)).toHaveText(updated)
  } finally {
    await client.close()
    await runAgentHook(env, { ...prompt, hook_event_name: 'Stop' })
  }
  await page.getByRole('searchbox', { name: 'Search agent presets' }).fill('street')
  await activateButton(page.getByRole('tab', { name: 'Settings', exact: true }))
  await expect(page.getByRole('searchbox', { name: 'Search presets', exact: true })).toHaveValue('')
  await expect(button(page, '+ New…')).toBeDisabled()
  await activateButton(page.getByRole('tab', { name: 'Agent', exact: true }))
  await expect
    .poll(
      async () => (await page.evaluate(() => window.irodori.getWorkspaceState())).state?.presets,
    )
    .toMatchObject({
      category: 'agent',
      agent: { selectedId: original.id, search: 'street' },
    })
  ;({ page } = await irodori.restart())
  await expect(page.getByRole('searchbox', { name: 'Search agent presets' })).toHaveValue('street')
  await expect(instructions(page)).toHaveText(updated)
  await activateButton(button(page, 'Duplicate…'))
  await nameField(page).fill('NIGHT STREETS')
  await activateButton(button(page, 'Save preset'))
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('already exists')
  await nameField(page).fill('Evening')
  await activateButton(button(page, 'Save preset'))
  const copy = page.getByRole('option', { name: /Evening/ })
  await expect(copy).toHaveAttribute('aria-selected', 'true')
  await expect(copy).toHaveAttribute('aria-description', 'General · Amber')
  await expect(instructions(page)).toHaveText(updated)
  await activateButton(button(page, 'Edit…'))
  await nameField(page).fill('Twilight')
  await textField(page).fill('Preserve neon colors.')
  await activateButton(button(page, 'Save preset'))
  await expect(instructions(page)).toHaveText('Preserve neon colors.')
  const duplicate = (
    await page.evaluate(() => window.irodori.listAgentPresets({ search: 'Twilight' }))
  ).presets[0]
  expect(duplicate.id).not.toBe(original.id)
  await activateButton(button(page, 'Delete…'))
  await expect(button(page, 'Cancel')).toBeFocused()
  await expect(page.getByRole('dialog')).toContainText('Twilight')
  await page.evaluate(
    (id) =>
      window.irodori.updateAgentPreset({
        presetId: id,
        expectedPresetRevision: 2,
        name: 'Blue hour',
      }),
    duplicate.id,
  )
  await activateButton(button(page, 'Delete preset'))
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('revision conflict')
  await activateButton(button(page, 'Cancel'))
  await expect(page.getByRole('option', { name: /Blue hour/ })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await activateButton(button(page, 'Delete…'))
  await expect(page.getByRole('dialog')).toContainText('Blue hour')
  await activateButton(button(page, 'Delete preset'))
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(instructions(page)).toHaveCount(0)
  expect((await page.evaluate(() => window.irodori.listAgentPresets())).total).toBe(1)
  expect(await page.evaluate((id) => window.irodori.getAgentPreset(id), original.id)).toMatchObject(
    { name: 'Night streets', instructions: updated, revision: 2 },
  )
})

test('minimum Console layout supports long instructions, keyboard paging, independent scrolling and cancel', async ({
  irodori: { app, page },
}, info) => {
  await setEditorContentSize(app, page, 1100, 700)
  await activateButton(page.getByTestId('console-toggle'))
  await openAgentPresets(page)
  await page.evaluate(async () => {
    for (let i = 0; i < 62; i++)
      await window.irodori.createAgentPreset({
        name: 'Street ' + String(i).padStart(2, '0'),
        instructions:
          'Keep existing framing.\nProtect neon highlights and let unlit streets stay dark.\n'.repeat(
            16,
          ),
      })
  })
  const list = page.getByRole('listbox', { name: 'Saved agent presets' })
  await expect(page.getByRole('option', { name: /Street 00/ })).toBeVisible()
  await expect(list).toHaveAttribute('aria-busy', 'false')
  await list.press('End')
  await expect(page.getByRole('option', { name: /Street 61/ })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(instructions(page)).toBeVisible()
  await expect.poll(() => list.evaluate((e) => e.scrollTop)).toBeGreaterThan(2200)
  const scrollTop = await list.evaluate((e) => e.scrollTop)
  await instructions(page).evaluate((e) => {
    e.scrollTop = e.scrollHeight
  })
  expect(await instructions(page).evaluate((e) => e.scrollTop)).toBeGreaterThan(0)
  expect(await list.evaluate((e) => e.scrollTop)).toBe(scrollTop)
  expect(await list.evaluate((e) => e.clientHeight)).toBeGreaterThanOrEqual(44)
  const inspector = page.getByTestId('adjustments-panel')
  await expect(inspector).toHaveCSS('width', '344px')
  const bounds = (await inspector.boundingBox())!
  for (const name of ['+ New…', 'Edit…', 'Duplicate…', 'Delete…']) {
    const box = (await button(page, name).boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(bounds.y)
    expect(box.y + box.height).toBeLessThanOrEqual(bounds.y + bounds.height)
    expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width)
  }
  await inspector.screenshot({ path: info.outputPath('agent-presets-minimum.png'), scale: 'css' })
  await activateButton(button(page, 'Edit…'))
  const dialog = page.getByRole('dialog', { name: 'Edit agent preset' })
  await textField(page).fill('Unsaved draft')
  await dialog.locator('summary').press('Enter')
  await expect(dialog.locator('details')).toHaveAttribute('open', '')
  for (const name of ['Cancel', 'Save preset'])
    await expect(button(page, name)).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Escape')
  await expect(dialog.locator('summary')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(button(page, 'Edit…')).toBeFocused()
  await expect(instructions(page)).toContainText('Keep existing framing.')
})
