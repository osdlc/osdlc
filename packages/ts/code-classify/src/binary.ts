/** Binary files: told by extension without reading, or by a NUL byte once read. */

/**
 * Lower-case extensions (with the dot) read as binary without opening the file.
 *
 * @experimental
 */
export const BINARY_EXTENSIONS: ReadonlySet<string> = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.ico',
  '.icns',
  '.bmp',
  '.tiff',
  '.pdf',
  '.zip',
  '.gz',
  '.tgz',
  '.xz',
  '.bz2',
  '.7z',
  '.tar',
  '.jar',
  '.wasm',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.mp3',
  '.mp4',
  '.mov',
  '.wav',
  '.ogg',
  '.webm',
  '.so',
  '.dylib',
  '.dll',
  '.exe',
  '.bin',
  '.lockb',
  '.sqlite',
  '.db',
])

/**
 * True when `path`'s extension is a known binary one.
 *
 * @experimental
 */
export function isBinaryPath(path: string): boolean {
  const slash = path.lastIndexOf('/')
  const dot = path.lastIndexOf('.')
  return dot > slash + 1 && BINARY_EXTENSIONS.has(path.slice(dot).toLowerCase())
}

/**
 * git's own test: a NUL byte in the first 8000 bytes.
 *
 * @experimental
 */
export function looksBinary(bytes: Uint8Array): boolean {
  return bytes.subarray(0, 8000).includes(0)
}
