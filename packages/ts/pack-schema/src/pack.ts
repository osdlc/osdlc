/**
 * A pack's declarations after loading: shorthand expanded, includes merged and every name
 * qualified as `<pack>.<Name>`. `generated/pack.json` holds exactly this, so a pack loaded
 * from its YAML and one loaded from its `pack.json` are the same value.
 */

/** A pack id: lowercase letters, digits and `-`. Also the prefix of a key an augment adds. */
export const PACK_ID_SOURCE = '[a-z][a-z0-9-]*'

/** How a kind's refs are written: the bare id, or a wikilink. */
export const LINKS = ['id', 'wikilink'] as const
/**
 * How a kind spells references to other documents: by bare `id` or as a `wikilink`.
 *
 * @experimental
 */
export type Links = (typeof LINKS)[number]

/**
 * The types every pack can use without declaring them.
 *
 * @experimental
 */
export const BUILTIN_TYPES = ['string', 'integer', 'number', 'boolean'] as const

export const isBuiltin = (type: string): boolean =>
  (BUILTIN_TYPES as readonly string[]).includes(type)

/**
 * A value `const`, `default` and `where` compare against.
 *
 * @experimental
 */
export type Scalar = string | number | boolean | null

/**
 * The constraints a property spec may carry, each the JSON Schema keyword of the same name.
 *
 * @experimental
 */
export interface Constraints {
  pattern?: string
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
  minItems?: number
  maxItems?: number
  /** No two items equal (JSON Schema `uniqueItems`). */
  unique?: boolean
  /** `date`, `date-time` (RFC 3339) or `uri` (RFC 3986, with a scheme). */
  format?: string
}

/** What each constraint applies to: compile checks it, the emitters copy the keyword. */
export const CONSTRAINT_BASE = {
  pattern: 'string',
  minLength: 'string',
  maxLength: 'string',
  format: 'string',
  minimum: 'number',
  maximum: 'number',
  minItems: 'list',
  maxItems: 'list',
  unique: 'list',
} as const satisfies Record<keyof Constraints, string>

/**
 * A ref's target, or a relation's end, that admits any kind.
 *
 * @experimental
 */
export const ANY_KIND = '*'

/**
 * One value's shape: exactly one of `type`, `enum`, `const`, `list`, `map` or `ref`, plus
 * constraints. `type` is a built-in (`string`, `integer`, `number`, `boolean`) or a
 * qualified record or alias name; `enum` is a qualified enum name or an inline list of
 * values; `ref` names the kinds the value points at, or is `['*']` for any kind.
 *
 * @experimental
 */
export interface Spec extends Constraints {
  type?: string
  enum?: string | string[]
  const?: Scalar
  list?: Spec
  map?: Spec
  ref?: string[]
  /**
   * On a ref: the qualified name of the relation it stores, in place of `<kind>.<prop>`. One of
   * another pack must be declared there.
   */
  relation?: string
  /** On a ref: the relation's name read from the target back to the holder. */
  inverse?: string
  /** `null` is a value too. */
  nullable?: boolean
  description?: string
}

/**
 * A property of a record, kind or relation: a spec, whether it is required, its default.
 *
 * @experimental
 */
export interface Prop extends Spec {
  required?: boolean
  default?: unknown
}

/**
 * Which properties a rule compares, and the value or values each must have.
 *
 * @experimental
 */
export type Where = Record<string, Scalar | Scalar[]>

/**
 * A cross-field rule. Each names the property it constrains.
 *
 * @experimental
 */
export type Rule =
  | { requiredWhen: { prop: string; where: Where; message?: string } }
  | { allowedWhen: { prop: string; where: Where; message?: string } }
  | { forbiddenWhen: { prop: string; where: Where; message?: string } }
  | { matchesWhen: { prop: string; where: Where; spec: Spec; message?: string } }
  | {
      contains: { prop: string; pattern: string; min?: number; max?: number; message?: string }
    }

/** The spec a rule narrows its prop to: only `matchesWhen` holds one. */
export function ruleSpec(rule: Rule): Spec | undefined {
  return 'matchesWhen' in rule ? rule.matchesWhen.spec : undefined
}

