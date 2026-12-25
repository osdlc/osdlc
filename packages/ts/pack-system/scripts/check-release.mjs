// Fails a release whose version is too small a bump for what changed in the schema. It compares
// src/generated/pack.json with the one that npm has for this version, or for the latest when this
// version is not on npm, through `pack-schema diff`.
// The release workflow publishes a version that is not on npm yet. So while this version is on
// npm, there is no release to fail: the script lists what changed since that version, and exits 0.
// It compares with that version, not the latest, because a branch can be behind the last release.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { name, version } = JSON.parse(readFileSync('package.json', 'utf8'))
const dir = mkdtempSync(join(tmpdir(), 'pack-system-release-'))

/** Runs a command in the temporary folder and returns its stdout. Throws when it fails. */
function run(command, ...args) {
  const r = spawnSync(command, args, { cwd: dir, encoding: 'utf8' })
  if (r.error) throw r.error
  if (r.status !== 0) throw new Error(`${command} ${args.join(' ')} failed:\n${r.stderr}`)
  return r.stdout
}

try {
  // npm prints a list, or a bare string when there is one version.
  const onNpm = [JSON.parse(run('npm', 'view', name, 'versions', '--json'))].flat()
  const released = onNpm.includes(version)
  run('npm', 'pack', `${name}@${released ? version : 'latest'}`, '--prefer-online')
  run(
    'tar',
    '-xzf',
    readdirSync(dir).find((file) => file.endsWith('.tgz')),
  )

  const published = join(dir, 'package/dist/generated/pack.json')
  const diff = spawnSync('pack-schema', ['diff', published, 'src/generated/pack.json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  if (diff.error) throw diff.error
  process.stdout.write(diff.stdout)
  // A crash exits 1 too, and 2 is files that cannot be compared: both fail whatever the version.
  const tooSmall = diff.status === 1 && diff.stdout.endsWith(' is too small\n')
  if (tooSmall && released) {
    // oxlint-disable-next-line no-console
    console.log(
      `${version} is on npm already, so this is not a release. The next one needs that bump.`,
    )
  } else process.exitCode = diff.status ?? 1
} finally {
  rmSync(dir, { recursive: true, force: true })
}
