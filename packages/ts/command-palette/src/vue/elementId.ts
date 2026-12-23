/** `key` as part of an element id: ids hold no whitespace, and two keys never give the same id. */
export function elementId(prefix: string, key: string): string {
  return `${prefix}-${key.replace(/[\s%]/g, (char) => `%${char.charCodeAt(0).toString(16)};`)}`
}
