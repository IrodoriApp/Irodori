// Build inputs only. Development, manual downloads and the offline Setup
// bridge must never acquire a partially configured installation owner.
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { trialVersions } from '../../src/main/desktop-updates/homebrew/layout.ts'
import {
  checkSupervisorPins,
  enrollmentKey,
} from '../../src/main/desktop-updates/homebrew/proof.ts'
import { readSetupTrust } from '../../src/main/desktop-updates/setup/proof.ts'
import { desktopUpdateSource } from '../../src/main/desktop-updates/discovery/source.ts'

export async function desktopUpdateBuild(env: NodeJS.ProcessEnv) {
  const {
    IRODORI_DESKTOP_UPDATE_CONFIG: input,
    IRODORI_HOMEBREW_PUBLIC_KEY: enrollment,
    IRODORI_PRIVATE_BREW_SUPERVISOR: supervisor,
    IRODORI_PRIVATE_BREW_SHARED: shared,
    IRODORI_PRIVATE_BREW_TRIAL_VERSION: version,
    IRODORI_PRIVATE_SETUP_BRIDGE: bridge,
  } = env
  const managed = [enrollment, supervisor, shared, version].some((value) => value !== undefined)
  if ((managed || bridge) && (process.platform !== 'darwin' || process.arch !== 'arm64'))
    throw Error('Private Mac builds require Apple Silicon.')
  if (bridge !== undefined) {
    if (!bridge || input !== undefined || managed)
      throw Error('The offline Setup bridge requires a separate manual Apple Silicon build.')
    return { setupTrust: await readSetupTrust(resolve(bridge)), config: null, admission: null }
  }
  const config = input ? JSON.parse(await readFile(input, 'utf8')) : null
  if (input) desktopUpdateSource(config)
  if (!managed) return { config, setupTrust: null, admission: null }
  if (!enrollment || !supervisor || !config)
    throw Error('Managed builds require discovery, enrollment and supervisor pins together.')
  const key = await readFile(enrollment, 'base64')
  enrollmentKey(key, config)
  const pins = JSON.parse(await readFile(supervisor, 'utf8'))
  const trial = pins?.trial === true
  if (pins?.key !== key || Object.keys(pins).length !== (trial ? 3 : 2))
    throw Error('Expected the independently reviewed private supervisor pins.')
  checkSupervisorPins(pins.hashes)
  if (
    trial
      ? shared !== undefined || !version || !trialVersions.includes(version)
      : shared !== '1' || version !== undefined
  )
    throw Error('Choose a shared candidate or a matching isolated trial.')
  return { config, setupTrust: null, admission: { protocol: 1, ...pins, discovery: config } }
}
