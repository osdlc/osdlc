import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Ajv2020 } from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { compile, loadPack, mustCompile, type Ir, type LoadResult } from '../src/index.ts'

export const FIXTURES = join(import.meta.dirname, 'fixtures')
export const PATHS = {
  base: join(FIXTURES, 'base'),
  acme: join(FIXTURES, 'acme'),
  intent: join(FIXTURES, 'intent'),
}

/** The three fixture packs, compiled together. */
export function fixtureIr(): Ir {
  const packs = (['base', 'acme', 'intent'] as const).flatMap(
    (p) => loadPack(PATHS[p], { paths: PATHS }).packs,
  )
  return mustCompile(packs)
}

/** Write files under a fresh directory; returns it. Keys are paths: `a/pack.yaml`. */
export function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'pack-schema-'))
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true })
    writeFileSync(join(root, p), text)
  }
  return root
}

/**
 * Load pack `id` from a tree of packs, each `<id>/pack.yaml`, and compile what loaded. The
 * errors are the loader's, else the compiler's.
 */
export function loadTree(files: Record<string, string>, id: string): LoadResult & { ir?: Ir } {
  const root = tree(files)
  const ids = [...new Set(Object.keys(files).map((f) => f.split('/')[0]!))]
  const r = loadPack(join(root, id), {
    paths: Object.fromEntries(ids.map((i) => [i, join(root, i)])),
  })
  if (r.errors.length) return r
  const c = compile(r.packs)
  return { ...r, errors: c.errors, ir: c.ir }
}

/** An independent JSON Schema validator, so the emitted schema is checked by someone else's reading. */
export function ajv(): Ajv2020 {
  // strictRequired off: a rule's `then: { required: [p] }` names a property the `then`
  // subschema does not declare itself, which is how JSON Schema writes a conditional.
  const a = new Ajv2020({ strict: true, strictRequired: false, allErrors: true })
  addFormats.default(a)
  return a
}
