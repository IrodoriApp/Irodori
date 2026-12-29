// The tagged checkout and its arm64 portable Ruby bottle. No shell profile,
// repository configuration or credentials from the build machine travel.
export { brewCommit, rubyDigest } from '../../../src/main/desktop-updates/homebrew/runtime-pins.ts'
export const catalog = 'packages.arm64_golden_gate.jws.json'
export const hashedInputs = [
  'inputs/brew.pack',
  `inputs/${catalog}`,
  'mac-brew-inventory.py',
  'Photos/sony-zv1.ARW',
  'Photos/alpine-lake.jpg',
]
