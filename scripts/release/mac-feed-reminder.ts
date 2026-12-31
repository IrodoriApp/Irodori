// Post-publication only. The offline signer never imports Reminders or
// contacts the network. A staged feed must not postpone a live deadline.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { join } from 'node:path'
import { verifyDesktopFeed } from '../../src/main/desktop-updates/discovery/releases.ts'
import {
  desktopUpdateSource,
  fetchDesktopFeed,
  type DesktopUpdateConfig,
} from '../../src/main/desktop-updates/discovery/source.ts'
import { requireReleaseHistory } from './desktop-highlights.ts'

const week = 7 * 24 * 60 * 60 * 1000

export async function publishedReminder(
  expected: Buffer,
  config: DesktopUpdateConfig,
  request = fetch,
) {
  const live = await fetchDesktopFeed(AbortSignal.timeout(15_000), request)
  assert(
    live.equals(expected),
    'Pages does not serve the approved feed. Keep the existing reminder.',
  )
  const { keys, minimumRevision } = desktopUpdateSource(config)
  const feed = verifyDesktopFeed(live, keys, minimumRevision)
  requireReleaseHistory(feed.history)
  // Reminders schedules to the minute. Never round past the seven-day mark.
  const alarm = Math.floor((feed.expiresAt - week) / 60_000) * 60_000
  assert(alarm > Date.now(), 'Refresh the live feed now: seven days or less remain.')
  return {
    alarm,
    revision: feed.revision,
    expires: new Date(feed.expiresAt).toISOString(),
    digest: hash('sha256', live),
  }
}

export function scheduleReminder(plan: Awaited<ReturnType<typeof publishedReminder>>) {
  assert(process.platform === 'darwin', 'Run the published feed check on the maintainer’s Mac.')
  // Fixed code and arguments, never feed-provided prose, URLs or commands.
  try {
    const result = execFileSync(
      '/usr/bin/osascript',
      [
        '-l',
        'JavaScript',
        join(import.meta.dirname, 'mac-reminders-automation.js'),
        JSON.stringify(plan),
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000, maxBuffer: 1024 },
    )
    assert(result.trim() === 'scheduled')
  } catch {
    throw Error(
      `The feed is live, but the alert was not confirmed. Check Reminders and Automation permissions. Refresh before ${plan.expires}. Do not sign again.`,
    )
  }
}
