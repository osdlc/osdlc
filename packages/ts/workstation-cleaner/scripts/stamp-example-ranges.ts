// Writes workstation-cleaner's version range, `^<major>.<minor>.0` of the
// version in package.json, into the places a plugin author copies it from: the
// podman example's peer and dev dependency, its README, and the package.json
// in docs/guide/writing-a-plugin.md. `stamp-version` runs it, which the
// release runs after `changeset version` has moved the version, so the
// release pull request moves the ranges too. tests/outside.test.ts checks that
// every place has one range, this version's or the next release's.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The range for `version`: its major and minor, as `^0.6.0` for 0.6.2. */
export const rangeFor = (version: string): string => {
  const parts = /^(\d+)\.(\d+)\.\d+/.exec(version)
  if (parts === null) throw new Error(`not a version: ${version}`)
  return `^${parts[1]}.${parts[2]}.0`
}

const RANGE = String.raw`\^\d+\.\d+\.\d+`

/** Each file the range is written in, relative to the package, with where in it and how many times. */
export const RANGE_PLACES: { file: string; pattern: RegExp; count: number }[] = [
  {
    file: join('examples', 'podman-plugin', 'package.json'),
    pattern: new RegExp(`("@osdlc/workstation-cleaner": ")${RANGE}(")`, 'g'),
    count: 2,
  },
  {
    file: join('examples', 'podman-plugin', 'README.md'),
    pattern: new RegExp(`(\`@osdlc/workstation-cleaner\` \`)${RANGE}(\`)`, 'g'),
    count: 1,
  },
  {
    file: join('docs', 'guide', 'writing-a-plugin.md'),
    pattern: new RegExp(`("@osdlc/workstation-cleaner": ")${RANGE}(")`, 'g'),
    count: 2,
  },
]

/**
 * Writes the range for the version in `pkg`'s package.json into each of
 * {@link RANGE_PLACES} under `pkg`, and returns the files it changed. Throws,
 * writing nothing, when a file has the range a different number of times than
 * expected, so a moved line fails the release instead of going stale.
 */
export function stampRanges(pkg: string): string[] {
  const { version } = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')) as {
    version: string
  }
  const range = rangeFor(version)
  const stamped = RANGE_PLACES.map(({ file, pattern, count }) => {
    const text = readFileSync(join(pkg, file), 'utf8')
    const found = text.match(pattern)?.length ?? 0
    if (found !== count) {
      throw new Error(`${file}: expected ${count} workstation-cleaner ranges, found ${found}`)
    }
    return { file, text, next: text.replace(pattern, `$1${range}$2`) }
  })
  const changed = stamped.filter(({ text, next }) => next !== text)
  for (const { file, next } of changed) writeFileSync(join(pkg, file), next)
  return changed.map(({ file }) => file)
}

// Node gives the main module's URL as its real path, but argv[1] as typed.
const main = process.argv[1]
if (main !== undefined && realpathSync(main) === fileURLToPath(import.meta.url)) {
  stampRanges(fileURLToPath(new URL('..', import.meta.url)))
}
