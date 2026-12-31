/** BiRefNet predicts the foreground subject. Background is its complement. */
export function backgroundCoverage(values: Float32Array) {
  let selected = 0
  const mask = values.map((value) => {
    if (value > 0) selected++
    return 1 / (1 + Math.exp(value))
  })
  if (!selected || selected === mask.length)
    throw new Error(
      'A foreground subject and background could not be separated. Existing masks are unchanged. Use Select object or Paint/Erase.',
    )
  return mask
}
