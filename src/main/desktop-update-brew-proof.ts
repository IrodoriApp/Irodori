import { verify } from 'node:crypto'
import { compareStableVersions, desktopAsset } from './desktop-releases.ts'
import { desktopPublicKey, type DesktopUpdateConfig } from './desktop-update-source.ts'

export const brewTap = 'vaclavklima/irodori'
export const brewToken = 'irodori'
export const brewApp = 'Irodori.app'
export const brewAppDirectory = 'Irodori (Homebrew)'
export const lastPreEnrollment = '0.3.11'

export function enrollmentKey(encoded: string, discovery: DesktopUpdateConfig | null) {
  if (!discovery || discovery.publicKeys.includes(encoded))
    throw new Error('Homebrew enrollment needs a key independent of desktop discovery.')
  return desktopPublicKey(encoded)
}

// Immutable release identity, not an offer, a machine-specific receipt or consent.
// The signed text includes the entire permitted Ruby recipe. Never evaluate tap code.
export function brewIdentity(version: string, sha256: string, cdhash: string) {
  if (
    compareStableVersions(version, lastPreEnrollment) <= 0 ||
    typeof sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    typeof cdhash !== 'string' ||
    !/^[a-f0-9]{40}$/.test(cdhash)
  )
    throw new Error('Invalid Homebrew release identity.')
  const cask = `cask "${brewToken}" do
  version "${version}"
  sha256 "${sha256}"
  url "${desktopAsset(version, 'darwin').url}"
  name "Irodori"
  desc "Personal photo editing"
  homepage "https://github.com/VaclavKlima/Irodori"
  depends_on arch: :arm64
  depends_on macos: :tahoe
  app "${brewApp}"
end
`
  const payload = Buffer.from(
    JSON.stringify({ schema: 'irodori-brew-enrollment-v1', tap: brewTap, sha256, cdhash, cask }),
  )
  return { cask, cdhash, payload }
}

export function verifyBrewIdentity(bytes: Buffer, version: string, key: string) {
  const payload = bytes.subarray(64)
  if (
    bytes.length <= 64 ||
    bytes.length > 4096 ||
    !verify(null, payload, desktopPublicKey(key), bytes.subarray(0, 64))
  )
    throw new Error('Invalid Homebrew enrollment signature.')
  const { sha256, cdhash } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload))
  const identity = brewIdentity(version, sha256, cdhash)
  if (!identity.payload.equals(payload)) throw new Error('Mismatched Homebrew release identity.')
  return identity
}
