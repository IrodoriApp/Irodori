import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { expect, type ElectronApplication, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { agentTools } from '../src/main/agent/policy'
import type { EditorContext } from '../src/shared/agent'
import { agentCliFixture, runAgentHook } from './agent-cli.helpers'
import { activateButton } from './button.helpers'

export async function configureManagedConsole(irodori: {
  app: ElectronApplication
  page: Page
  userDataDir: string
}) {
  const executable = await agentCliFixture(irodori.userDataDir)
  await irodori.app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, executable)
  expect(await irodori.page.evaluate(() => window.irodori.chooseAgentExecutable())).toBe(true)
  await activateButton(irodori.page.getByTestId('console-toggle'))
  await activateButton(irodori.page.getByRole('button', { name: 'Connect Codex', exact: true }))
  await expect(irodori.page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
  return managedConnection(irodori.userDataDir)
}

export async function managedConnection(userDataDir: string, previousSession?: string) {
  const file = join(userDataDir, 'agent/workspace/fixture-connection.json')
  await expect
    .poll(async () => {
      try {
        const session = JSON.parse(await readFile(file, 'utf8')).session
        return session !== previousSession && session
      } catch {
        return null
      }
    })
    .toBeTruthy()
  const fixture = JSON.parse(await readFile(file, 'utf8'))
  const env = {
    IRODORI_AGENT_CONNECTION: JSON.stringify(fixture.connection),
    IRODORI_AGENT_REQUEST: join(userDataDir, 'agent/workspace/request.json'),
    IRODORI_AGENT_TOOLS: JSON.stringify(agentTools),
  }
  return { fixture, env }
}

export function managedTransport(env: Record<string, string>) {
  return new StdioClientTransport({
    command: process.execPath,
    args: [resolve('out/main/editor-mcp.js')],
    env: {
      ...(process.env as Record<string, string>),
      ...env,
      IRODORI_PROFILE: '/nonexistent/wrong-instance',
    },
  })
}

type Session = Awaited<ReturnType<typeof managedConnection>>
export type ManagedCall = (
  name: string,
  args: Record<string, unknown>,
) => ReturnType<Client['callTool']>
export async function managedTurn(
  session: Session,
  turnId: string,
  prompt: string,
  action: (context: EditorContext, call: ManagedCall) => Promise<void>,
) {
  const { fixture, env } = session
  const identity = { session_id: fixture.session, turn_id: turnId }
  const hook = JSON.parse(
    await runAgentHook(env, { ...identity, hook_event_name: 'UserPromptSubmit', prompt }),
  )
  const context: EditorContext = JSON.parse(
    hook.hookSpecificOutput.additionalContext.split('\n')[1],
  )
  const client = new Client({ name: 'agent-managed-turn', version: '1' })
  try {
    await client.connect(managedTransport(env))
    await action(context, async (name, args) => {
      const result = await client.callTool({
        name,
        arguments: { requestId: context.requestId, ...args },
      })
      if (result.isError) throw new Error(JSON.stringify(result.content))
      return result
    })
  } finally {
    await client.close()
    await runAgentHook(env, { ...identity, hook_event_name: 'Stop' })
  }
}
