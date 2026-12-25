/**
 * The pack file format: the shape of `pack.yaml` and of the files it includes, checked with
 * zod, and the step that turns a checked file into a {@link Pack} with shorthand expanded.
 * Names stay as written here; `load.ts` qualifies them.
 */
import semver from 'semver'
import { z } from 'zod'
import { ANY_KIND, LINKS, PACK_ID_SOURCE } from './pack.ts'
import type {
  DocumentSpec,
  EnumValue,
  KindDecl,
  Pack,
  Prop,
  RecordDecl,
  RelationDecl,
  Section,
  Spec,
} from './pack.ts'

/** A pack id that cannot be used, because `@osdlc/pack-<id>` would be this package. */
export const RESERVED_PACK_ID = 'schema'
export const PACK_ID = new RegExp(`^${PACK_ID_SOURCE}$`)
/** Kinds and relations: lowercase, `_` between words. */
export const LOWER_NAME = /^[a-z][a-z0-9_]*$/
/** Types and enums: PascalCase. */
export const UPPER_NAME = /^[A-Z][A-Za-z0-9]*$/
/** A prop as declared. One `augment` adds is keyed `<pack>.<prop>` at load. */
const PROP_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
/** A name, optionally qualified by its pack. */
const qualified = (local: string) => new RegExp(`^([a-z][a-z0-9-]*\\.)?${local}$`)
/** A reference to a declaration. */
const REFERENCE = qualified('[A-Za-z][A-Za-z0-9_]*')
/** A ref's relation: this pack's, or one a pack it requires declares, qualified. */
const RELATION_REFERENCE = qualified('[a-z][a-z0-9_]*')
/** A document binding's folder: lowercase letters, digits, `-` and `_`. */
const FOLDER = /^[a-z0-9][a-z0-9_-]*$/
/** A record folder's file: a file name with no path, ending `.md`, `.yaml` or `.json`. */
const RECORD_FILE = /^[^/\\]+\.(?:md|yaml|json)$/

const name = (re: RegExp, what: string) => z.string().regex(re, `not a valid ${what} name`)
const reference = name(REFERENCE, 'declaration')
const oneOrMany = <T extends z.ZodType>(t: T) => z.union([t, z.array(t).min(1)])
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()])

/** The keys that say what a spec is; a spec has exactly one. */
export const FORMS = ['type', 'enum', 'const', 'list', 'map', 'ref'] as const

/** The constraint keys, which must be those of `CONSTRAINT_BASE` (a test holds them equal). */
export const SPEC_CONSTRAINTS = {
  pattern: z.string().optional(),
  minLength: z.int().min(0).optional(),
  maxLength: z.int().min(0).optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  minItems: z.int().min(0).optional(),
  maxItems: z.int().min(0).optional(),
  unique: z.boolean().optional(),
  format: z.enum(['date', 'date-time', 'uri']).optional(),
}

const constraints = {
  ...SPEC_CONSTRAINTS,
  nullable: z.boolean().optional(),
  relation: name(RELATION_REFERENCE, 'relation').optional(),
  inverse: name(LOWER_NAME, 'relation').optional(),
  description: z.string().optional(),
}

function oneForm(spec: Record<string, unknown>, ctx: z.RefinementCtx): void {
  const found = FORMS.filter((k) => spec[k] !== undefined)
  if (found.length !== 1)
    ctx.addIssue({
      code: 'custom',
      message: `a spec has exactly one of ${FORMS.join(', ')}; found ${found.length ? found.join(', ') : 'none'}`,
    })
}

interface RawSpec {
  type?: string | undefined
  enum?: string | string[] | undefined
  const?: z.infer<typeof scalar> | undefined
  list?: RawSpec | undefined
  map?: RawSpec | undefined
  ref?: string | string[] | undefined
}

/** `relation` and `inverse` name the edge a ref stores; on any other form they mean nothing. */
function refOnly(spec: Record<string, unknown>, ctx: z.RefinementCtx): void {
  if (spec.ref === undefined)
    for (const k of ['relation', 'inverse'])
      if (spec[k] !== undefined)
        ctx.addIssue({ code: 'custom', message: `'${k}' applies to a ref` })
}

