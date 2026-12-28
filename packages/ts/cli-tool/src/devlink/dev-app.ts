/**
 * The `dev` verbs as an app of the command model: `install`, `link`, `use`,
 * `off`, `status` and `history` over the functions of `ops.ts`. `cli.ts` loads
 * this module with a dynamic import. Nothing else may import it, or every run
 * of a tool loads zod (`tests/import-weight.test.ts`).
 */

import { dirname } from 'node:path'

import { shellQuote } from '@osdlc/command-seam/quote'
import { z } from 'zod'

import { UsageError, commandKit, defineApp, type App } from '../command/index.ts'
import type { CommandContext } from '../command/index.ts'
import type { RunOptions } from './cli.ts'
import { history, install, link, off, status, use, type OpOptions } from './ops.ts'
import { cwdDevVar, homeVar, projectVar, type ToolSpec } from './spec.ts'

const GLOBALS = {
  dryRun: { kind: 'boolean', help: 'report, write nothing' },
} as const

const LABEL = {
  kind: 'string',
  valueName: 'label',
  help: 'a name for the checkout, shown in the history',
} as const

const LinkSchema = z.object({
  checkout: z.string(),
  entry: z.string(),
  homePath: z.string(),
  previous: z.string().nullable(),
  branch: z.string().nullable(),
  head: z.string().nullable(),
  wrote: z.boolean(),
  dryRun: z.boolean(),
})

const OffSchema = z.object({
  homePath: z.string(),
  previous: z.string().nullable(),
  wrote: z.boolean(),
  dryRun: z.boolean(),
})

/** `use` links a checkout or clears the link: the fields of a link are there only for `checkout`. */
const UseSchema = OffSchema.extend({
  selected: z.enum(['checkout', 'canonical']),
  checkout: z.string().optional(),
  entry: z.string().optional(),
  branch: z.string().nullable().optional(),
  head: z.string().nullable().optional(),
})

const InstallSchema = z.object({
  binDir: z.string(),
  target: z.string(),
  links: z.array(
    z.object({
      name: z.string(),
      linkPath: z.string(),
      status: z.enum(['created', 'exists', 'replaced']),
    }),
  ),
  onPath: z.boolean(),
  dryRun: z.boolean(),
})

const SelectionSchema = z.discriminatedUnion('source', [
  z.object({
    source: z.literal('local'),
    checkout: z.null(),
    entry: z.null(),
    reason: z.string(),
    hint: z.string().optional(),
  }),
  z.object({
    source: z.enum(['env', 'cwd', 'link', 'project']),
    checkout: z.string(),
    entry: z.string(),
    reason: z.string(),
    runtime: z.enum(['bun', 'node']).optional(),
    version: z.string().nullable().optional(),
  }),
])

const StatusSchema = z.object({
  selection: SelectionSchema,
  env: z.object({ var: z.string(), value: z.string().nullable() }),
  cwd: z.object({ var: z.string(), checkout: z.string().nullable(), suppressed: z.boolean() }),
  link: z.object({
    path: z.string(),
    value: z.string().nullable(),
    valid: z.boolean(),
    suppressed: z.boolean(),
    legacy: z.string().nullable(),
  }),
  project: z.object({ var: z.string(), install: z.string().nullable(), suppressed: z.boolean() }),
  self: z.string().nullable(),
  history: z.object({ path: z.string(), entries: z.number().int() }),
  path: z.object({
    names: z.array(z.object({ name: z.string(), found: z.string().nullable() })),
  }),
  shim: z
    .object({
      path: z.string(),
      target: z.string(),
      targetExists: z.boolean(),
      checkout: z.string(),
      head: z.string().nullable(),
    })
    .nullable(),
})

const HistorySchema = z.object({
  checkouts: z.array(
    z.object({
      index: z.number().int(),
      checkout: z.string(),
      valid: z.boolean(),
      active: z.boolean(),
      lastEvent: z.enum(['link', 'use']),
      lastAt: z.string(),
      branch: z.string().nullable(),
      head: z.string().nullable(),
      label: z.string().nullable(),
      times: z.number().int(),
    }),
  ),
})

/**
 * The value of `--flag`, refused when it is empty or looks like another flag:
 * `--label --json` forgot the label.
 */
function valueOf(flag: string, value: string | undefined): string | undefined {
  if (value === '' || value?.startsWith('-') === true) {
    throw new UsageError(`${flag} needs a value that is not empty and does not start with -`)
  }
  return value
}

/**
 * Refuses words after `--`. Ignored, they would turn `link -- <path>` into a
 * link to this checkout, and `link <path> -- --dry-run` into a write.
 */
