import { isAbsolute, relative, sep } from 'node:path'

/** Whether `path` lies outside `dir`, by name alone. Both must be absolute. */
export function isOutside(dir: string, path: string): boolean {
  const rel = relative(dir, path)
  // Absolute when it is on another drive.
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)
}
