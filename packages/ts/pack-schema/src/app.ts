/**
 * The `pack-schema` command line: `build` and `check` over one pack directory, `corpus`,
 * which writes or checks the pack's corpus-schema profile, and `diff`, which compares two versions
 * of a pack.
 */
import { resolve } from 'node:path'
import { CommandError, commandKit, defineApp, outcome } from '@osdlc/cli-tool/command'
import semver from 'semver'
import { z } from 'zod'
import { build, buildCorpus, outOfDate } from './build.ts'
import { BUMPS, diffPacks, LEVELS } from './diff.ts'
import { readBuilt } from './load.ts'
import { LINKS, type Links, type Pack, type SchemaError } from './pack.ts'
import { VERSION } from './version.generated.ts'

const { command } = commandKit({ globals: {} })

const output = z.object({
  dir: z.string(),
  files: z.array(z.object({ path: z.string(), status: z.string() })),
  errors: z.array(z.object({ file: z.string(), path: z.string(), message: z.string() })),
  warnings: z.array(z.string()).optional(),
})

/** `--pack id=dir` pairs as a path map. */
function paths(pairs: string[] | undefined, cwd: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const p of pairs ?? []) {
    const i = p.indexOf('=')
    if (i < 1) throw new CommandError(`--pack wants id=dir, not ${p}`, { exit: 2 })
    out[p.slice(0, i)] = resolve(cwd, p.slice(i + 1))
  }
  return out
}

const warned = (o: z.infer<typeof output>) =>
  (o.warnings ?? []).map((w) => `warning: ${w}\n`).join('')

const text = (o: z.infer<typeof output>) =>
  o.errors.length
    ? o.errors.map((e) => `${e.file}: ${e.path || '(file)'}: ${e.message}\n`).join('')
    : o.files
        .filter((f) => f.status !== 'unchanged')
        .map((f) => `${f.status} ${f.path}\n`)
        .join('') + warned(o) || `${o.dir}: up to date\n`

const buildCommand = (check: boolean) =>
  command({
    summary: check
      ? "report where a pack's generated/ differs from a build, writing nothing"
      : "write a pack's generated/: pack.json, packs.ts, types.ts, index.ts and schema/<kind>.schema.json",
    positionals: [{ name: 'dir', required: true, help: 'the pack directory, holding pack.yaml' }],
    flags: {
      pack: {
        kind: 'list',
        valueName: 'id=dir',
        help: 'where a required pack is, before Node resolution of @osdlc/pack-<id>',
      },
    },
    output,
    kind: check ? 'checked' : 'built',
    run: ({ flags, positionals }, ctx) => {
      const dir = resolve(ctx.cwd, positionals[0]!)
      const r = build(dir, { check, paths: paths(flags.pack, ctx.cwd) })
      const out = { dir, files: r.files, errors: r.errors, warnings: r.warnings }
      return r.errors.length || (check && outOfDate(r)) ? outcome(out, 1) : out
    },
    text,
  })

const corpusCommand = command({
  summary:
    "write a pack's corpus-schema profile: a corpus of types, one per kind that has a folder",
  positionals: [{ name: 'dir', required: true, help: 'the pack directory, holding pack.yaml' }],
  flags: {
    out: {
      kind: 'string',
      valueName: 'dir',
      required: true,
      help: 'the profile folder; the build removes the generated files it no longer writes, and no other file',
    },
    check: {
      kind: 'boolean',
      help: 'report where the folder differs from a build, writing nothing',
    },
    inline: {
      kind: 'boolean',
      help: 'hold the types of every pack the pack requires, in place of extends',
    },
    links: {
      kind: 'enum',
      choices: LINKS,
      valueName: 'form',
      help: "how refs are written, in place of each kind's document.links",
    },
    pack: {
      kind: 'list',
      valueName: 'id=dir',
      help: 'where a required pack is, before Node resolution of @osdlc/pack-<id>',
    },
  },
  output,
  kind: 'built',
  run: ({ flags, positionals }, ctx) => {
    const dir = resolve(ctx.cwd, positionals[0]!)
    const out = resolve(ctx.cwd, flags.out!)
    const r = buildCorpus(dir, out, {
      check: flags.check,
      inline: flags.inline,
      ...(flags.links !== undefined && { links: flags.links as Links }),
      paths: paths(flags.pack, ctx.cwd),
    })
    const o = { dir: out, files: r.files, errors: r.errors, warnings: r.warnings }
    return r.errors.length || (flags.check && outOfDate(r)) ? outcome(o, 1) : o
  },
  text,
})

/** A `pack.json` to compare. One that cannot be read says nothing about a bump, so it exits 2. */
function readVersion(file: string): Pack {
  const errors: SchemaError[] = []
  const pack = readBuilt(file, errors)
  if (!pack)
    throw new CommandError(
      errors.map((e) => `${e.file}: ${e.path || '(file)'}: ${e.message}`).join('\n'),
      { exit: 2 },
    )
  if (semver.valid(pack.version) === null)
    throw new CommandError(`${file}: version: '${pack.version}' is not a semver version`, {
      exit: 2,
    })
  return pack
}

const diffCommand = command({
  summary:
    'list what changed between two versions of a pack, and exit 1 when the new version is too small a bump',
  positionals: [
    { name: 'old', required: true, help: 'the pack.json of the published version' },
    { name: 'new', required: true, help: 'the pack.json to release' },
  ],
  flags: {},
  output: z.object({
    pack: z.string(),
    from: z.string(),
    to: z.string(),
    changes: z.array(z.object({ level: z.enum(LEVELS), path: z.string(), message: z.string() })),
    bump: z.enum(BUMPS),
    needs: z.string(),
    ok: z.boolean(),
  }),
  kind: 'compared',
  run: ({ positionals }, ctx) => {
    const [from, to] = [0, 1].map((i) => readVersion(resolve(ctx.cwd, positionals[i]!))) as [
      Pack,
      Pack,
    ]
    if (from.pack !== to.pack)
      throw new CommandError(`two packs, not two versions of one: ${from.pack} and ${to.pack}`, {
        exit: 2,
      })
    const out = { pack: from.pack, from: from.version, to: to.version, ...diffPacks(from, to) }
    return out.ok ? out : outcome(out, 1)
  },
  text: (o) =>
    o.changes.map((c) => `${c.level} ${c.path || '(pack)'}: ${c.message}\n`).join('') +
    `${o.pack} ${o.from} -> ${o.to}: ${
      o.bump === 'none' ? 'no changes' : `needs a ${o.bump} bump, ${o.needs} or later`
    }${o.ok ? '' : `; ${o.to} is too small`}\n`,
})

export const app = defineApp({
  name: 'pack-schema',
  version: VERSION,
  summary:
    'build and check the generated files and the corpus-schema profile of a pack, and compare two versions of one',
  globals: {},
  commands: {
    build: buildCommand(false),
    check: buildCommand(true),
    corpus: corpusCommand,
    diff: diffCommand,
  },
})