/** The kinds a ref or a relation's end names: some kinds, or `'*'` for any. */
const kinds = z.union([z.literal(ANY_KIND), oneOrMany(reference)])

/** The forms but `list` and `map`, which recurse. */
const forms = {
  type: reference.optional(),
  enum: z.union([reference, z.array(z.string()).min(1)]).optional(),
  const: scalar.optional(),
  ref: kinds.optional(),
}

const SpecFile: z.ZodType<RawSpec & Record<string, unknown>> = z
  .object({
    ...forms,
    get list() {
      return SpecFile.optional()
    },
    get map() {
      return SpecFile.optional()
    },
    ...constraints,
  })
  .strict()
  .superRefine(oneForm)
  .superRefine(refOnly)

const PropFile = z
  .object({
    ...forms,
    list: SpecFile.optional(),
    map: SpecFile.optional(),
    ...constraints,
    required: z.boolean().optional(),
    default: z.unknown().optional(),
  })
  .strict()
  .superRefine(oneForm)
  .superRefine(refOnly)

const prop = name(PROP_NAME, 'property')
const PropsFile = z.record(prop, PropFile)
const where = z.record(prop, z.union([scalar, z.array(scalar).min(1)]))
const message = z.string().optional()
const when = z.object({ prop, where, message }).strict().optional()