function noRest(verb: string, rest: readonly string[]): void {
  if (rest.length > 0) throw new UsageError(`dev ${verb} takes no words after --`)
}

/**
 * `<tool> dev` as an app. `opts` is what {@link runDevCli} was given; the
 * working directory and the environment come from the context of each run.
 * @internal
 */
export function devApp(spec: ToolSpec, opts: RunOptions = {}): App {
  const kit = commandKit({ globals: GLOBALS })
  const ops = (ctx: CommandContext, dryRun: boolean): OpOptions => ({
    ...opts,
    cwd: ctx.cwd,
    env: ctx.env,
    dryRun: dryRun || opts.dryRun === true,
  })
  const n = spec.name

  return defineApp({
    name: `${n} dev`,
    version: opts.version ?? 'unknown',
    summary: `run ${n} from a development checkout`,
    description: order(spec),
    globals: GLOBALS,
    commands: {
      install: kit.command({
        summary: "put a shim for a checkout's launcher onto PATH",
        positionals: [{ name: 'path', help: 'the checkout (default: this one)' }],
        flags: {
          binDir: {
            kind: 'string',
            valueName: 'dir',
            help: 'where the shim goes (default: $XDG_BIN_HOME when absolute, else ~/.local/bin)',
          },
        },
        output: InstallSchema,
        kind: 'dev-install',
        run({ flags, globals, positionals, rest }, ctx) {
          noRest('install', rest)
          const binDir = valueOf('--bin-dir', flags.binDir)
          const checkout = positionals[0] ?? opts.self
          if (checkout === undefined || checkout === null) {
            throw new UsageError('no checkout to install from; pass a path')
          }
          return install(spec, { checkout, binDir }, ops(ctx, globals.dryRun))
        },
        text(out) {
          const rows = out.links.map((l) => `${l.linkPath} → ${out.target} (${l.status})`)
          const warn = out.onPath
            ? ''
            : `warning: ${out.binDir} is not on your PATH — add it so '${n}' resolves here.\n`
          return `${rows.join('\n')}${suffix(out.dryRun)}\n${warn}`
        },
      }),
      link: kit.command({
        summary: `make a checkout the one every '${n}' runs`,
        positionals: [
          { name: 'path', help: 'the checkout (default: the one above the cwd, else this one)' },
        ],
        flags: { label: LABEL },
        output: LinkSchema,
        kind: 'dev-link',
        run({ flags, globals, positionals, rest }, ctx) {
          noRest('link', rest)
          const label = valueOf('--label', flags.label)
          return link(spec, { checkout: positionals[0], label }, ops(ctx, globals.dryRun))
        },
        text: (out) => renderLinked(spec, out),
      }),
      use: kit.command({
        summary: 'switch to a checkout linked before, a path, or the canonical install',
        positionals: [
          {
            name: 'target',
            required: true,
            help: "#N for history entry N, a path, or 'canonical' for the install",
          },
        ],
        flags: { label: LABEL },
        output: UseSchema,
        kind: 'dev-use',
        run({ flags, globals, positionals, rest }, ctx) {
          noRest('use', rest)
          const label = valueOf('--label', flags.label)
          const target = positionals[0]!
          // `kind` is the document's own key, so what was selected is `selected`.
          const { kind: selected, ...out } = use(spec, { target, label }, ops(ctx, globals.dryRun))
          return { selected, ...out }
        },
        text(out) {
          const { checkout, entry, branch = null, head = null } = out
          return checkout === undefined || entry === undefined
            ? renderOff(spec, out)
            : renderLinked(spec, { checkout, entry, branch, head, dryRun: out.dryRun })
        },
      }),
      off: kit.command({
        summary: 'go back to the canonical install',
        output: OffSchema,
        kind: 'dev-off',
        run({ globals, rest }, ctx) {
          noRest('off', rest)
          return off(spec, ops(ctx, globals.dryRun))
        },
        text: (out) => renderOff(spec, out),
      }),
      status: kit.command({
        summary: 'show which checkout runs now, and why',
        description: `'${n} --where' asks the running process instead.`,
        output: StatusSchema,
        kind: 'dev-status',
        readOnly: true,
        run({ globals, rest }, ctx) {
          noRest('status', rest)
          return status(spec, ops(ctx, globals.dryRun))
        },
        text: (out) => renderStatus(spec, out),
      }),
      history: kit.command({
        summary: 'list every checkout ever linked, most recent first',
        output: HistorySchema,
        kind: 'dev-history',
        items: { field: 'checkouts', kind: 'dev-checkout' },
        readOnly: true,
        run({ globals, rest }, ctx) {
          noRest('history', rest)
          return { checkouts: history(spec, ops(ctx, globals.dryRun)) }
        },
        text: (out) => renderHistory(out.checkouts),
      }),
    },
  })
}

