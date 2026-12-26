// The tagged checkout and its arm64 portable Ruby bottle. No shell profile,
// repository configuration or credentials from the build machine travel.
export { brewCommit } from '../../src/main/desktop-update-brew-runtime-pins.ts'
export const rubyDigest = '832729e175b3c0864c8417ebc2bdcf1509e3856a08bd866c8bb0de806da6964e'
export const catalog = 'packages.arm64_golden_gate.jws.json'
export const hashedInputs = [
  'inputs/brew.pack',
  `inputs/${catalog}`,
  'mac-brew-inventory.py',
  'Photos/sony-zv1.ARW',
  'Photos/alpine-lake.jpg',
]
