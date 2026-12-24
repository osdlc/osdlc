/**
 * Keeps a link that is relative or uses `http` or `https`. Any other scheme, such as
 * `javascript:`, is dropped, so a link in the data or from a host's function cannot run
 * script in the page or the SVG. So is a value that is not a string: the links file is not checked.
 */
export function safeHref(href: string | undefined): string | undefined {
  if (typeof href !== 'string') return undefined
  // Browsers ignore tabs and newlines anywhere in a URL, and control characters and spaces
  // before it, so remove them all first.
  // oxlint-disable-next-line no-control-regex
  const bare = href.replace(/[\u0000-\u0020]/g, '')
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(bare)?.[1]?.toLowerCase()
  return scheme === undefined || scheme === 'http' || scheme === 'https' ? href : undefined
}