function suffix(dryRun: boolean): string {
  return dryRun ? ' (dry-run, nothing written)' : ''
}

/** The layers the spec has on, in order: the long description of the help. */
function order(spec: ToolSpec): string {
  const first = `Resolution order, first hit wins: \$${homeVar(spec)}`
  const cwd = `a checkout above the cwd (\$${cwdDevVar(spec)}=0 turns that off)`
  if (spec.packageName !== undefined && spec.projectLayer === true) {
    const rest = `the linked checkout, a copy in the project's node_modules (\$${projectVar(spec)}=0 turns that off), the local install.`
    return spec.cwdLayer === true ? `${first}, ${cwd}, ${rest}` : `${first}, ${rest}`
  }
  return spec.cwdLayer === true
    ? `${first}, ${cwd}, the linked checkout, the local install.`
    : `${first}, the linked checkout, the local install.`
}

function renderLinked(
  spec: ToolSpec,
  out: Pick<z.output<typeof LinkSchema>, 'checkout' | 'entry' | 'branch' | 'head' | 'dryRun'>,
): string {
  const { checkout, entry, branch, head } = out
  const at =
    branch !== null || head !== null ? ` [${[branch, head].filter(Boolean).join(' @ ')}]` : ''
  return (
    `${spec.name} now runs ${entry}${suffix(out.dryRun)}\n` +
    `  checkout: ${checkout}${at}\n` +
    `  '${spec.name} dev off' returns to the local install; '${spec.name} dev history' lists every link.\n`
  )
}

function renderOff(
  spec: ToolSpec,
  { previous, dryRun }: { previous: string | null; dryRun: boolean },
): string {
  return previous === null
    ? `no checkout was linked; ${spec.name} already runs the local install.${suffix(dryRun)}\n`
    : `unlinked ${previous}${suffix(dryRun)}\n${spec.name} runs the local install.\n`
}

function renderStatus(spec: ToolSpec, s: z.output<typeof StatusSchema>): string {
  const sel = s.selection
  const active =
    sel.source === 'local'
      ? `local (${sel.reason})`
      : `${sel.source} → ${sel.entry} (${sel.reason})`
  const cwdLine =
    s.cwd.checkout === null
      ? '(not inside a checkout)'
      : `${s.cwd.checkout}${s.cwd.suppressed ? ' (suppressed)' : ''}`
  const linkLine =
    s.link.value === null
      ? '(unset)'
      : `${s.link.value}${s.link.valid ? '' : ' (invalid — no longer a checkout)'}${s.link.suppressed ? ' (suppressed)' : ''}`
  const names = s.path.names.map((n) => `${n.name}: ${n.found ?? '(not on PATH)'}`).join(', ')
  return (
    `active: ${active}\n` +
    `  ${s.env.var}: ${s.env.value ?? '(unset)'}\n` +
    // A spec without the cwd layer never looks there, so the line is left out.
    (spec.cwdLayer === true ? `  cwd:      ${cwdLine}\n` : '') +
    // The same for a spec without the project layer.
    (spec.packageName !== undefined && spec.projectLayer === true
      ? `  project:  ${s.project.install ?? '(no copy in node_modules above cwd)'}${s.project.suppressed ? ' (suppressed)' : ''}\n`
      : '') +
    `  link:     ${s.link.path} = ${linkLine}\n` +
    `  self:     ${s.self ?? '(not inside a checkout)'}\n` +
    `  history:  ${s.history.entries} checkout(s) in ${s.history.path}\n` +
    `  PATH:     ${names}\n` +
    (s.link.legacy !== null
      ? `note: an old link file is at ${s.link.legacy}; this release reads ${s.link.path}.\n` +
        `  move it: mkdir -p ${shellQuote(dirname(s.link.path))} && mv ${shellQuote(s.link.legacy)} ${shellQuote(s.link.path)}\n`
      : '')
  )
}

function renderHistory(rows: ReturnType<typeof history>): string {
  if (rows.length === 0) return 'no checkouts have been linked yet.\n'
  return (
    rows
      .map((r) => {
        const mark = r.active ? '*' : ' '
        const at = [r.branch, r.head].filter(Boolean).join(' @ ')
        const flags = [r.valid ? '' : 'missing', r.label ?? ''].filter(Boolean).join(', ')
        return `${mark} #${r.index}  ${r.checkout}${at ? `  [${at}]` : ''}  ${r.lastEvent} ${r.lastAt}${flags ? `  (${flags})` : ''}`
      })
      .join('\n') +
    "\n\n* = active. 'dev use #N' switches; 'dev use canonical' returns to the local install.\n"
  )
}
