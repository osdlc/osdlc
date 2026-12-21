/**
 * Name helpers and the alias test the compiler, the validator and the emitters share. Not part
 * of the public API: `index.ts` and the `./ir` entry do not export them.
 */
import type { AliasDef, Ir, RecordDef } from './ir.ts'
import { PACK_ID_SOURCE } from './pack.ts'

/** Whether a named type is an alias of a spec, not a record. */
export const isAlias = (t: AliasDef | RecordDef): t is AliasDef => 'spec' in t

/** The pack of a qualified name: `base.Document` is `base`. */
export const packOf = (qualified: string): string => qualified.slice(0, qualified.indexOf('.'))

/**
 * The source of a pattern that matches a key `<pack>.<prop>` whose pack `ir` does not hold:
 * a key an augment this reader lacks adds, which a strict record lets through.
 */
export const foreignKeySource = (ir: Ir): string =>
  `^(?!(?:${Object.keys(ir.packs).join('|')})\\.)${PACK_ID_SOURCE}\\.`

/** Whether `key` is `<pack>.<prop>` of a pack `ir` does not hold. */
export function foreignKey(ir: Ir): (key: string) => boolean {
  const re = new RegExp(foreignKeySource(ir), 'u')
  return (key) => re.test(key)
}

/** PascalCase of a lowercase name, as emitted TypeScript names a kind: `depends_on` is `DependsOn`. */
export const pascal = (name: string): string =>
  name.replace(/(^|_)([a-z0-9])/g, (_, __, c: string) => c.toUpperCase())
