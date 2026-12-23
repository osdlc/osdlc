/** Expand #RGB to #RRGGBB, for a place that takes only the long form. Any other value comes back as it is. */
export function toLongHex(color: string): string {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color)
  return short ? `#${short[1]!.repeat(2)}${short[2]!.repeat(2)}${short[3]!.repeat(2)}` : color
}