const RuleFile = z
  .object({
    requiredWhen: when,
    allowedWhen: when,
    forbiddenWhen: when,
    matchesWhen: z.object({ prop, where, spec: SpecFile, message }).strict().optional(),
    contains: z
      .object({
        prop,
        pattern: z.string(),
        min: z.int().min(0).optional(),
        max: z.int().min(0).optional(),
        message,
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine(
    (r) => Object.keys(r).length === 1,
    'a rule has exactly one of requiredWhen, allowedWhen, forbiddenWhen, matchesWhen, contains',
  )

const recordShape = {
  description: z.string().optional(),
  extends: oneOrMany(reference).optional(),
  strict: z.boolean().optional(),
  props: PropsFile.default({}),
  rules: z.array(RuleFile).optional(),
}

const RecordFile = z.object(recordShape).strict()

const SectionFile = z.union([
  z.string(),
  z
    .object({
      name: z.string(),
      optional: z.boolean().optional(),
      aliases: z.array(z.string()).optional(),
    })
    .strict(),
])

const KindFile = z
  .object({
    ...recordShape,
    version: z.string().min(1).optional(),
    meta: z.record(z.string(), z.unknown()).optional(),
    document: z
      .object({
        type: z.string().min(1).optional(),
        folder: name(FOLDER, 'folder').optional(),
        recordFile: z
          .string()
          .regex(RECORD_FILE, 'not a file name ending .md, .yaml or .json')
          .optional(),
        links: z.enum(LINKS).optional(),
        crossProject: z.boolean().optional(),
        body: z
          .object({
            order: z.enum(['strict', 'none']),
            allowUnknown: z.boolean(),
            sections: z.array(SectionFile),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict()

const EnumFile = z
  .array(
    z.union([
      z.string(),
      z
        .object({
          value: z.string(),
          description: z.string().optional(),
          meta: z.record(z.string(), z.unknown()).optional(),
        })
        .strict(),
    ]),
  )
  .min(1)

const RelationFile = z
  .object({
    description: z.string().optional(),
    from: kinds,
    to: kinds,
    inverse: name(LOWER_NAME, 'relation').optional(),
    props: PropsFile.optional(),
    meta: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()

const declarations = {
  records: z.record(name(UPPER_NAME, 'record'), RecordFile).optional(),
  aliases: z.record(name(UPPER_NAME, 'alias'), SpecFile).optional(),
  enums: z.record(name(UPPER_NAME, 'enum'), EnumFile).optional(),
  kinds: z.record(name(LOWER_NAME, 'kind'), KindFile).optional(),
  relations: z.record(name(LOWER_NAME, 'relation'), RelationFile).optional(),
  augment: z.record(reference, z.object({ props: PropsFile }).strict()).optional(),
}

/**
 * A pack id. `schema` is reserved: a pack `schema` would ship as `@osdlc/pack-schema`, the name
 * of this package.
 */
const packId = name(PACK_ID, 'pack').refine((id) => id !== RESERVED_PACK_ID, {
  message: `the pack id '${RESERVED_PACK_ID}' is reserved: @osdlc/pack-${RESERVED_PACK_ID} is this tool`,
})

/** `pack.yaml`. */
export const PackFile = z
  .object({
    pack: packId,
    version: z.string().refine((v) => semver.valid(v) !== null, 'not a semver version'),
    description: z.string().optional(),
    requires: z
      .record(
        packId,
        z.string().refine((r) => semver.validRange(r) !== null, 'not a semver range'),
      )
      .optional(),
    include: z.array(z.string()).optional(),
    ...declarations,
  })
  .strict()

/** A file `include` names: declarations only. */
export const IncludeFile = z.object(declarations).strict()

/**
 * The shape zod has checked, read loosely: zod drops absent keys, so the result has the
 * optional keys of {@link Pack} without `undefined` values.
 */
type Raw = Record<string, unknown>

const list = (v: unknown): string[] => (Array.isArray(v) ? v : [v]) as string[]
const entries = (o: unknown) => Object.entries((o ?? {}) as Record<string, Raw>)
const mapValues = <B>(o: unknown, f: (v: Raw) => B): Record<string, B> =>
  Object.fromEntries(entries(o).map(([k, v]) => [k, f(v)]))

function spec<S extends Spec>(raw: Raw): S {
  const out = { ...raw }
  if (raw.ref !== undefined) out.ref = list(raw.ref)
  if (raw.list !== undefined) out.list = spec(raw.list as Raw)
  if (raw.map !== undefined) out.map = spec(raw.map as Raw)
  return out as unknown as S
}

const props = (o: unknown): Record<string, Prop> => mapValues(o, (p) => spec<Prop>(p))

function record(raw: Raw): RecordDecl {
  const out: Raw = { ...raw, props: props(raw.props) }
  if (raw.extends !== undefined) out.extends = list(raw.extends)
  if (raw.rules !== undefined)
    out.rules = (raw.rules as Raw[]).map((r) => {
      const m = r.matchesWhen as Raw | undefined
      return m ? { matchesWhen: { ...m, spec: spec(m.spec as Raw) } } : r
    })
  return out as unknown as RecordDecl
}

function kind(raw: Raw): KindDecl {
  const out = record(raw) as KindDecl
  const body = (raw.document as DocumentSpec | undefined)?.body
  if (body)
    out.document = {
      ...out.document,
      body: { ...body, sections: (body.sections as (string | Section)[]).map(section) },
    }
  return out
}

const section = (s: string | Section): Section => (typeof s === 'string' ? { name: s } : s)

/** The declarations of a checked file, shorthand expanded. Names are as written. */
export function normalize(
  d: Raw,
): Pick<Pack, 'records' | 'aliases' | 'enums' | 'kinds' | 'relations' | 'augment'> {
  return {
    records: mapValues(d.records, record),
    aliases: mapValues(d.aliases, (a) => spec(a)),
    enums: mapValues(d.enums, (values) =>
      (values as unknown as (string | EnumValue)[]).map((v) =>
        typeof v === 'string' ? { value: v } : v,
      ),
    ),
    kinds: mapValues(d.kinds, kind),
    relations: mapValues(d.relations, (r) => {
      const out = { ...r, from: list(r.from), to: list(r.to) } as Raw
      if (r.props !== undefined) out.props = props(r.props)
      return out as unknown as RelationDecl
    }),
    augment: mapValues(d.augment, (e) => ({ props: props(e.props) })),
  }
}
