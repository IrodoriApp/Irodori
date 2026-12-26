// The first-install review and the detached owner must agree on the runtime.
export const brewCommit = '17fbd1a26be5a232c38ce78383adb3dd67c6eb13'
export const brewVersion = '7.0.18'
export const rubyVersion = '4.0.10'
export const brewWrapperHash = 'c9a27029eb72dab04f4595041f7670bb03b4cb467297abba817883afb23e0bf3'
export const rubyExecutableHash = 'b8691ac148f80692b9e1a0f459c1cc94e4c36a1a6f49cc94a78a6428c5579502'
export const rubyDigest = '832729e175b3c0864c8417ebc2bdcf1509e3856a08bd866c8bb0de806da6964e'
export const offlineCurl = 'proto = "-all"\n'
export const brewRuntimePins = {
  brewVersion,
  brewCommit,
  brewWrapperHash,
  rubyVersion,
  rubyExecutableHash,
  rubyDigest,
  // bin/brew + Library/Homebrew from the commit above, with the verified
  // arm64 bottle and its current link. Never derive this from the user's prefix.
  inventory: '5751:881f0a506c36ca4c6c658396ab246972b75f6ef4e58965986ddfeaa48e382b92',
}
