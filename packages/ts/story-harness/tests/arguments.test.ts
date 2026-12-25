// The flags `story-shots` refuses. It refuses them before it looks for the
// build or for Docker, so neither is needed here.
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const script = join(import.meta.dirname, '..', 'src', 'runner', 'story-shots.sh')
const run = (...args: string[]) =>
  spawnSync('bash', [script, tmpdir(), ...args], { encoding: 'utf8' })

it.each([
  ['--with-a11y', '--a11y'],
  ['--a11y', '--with-a11y'],
  ['--with-a11y', '--walk'],
  ['--walk', '--with-a11y'],
])('refuses %s %s with the usage line', (...args) => {
  const { status, stderr } = run(...args)
  expect(status).toBe(2)
  expect(stderr).toContain('--with-a11y goes with the screenshot check or --update')
  expect(stderr).toContain('usage: story-shots <package dir>')
})

it.each([[['--with-a11y']], [['--with-a11y', '--update']], [['--update', '--with-a11y']]])(
  'takes %j, and goes on to look for the build',
  (args) => {
    const { status, stderr } = run(...args)
    expect(status).toBe(1)
    expect(stderr).toContain('index.json not found')
  },
)
