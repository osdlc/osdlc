/**
 * The repository-trust gate of a standalone run, over `@osdlc/trust-repo`.
 *
 * These `pr_update` keys make the tool run a command, or an agent that can run
 * tools, chosen by the repository it is acting on: `lockfile_install`,
 * `resolvers[].run`, `repair.command`, `repair.agent`, `test_command`,
 * `verify: detect`, whose command the repository's own files choose, and a
 * `repair.mode` other than `headless`, which runs the agent attended. A
 * setting the repository itself can write cannot authorize running it. So a
 * value from the project config file needs consent: `--trust` for one run, or
 * a trust recorded with `pr-update trust`. A value from the `.local` overlay is
 * the person's own and needs no consent, and a project command the overlay
 * turns off (`agent: null`, `resolvers: []`) never runs, so it needs none. The
 * project's `repair.mode` still does then: it applies to an agent that
 * `--repair-agent` names.
 */

import { getIn } from '@osdlc/config-layers'
import { OSDLC_VENDOR_DIRS, osdlcDirs } from '@osdlc/ecosystem'
import { resolveExecGate, trustStore, type TrustKey, type TrustStore } from '@osdlc/trust-repo'

import type { PrUpdateConfig } from './config.ts'
import { PR_UPDATE_APP } from './machine.ts'
import type { MirrorAsker } from './mirror.ts'
import type { TrustTarget } from './ports.ts'

/** The exit code of a run refused for want of repository trust. */
export const EXIT_UNTRUSTED = 21

/** Every key whose value is a command to run, as a path under the config root. */
const COMMAND_KEYS: readonly (readonly string[])[] = [
  ['pr_update', 'lockfile_install'],
  ['pr_update', 'resolvers'],
  ['pr_update', 'repair', 'command'],
  ['pr_update', 'repair', 'agent'],
  ['pr_update', 'test_command'],
]

/** {@link COMMAND_KEYS} as dotted keys. */
export const COMMAND_KEY_NAMES: readonly string[] = COMMAND_KEYS.map((path) => path.join('.'))

/**
 * The keys `config set` writes from the command line only: every command key, `verify`, whose
 * `detect` value makes the repository's own files choose a command to run, and `repair.mode`,
 * whose attended modes run the agent without the headless call's project-settings isolation.
 */
export const CLI_ONLY_KEYS: readonly string[] = [
  ...COMMAND_KEY_NAMES,
  'pr_update.verify',
  'pr_update.repair.mode',
]

function isSet(value: unknown): boolean {
  if (value === undefined || value === null) return false
  return !(Array.isArray(value) && value.length === 0)
}

const VERIFY_KEY = ['pr_update', 'verify'] as const
const REPAIR_MODE_KEY = ['pr_update', 'repair', 'mode'] as const

/** An interactive or terminal repair session reads the repository like an agent does. */
function isNonHeadless(mode: unknown): boolean {
  return typeof mode === 'string' && mode !== 'headless'
}

/** The project-file keys that choose a command to run and that the overlay does not override. */
export function projectSourcedCommands(
  project: Record<string, unknown> | null,
  local: Record<string, unknown> | null,
): string[] {
  const keys = COMMAND_KEYS.filter(
    // Any value in the overlay replaces the project's, one that turns the command off included.
    (path) => isSet(getIn(project, path).value) && getIn(local, path).value === undefined,
  ).map((path) => path.join('.'))
  // Not in COMMAND_KEYS: the value is a mode, not a command.
  if (
    isNonHeadless(getIn(project, REPAIR_MODE_KEY).value) &&
    !isSet(getIn(local, REPAIR_MODE_KEY).value)
  ) {
    keys.push(REPAIR_MODE_KEY.join('.'))
  }
  if (getIn(project, VERIFY_KEY).value === 'detect' && !isSet(getIn(local, VERIFY_KEY).value)) {
    keys.push(VERIFY_KEY.join('.'))
  }
  return keys
}

/**
 * `project` without the repair keys in `keys`, for a run whose command line
 * already chose them. A flag is the person's own consent. A project value it
 * overrides never runs, so it needs no consent.
 */
export function withoutRepairChoice(
  project: Record<string, unknown> | null,
  keys: readonly ('command' | 'agent' | 'mode')[] = ['command', 'agent', 'mode'],
): Record<string, unknown> | null {
  const section = project?.['pr_update']
  if (project === null || typeof section !== 'object' || section === null) return project
  const repair = (section as Record<string, unknown>)['repair']
  if (typeof repair !== 'object' || repair === null) return project
  const rest = Object.fromEntries(
    Object.entries(repair).filter(([key]) => !keys.some((k) => k === key)),
  )
  return { ...project, pr_update: { ...section, repair: rest } }
}

/**
 * The trust store for a run's environment: `<state home>/osdlc/pr-update/trusted/`, in the osdlc
 * family's directories pinned to Xdg (`~/.local/state/osdlc/pr-update/trusted/` on Linux and
 * macOS, moved by `OSDLC_ROOT`). The grants are pr-update's own: the `pr-update` app directory
 * keeps them from every other osdlc tool.
 *
 * Grants under the old `$XDG_STATE_HOME/pr-update/trusted/` are not read; the person runs
 * `pr-update trust` again.
 */