/**
 * A named record: properties in order, mixed in from `extends` first. Everything is
 * inherited: props, rules and `strict`, which a record may set to override its bases'.
 *
 * @experimental
 */
export interface RecordDecl {
  description?: string
  extends?: string[]
  strict?: boolean
  props: Record<string, Prop>
  rules?: Rule[]
}

/**
 * A body section a markdown document must or may carry.
 *
 * @experimental
 */
export interface Section {
  name: string
  optional?: boolean
  aliases?: string[]
}

/**
 * How a kind is kept as a markdown file. Carried into the IR; this package does not check bodies.
 *
 * @experimental
 */
export interface DocumentSpec {
  /** The value of the `type` key that names this kind in a document; compile adds the prop. */
  type?: string
  /** The folder a corpus keeps these documents in, its corpus-schema type name; default `type`. */
  folder?: string
  /**
   * The name of the file that holds a record kept in a folder of its own, such as `README.md`
   * for `D-0001-a-slug/README.md`: corpus-schema's `x-record-file`. Unset, a record folder's
   * file is named after the folder.
   */
  recordFile?: string
  /** `id` (the default): a ref is the bare id. `wikilink`: a ref is `[[<id>(-slug)?]]`. */
  links?: Links
  /**
   * Whether a ref may name a record of another project, as `<project>:<id>`: `[[dev:S-0001]]`
   * under `wikilink`. The id is checked against the ref's kinds as any other; whether the
   * project and the record exist is the store's to say.
   */
  crossProject?: boolean
  /**
   * `order`: `strict`, sections in declared order, or `none`. `allowUnknown`: whether
   * sections the list does not name may appear.
   */
  body?: { order: 'strict' | 'none'; allowUnknown: boolean; sections: Section[] }
}

/**
 * A kind: a record that is also a node type of the graph.
 *
 * @experimental
 */
export interface KindDecl extends RecordDecl {
  /** The version of the kind's shape, which a document may record; any string. */
  version?: string
  meta?: Record<string, unknown>
  document?: DocumentSpec
}

/**
 * One value of an enum: the value, a description and free-form `meta`.
 *
 * @experimental
 */
export interface EnumValue {
  value: string
  description?: string
  /** Free-form; carried into the IR untouched, as a kind's is. */
  meta?: Record<string, unknown>
}

/**
 * A graph relation between kinds.
 *
 * @experimental
 */
export interface RelationDecl {
  description?: string
  /** Kinds, or `['*']` for any kind. */
  from: string[]
  to: string[]
  inverse?: string
  props?: Record<string, Prop>
  meta?: Record<string, unknown>
}

/**
 * A pack as the loader reads it: its id and version, the packs it requires, and every declaration it makes.
 *
 * @experimental
 */
export interface Pack {
  pack: string
  version: string
  description?: string
  /** Required packs by id, each a semver range. */
  requires: Record<string, string>
  records: Record<string, RecordDecl>
  /** Named specs; a `type:` names a record or an alias, so the two share one namespace. */
  aliases: Record<string, Spec>
  enums: Record<string, EnumValue[]>
  kinds: Record<string, KindDecl>
  relations: Record<string, RelationDecl>
  /**
   * Properties added to another pack's kind or record, keyed by its qualified name. Each
   * prop is keyed `<pack>.<prop>`, so a reader without this pack can tell it apart.
   */
  augment: Record<string, { props: Record<string, Prop> }>
}

/**
 * A load or compile error: the file, the path inside it, and the reason.
 *
 * @experimental
 */
export interface SchemaError {
  /** The file, or `pack <id>` for a pack compile was given without one (not from `loadPack`). */
  file: string
  path: string
  message: string
}

/**
 * The files declarations were read from, so a compile error can name one. Keyed by object:
 * `loadPack` records them and `compile` reads them, so a copy of a loaded `Pack` compiles
 * with `pack <id>` in place of its files.
 */
const origins = new WeakMap<object, string>()

export const setOrigin = (decl: object, file: string): void => void origins.set(decl, file)

export const originOf = (decl: object, fallback: string): string => origins.get(decl) ?? fallback
