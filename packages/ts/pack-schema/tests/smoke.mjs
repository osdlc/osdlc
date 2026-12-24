// Runs the built package under Node. The unit tests resolve the package name to the
// TypeScript source, so a broken emit could pass them and fail on the consumer's machine.
//
// It imports the package by name, so Node resolves it through `exports` as a consumer would.
// `pnpm run smoke` runs it here, where the name resolves to this package's own dist/.
// `package-checks ts` copies it into a clean project that installed the tarball, so it must
// not import other repo files. It is not a test-runner suite and is not in `files`.

import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  build,
  compile,
  createValidator,
  emitJsonSchema,
  emitTypes,
  loadPack,
} from '@osdlc/pack-schema'
import { fits, localName } from '@osdlc/pack-schema/ir'
import { emitZod } from '@osdlc/pack-schema/zod'

const PACK = `pack: notes
version: 0.1.0
kinds:
  note:
    props:
      id: { type: string, pattern: '^N-[0-9]{4}$', required: true }
      state: { enum: [open, closed], default: open }
    document: { type: note }
`

const dir = mkdtempSync(join(tmpdir(), 'pack-schema-smoke-'))
try {
  const pack = join(dir, 'notes')
  mkdirSync(pack)
  writeFileSync(join(pack, 'pack.yaml'), PACK)

  assert.equal(localName('notes.note'), 'note')
  assert.equal(fits(['*'], 'notes.note'), true)

  const loaded = loadPack(pack)
  assert.deepEqual(loaded.errors, [])
  const { ir, errors } = compile(loaded.packs)
  assert.deepEqual(errors, [])
  const validate = createValidator(ir)
  assert.deepEqual(validate('note', { type: 'note', id: 'N-0001' }).value, {
    type: 'note',
    id: 'N-0001',
    state: 'open',
  })
  assert.equal(validate('note', { type: 'note', id: 'x' }).ok, false)
  assert.match(emitTypes(ir, 'notes'), /interface Note/)
  assert.equal(emitJsonSchema(ir, 'notes.note').type, 'object')
  assert.equal(emitZod(ir, 'notes.note').safeParse({ type: 'note', id: 'N-0001' }).success, true)

  const built = build(pack)
  assert.deepEqual(built.errors, [])
  assert.ok(existsSync(join(pack, 'generated', 'types.ts')))

  // The bin, under node and, once installed, as npm links it in node_modules/.bin.
  const bin = join(
    dirname(fileURLToPath(import.meta.resolve('@osdlc/pack-schema'))),
    '..',
    'bin',
    'pack-schema.js',
  )
  const runs = [[process.execPath, [bin]]]
  const installed = join(process.cwd(), 'node_modules', '.bin', 'pack-schema')
  if (existsSync(installed)) runs.push([installed, []])
  for (const [command, prefix] of runs) {
    const ok = spawnSync(command, [...prefix, 'check', pack], { encoding: 'utf8' })
    assert.equal(ok.status, 0, `${command} check on an up-to-date pack: ${ok.stderr}`)
    writeFileSync(join(pack, 'generated', 'types.ts'), '// edited\n')
    const drift = spawnSync(command, [...prefix, 'check', pack], { encoding: 'utf8' })
    assert.equal(drift.status, 1, `${command} check on a drifted pack: ${drift.stderr}`)
    const fixed = spawnSync(command, [...prefix, 'build', pack], { encoding: 'utf8' })
    assert.equal(fixed.status, 0, `${command} build: ${fixed.stderr}`)
    assert.match(readFileSync(join(pack, 'generated', 'types.ts'), 'utf8'), /interface Note/)
    const file = join(pack, 'generated', 'pack.json')
    const diff = spawnSync(command, [...prefix, 'diff', file, file], { encoding: 'utf8' })
    assert.equal(diff.stdout, 'notes 0.1.0 -> 0.1.0: no changes\n', diff.stderr)
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}

// oxlint-disable-next-line no-console
console.log('pack-schema smoke: OK')
