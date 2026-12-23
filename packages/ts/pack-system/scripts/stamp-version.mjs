// Copies the package.json version into the pack source and the generated pack.json, which
// `changeset version` does not touch. A consumer's `requires` range is checked against the
// version in pack.json. With `--check`, which `package-checks ts` passes, it writes nothing and
// exits 1 when a file is stale.
import { readFileSync, writeFileSync } from 'node:fs'

const check = process.argv.includes('--check')
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))

/** Writes the stamped text of `path`, or with `--check` reports that it differs. */
function stamp(path, stamped) {
  const text = readFileSync(path, 'utf8')
  const want = stamped(text)
  if (want === text) return
  if (!check) return writeFileSync(path, want)
  // oxlint-disable-next-line no-console
  console.error(`${path} is not stamped with version ${version}; run \`pnpm run stamp-version\``)
  process.exitCode = 1
}

const LINE = /^version: .*$/m
stamp('src/pack.yaml', (yaml) => {
  if (!LINE.test(yaml)) throw new Error('src/pack.yaml has no `version:` line to stamp')
  return yaml.replace(LINE, `version: ${version}`)
})
stamp(
  'src/generated/pack.json',
  (json) => `${JSON.stringify({ ...JSON.parse(json), version }, null, 2)}\n`,
)
