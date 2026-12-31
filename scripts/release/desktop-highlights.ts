import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  compareStableVersions,
  highlightsFile,
  validateDesktopHistory,
  type DesktopRelease,
} from '../../src/main/desktop-updates/discovery/releases.ts'
import { skyModelNotice } from '../../src/shared/sky-model-license.ts'
import { trialBaseVersion, trialVersions } from '../../src/main/desktop-updates/homebrew/layout.ts'

// Only the separately bundled practice entry accepts this synthetic version.
// No request field, CLI flag or environment variable enables it at runtime.
declare const __IRODORI_FEED_PRACTICE__: boolean
export const practiceVersion = '0.270.1'

// First release writing each format pair, newest change first, independent of platform.
// The verification target checks the final pair against the application constants.
const formats = [
  { version: '0.3.9', catalogVersion: 34, settingsVersion: 22 },
  { version: '0.3.0', catalogVersion: 33, settingsVersion: 21 },
]

// The first bullet is the short, offline highlight. Keep instructions and links
// in the release notes, and expose upgrade warnings separately from feature copy.
function plain(markdown: string) {
  return markdown
    .replace(/([.!?])\s+\[[^\]]+\]\([^)]+\)\.\s*$/, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*|`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function requireReleaseHistory(history: DesktopRelease[]) {
  if (typeof __IRODORI_FEED_PRACTICE__ !== 'undefined' && __IRODORI_FEED_PRACTICE__) {
    if (history.length !== 2 || history[1].version !== practiceVersion)
      throw Error('Expected only the practice history.')
    return
  }
  // The cross-machine handoff used a normal package with a disposable
  // version, not the Homebrew trial identity. Neither is a public release.
  if (
    history.some(
      ({ version }) =>
        version === '0.265.1' || version === practiceVersion || trialVersions.includes(version),
    )
  )
    throw Error('Trial versions cannot enter the release history.')
}

export function desktopHistory(changelog: string, through: string): DesktopRelease[] {
  const history: DesktopRelease[] = []
  for (const section of changelog.split(/^## /m).slice(1)) {
    const header = /^(\d+\.\d+\.\d+) — (.+)/.exec(section)
    if (!header) continue
    const [, version, title] = header
    if (compareStableVersions(version, through) > 0) continue
    const format = formats.find((entry) => compareStableVersions(entry.version, version) <= 0)
    if (!format) continue
    const bullets = section.split(/^- /m).slice(1)
    const warning = bullets.find((line) => line.startsWith('**Before upgrading:**'))
    history.push({
      version,
      title: plain(title),
      highlight: plain(bullets[0] ?? ''),
      catalogVersion: format.catalogVersion,
      settingsVersion: format.settingsVersion,
      migrationWarning: warning ? plain(warning) : null,
    })
  }
  history.sort((a, b) => compareStableVersions(a.version, b.version))
  for (const { version } of [...formats, { version: through }]) {
    if (compareStableVersions(version, through) <= 0 && !history.some((r) => r.version === version))
      throw new Error(`Missing desktop changelog entry for ${version}.`)
  }
  validateDesktopHistory(history)
  requireReleaseHistory(history)
  return history
}

// Synthetic notes belong only to the independently signed, offline trial.
// The public signer always calls desktopHistory on the real changelog.
export function trialHistory(changelog: string, version: string) {
  const index = trialVersions.indexOf(version)
  if (index < 0) throw Error('Unknown trial version.')
  const base = desktopHistory(changelog, trialBaseVersion)
  const history = [...base]
  for (const [step, number] of trialVersions.slice(0, index + 1).entries()) {
    history.push({
      ...base.at(-1)!,
      version: number,
      title: `Private Homebrew trial ${step + 1} of 3`,
      highlight: step
        ? `Check the restored photograph, edits and workspace after restart ${step}.`
        : 'Use only the supplied copies of the test photos.',
      migrationWarning: null,
    })
  }
  validateDesktopHistory(history)
  return history
}

export async function stageDesktopHighlights(
  root: string,
  stage: string,
  version: string,
  trial = false,
) {
  const changelog = await readFile(join(root, 'CHANGELOG.md'), 'utf8')
  const history = trial ? trialHistory(changelog, version) : desktopHistory(changelog, version)
  const offline = JSON.stringify({ schema: 1, notice: skyModelNotice, history })
  await writeFile(join(stage, highlightsFile), offline)
  return offline
}
