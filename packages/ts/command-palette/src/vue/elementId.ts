/** `key` as part of an element id: ids hold no whitespace, and two keys never give the same id. */
export function elementId(prefix: string, key: string): string {
  return `${prefix}-${key.replace(/[\s%]/g, (char) => `%${char.charCodeAt(0).toString(16)};`)}`
}

/** The element with this id in the document or shadow root that `near` is in. */
export function findById(id: string, near: Element | null): HTMLElement | null {
  const root = near?.isConnected ? near.getRootNode() : document
  return (root as Document | ShadowRoot).getElementById(id)
}