export function prUpdateTrustStore(env: Record<string, string | undefined>): TrustStore {
  return trustStore({
    tool: 'osdlc',
    app: PR_UPDATE_APP,
    vendorDirs: OSDLC_VENDOR_DIRS,
    dirs: () => osdlcDirs({ env }),
  })
}

/**
 * Whether `root` may run its project-sourced commands: `null` when it may (no
 * such command, `--trust`, or a recorded trust), else the refusal message.
 */
export async function untrustedMessage(args: {
  root: string
  project: Record<string, unknown> | null
  local: Record<string, unknown> | null
  trust: boolean
  env: Record<string, string | undefined>
}): Promise<string | null> {
  const keys = projectSourcedCommands(args.project, args.local)
  if (keys.length === 0) return null
  const gate = await resolveExecGate(prUpdateTrustStore(args.env), {
    root: args.root,
    configured: true,
    ...(args.trust ? { flag: true } : {}),
  })
  if (gate.allowExec) return null
  return (
    `refusing to run commands read from this repository's config (${keys.join(', ')}): ` +
    `${gate.root} is not trusted. Run \`pr-update trust\` to trust it, or pass --trust for this run only`
  )
}

/**
 * The settings of `cfg` that start a command or an agent in an update worktree: `lockfile_install`,
 * `resolvers`, `verify` other than `none`, and a repair. In a target other than the project root,
 * every one of them runs code that target's own files decide (an install's scripts, a test
 * script, a build, files an agent reads), so each needs that target trusted, whichever config
 * layer or flag set it.
 */
export function worktreeCommands(cfg: PrUpdateConfig): string[] {
  const keys: string[] = []
  if (cfg.lockfile_install !== null) keys.push('lockfile_install')
  if (cfg.resolvers.length > 0) keys.push('resolvers')
  if (cfg.verify !== 'none') keys.push(`verify: ${cfg.verify}`)
  if (cfg.repair.command !== null) keys.push('repair.command')
  if (cfg.repair.agent !== null) keys.push('repair.agent')
  return keys
}

/**
 * What a target other than the project root is trusted as. A located checkout by its path, as
 * the project root is; a managed clone, whose folder is made again in other places, by
 * `host/owner/name` without the port, and so is a target not cloned yet, which only a clone can
 * serve. trust-repo's repository keys hold no `:`, which keeps them apart from a Windows path
 * (`C:\x`), and a clone's folders name the host without its port too, since a Windows folder name
 * cannot hold one. So two servers on one host name share their grants.
 */
export function targetTrustKey(target: TrustTarget): TrustKey {
  return target.source === 'clone' || target.path === null
    ? { repo: `${target.host}/${target.owner}/${target.name}` }
    : target.path
}

/** Where the trust question is asked: the terminal prompts `update` asks the cloning question with. */
export type TrustAsker = Pick<MirrorAsker, 'canPrompt' | 'choose'>

/**
 * The trust gate of a standalone run for its targets other than the project root, as
 * `UpdateEnv.targetTrust` takes it: null when the run may start its commands in `target` (none is
 * configured, `trust` is set, or a grant covers {@link targetTrustKey}), else the reason the
 * target's PRs are skipped, which starts with `untrusted`. The run asks it before it clones or
 * fetches the target.
 *
 * With `ask`, an untrusted target is put to the person when `ask.canPrompt()`: yes records the
 * grant, as `pr-update trust` does, and the target is served; no, the default, skips it. Without
 * `ask` (a rehearsal, or `--no-trust`), or with no one to answer, it is skipped without asking.
 */
export function targetTrustGate(args: {
  cfg: PrUpdateConfig
  trust: boolean
  env: Record<string, string | undefined>
  ask?: TrustAsker | undefined
}): (target: TrustTarget) => Promise<string | null> {
  return async (target) => {
    const keys = worktreeCommands(args.cfg)
    if (keys.length === 0) return null
    const key = targetTrustKey(target)
    const store = prUpdateTrustStore(args.env)
    const gate = await resolveExecGate(store, {
      root: key,
      configured: true,
      ...(args.trust ? { flag: true } : {}),
    })
    if (gate.allowExec) return null
    const how =
      typeof key === 'string'
        ? `run \`pr-update trust\` in ${key}`
        : `run \`pr-update trust ${key.repo}\``
    const why = `untrusted: ${gate.root} is not trusted to run ${keys.join(', ')}; ${how}, or pass --trust`
    if (args.ask === undefined || !args.ask.canPrompt()) return why
    const before = target.path === null ? 'cloned' : 'fetched'
    const choice = args.ask.choose(
      `${gate.root} is not trusted to run ${keys.join(', ')} in its checkout. ` +
        `These run code its own files decide.\n` +
        `Trust it before it is ${before}? Yes is saved, as \`pr-update trust\` saves it.`,
      ['No: skip it this run', `Yes: trust ${gate.root}`],
    )
    if (choice !== 1) return why
    await store.trust(key)
    return null
  }
}
