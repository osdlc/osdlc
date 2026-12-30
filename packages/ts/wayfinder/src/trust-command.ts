/**
 * `way trust`: cli-tool's shared `trust` command over wayfinder's marker store
 * (`trust-store.ts`) and the user file's `trust` policy. A root the policy
 * covers reports trusted with no marker, and every answer says which layer
 * decided (`by`, `rule`).
 *
 * `--scope <tool>` grants, removes or shows one tool's trust instead of the
 * whole repository's. Granting is `cli-only`: the web view's server runs a
 * grant only after the person confirms it (see `serve/index.ts`).
 */

import { existsSync } from 'node:fs'

import { CommandError, type CommandContext, type DataCommand } from '@osdlc/cli-tool/command'
import type { FlagSpec } from '@osdlc/cli-tool/define-cli'
import {
  trustCommand as sharedTrustCommand,
  type TrustEntry,
  type TrustRequest,
  type TrustService,
} from '@osdlc/cli-tool/trust-command'
import {
  WHOLE_REPO_SCOPE,
  parseTrustScope,
  policyExecGate,
  type PolicyExecGate,
  type TrustGrant,
  type TrustPolicy,
  type TrustStore,
} from '@osdlc/trust-repo'

import { APP, BIN, PROJECT_CONFIG_FILENAME } from './app.ts'
import { commandEnv, startDir, type CommandEnvOptions } from './config-command.ts'
import {
  ConfigError,
  configLocations,
  loadConfig,
  readConfigFile,
  trustPolicyFromConfig,
  trustPolicyOptions,
} from './config.ts'
import { appTrustStore } from './trust-store.ts'

/** The `scope` field of an entry: absent for the whole repository. */
function scopeField(scope: string | undefined): { scope?: string } {
  return scope === undefined || scope === WHOLE_REPO_SCOPE ? {} : { scope }
}

function entryOf(gate: PolicyExecGate, scope: string | undefined): TrustEntry {
  return {
    root: gate.root,
    trusted: gate.trusted,
    by: gate.trusted ? gate.by : null,
    ...(gate.trusted && gate.rule !== undefined ? { rule: gate.rule } : {}),
    ...scopeField(scope),
  }
}

/**
 * Runs `remove` for the resolved `root`, and returns its answer with the grants
 * it removed. In a linked worktree they are mostly the main checkout's. A grant
 * of another repository that some other process removes meanwhile is left out.
 */
async function removing<T>(
  store: TrustStore,
  root: string,
  remove: () => Promise<T>,
): Promise<{ answer: T; gone: TrustGrant[] }> {
  const covering: TrustGrant[] = []
  for (const grant of await store.listGrants()) {
    if (grant.root === root || grant.marker === (await store.markerPath(root, grant.scope))) {
      covering.push(grant)
    }
  }
  const answer = await remove()
  const left = new Set((await store.listGrants()).map((g) => g.marker))
  return { answer, gone: covering.filter((g) => !left.has(g.marker)) }
}

/** wayfinder's {@link TrustService}. */
function trustService(opts: CommandEnvOptions = {}): TrustService {
  const env = commandEnv(opts)
  const setup = async (ctx: CommandContext) => {
    const home = env.home(ctx)
    return { root: await env.root(ctx), home, store: appTrustStore({ env: ctx.env, home }) }
  }
  /**
   * The setup for a removal. A deleted repository's grant must still be
   * removable, or a new one made at that path is trusted at once: a `-C`
   * directory that does not exist is then the root itself. `missing` is the
   * error to report when there was no grant for it, so a typo still says so.
   */
  const removal = async (ctx: CommandContext) => {
    try {
      return { ...(await setup(ctx)), missing: undefined }
    } catch (err) {
      const root = startDir(ctx)
      if (!(err instanceof CommandError) || existsSync(root)) throw err
      const home = env.home(ctx)
      return { root, home, store: appTrustStore({ env: ctx.env, home }), missing: err }
    }
  }
  // Loaded only by the modes that decide about one root, so a broken config
  // file cannot break `--list`.
  const policyFor = async (ctx: CommandContext, root: string, home: string) => {
    try {
      return trustPolicyFromConfig((await loadConfig(root, ctx.env, home)).effective)
    } catch (err) {
      if (err instanceof ConfigError) throw new CommandError(err.message)
      throw err
    }
  }
  // For a removal: the user file alone, the only one that can hold rules, so
  // a project file that will not parse does not hide a rule that still trusts
  // the root.
  const userPolicy = async (
    ctx: CommandContext,
    root: string,
    home: string,
  ): Promise<TrustPolicy> => {
    const { user, userFromEnv } = configLocations(root, ctx.env, home)
    try {
      const read = await readConfigFile(user)
      if (read !== null) return trustPolicyFromConfig(read.config)
      if (userFromEnv) {
        ctx.warn(`${user} does not exist, so the trust rules in it were not checked`)
      }
    } catch (err) {
      if (!(err instanceof ConfigError)) throw err
      ctx.warn(`${err.message}; its trust rules were not checked`)
    }
    return { paths: [], owners: [] }
  }
  // Decided by the function that gates a real run, so the answer always
  // matches what controls execution. `configured: true` asks whether the
  // marker or policy would allow it.
  const decide = (
    store: ReturnType<typeof appTrustStore>,
    policy: TrustPolicy,
    root: string,
    home: string,
    scope: string | undefined,
  ) =>
    policyExecGate(
      store,
      policy,
      { root, configured: true, ...(scope !== undefined ? { scopes: [scope] } : {}) },
      trustPolicyOptions(home),
    )

  return {
    scopes: true,
    parseScope: parseTrustScope,

    async trust(ctx, req: TrustRequest) {
      const { root, home, store } = await setup(ctx)
      const policy = await policyFor(ctx, root, home)
      const result = await store.trust(root, req.scope)
      const gate = await decide(store, policy, root, home, req.scope)
      return { ...entryOf(gate, req.scope), root: result.root, changed: !result.alreadyTrusted }
    },

    async untrust(ctx, req: TrustRequest) {
      const { root, home, store, missing } = await removal(ctx)
      // Resolved first, so the answer names the path the store is keyed on.
      const resolved = await store.resolveRoot(root)
      // Removed before any config is read: the repository can break its own
      // file, and that must not keep it trusted.
      const { answer: removed, gone } = await removing(store, resolved, () =>
        store.untrust(resolved, req.scope),
      )
      if (missing !== undefined && !removed) throw missing
      // The root may still be trusted by policy once its marker is gone.
      const policy = await userPolicy(ctx, resolved, home)
      const gate = await decide(store, policy, resolved, home, req.scope)
      // Named only when this folder is no longer trusted: otherwise the answer
      // is what still trusts this folder. A rule can still trust the main
      // checkout, so it is decided for itself.
      const main = gate.trusted ? undefined : gone.find((g) => g.root !== resolved)?.root
      if (main === undefined) {
        return { ...entryOf(gate, req.scope), root: resolved, changed: removed }
      }
      const mainGate = await decide(store, policy, main, home, req.scope)
      return { ...entryOf(mainGate, req.scope), root: main, changed: removed }
    },

    async show(ctx, req: TrustRequest) {
      const { root, home, store } = await setup(ctx)
      const policy = await policyFor(ctx, root, home)
      return entryOf(await decide(store, policy, root, home, req.scope), req.scope)
    },

    async list(ctx) {
      const grants = await appTrustStore({ env: ctx.env, home: env.home(ctx) }).listGrants()
      return grants.map((g) => ({
        root: g.root,
        trusted: true,
        by: 'marker',
        ...scopeField(g.scope),
      }))
    },

    async untrustAll(ctx) {
      const { root, store, missing } = await removal(ctx)
      const resolved = await store.resolveRoot(root)
      const { gone } = await removing(store, resolved, () => store.untrustAll(resolved))
      if (gone.length === 0 && missing !== undefined) throw missing
      return {
        root: resolved,
        removed: gone.map((g) => ({
          root: g.root,
          trusted: false,
          by: null,
          ...scopeField(g.scope),
        })),
      }
    },
  }
}

const DESCRIPTION = `Some runners can only be read by running them: reading moon's task graph evaluates the repository's toolchain configuration. Trust is that consent, kept per repository outside it, keyed on the resolved path, so you are asked once. A linked git worktree shares it with its main checkout, whichever branch is in it.

Trust is one of two conditions: execution must also be allowed. ${APP} allows it by default, so trust is enough unless a config file sets allowExec: false. A repository cannot trust itself: allowExec and trust in ${PROJECT_CONFIG_FILENAME} cannot raise the gate. Pass --exec to allow one run without recording anything.

A root can also be trusted with no marker, by trust.paths and trust.owners in the user config, and one tool by trust.tools.<tool>. --show names what decided: by marker, path or owner, with the rule that matched. --scope <tool> grants or removes one tool's trust; a run needs every tool it runs trusted, such as mise for a mise task. A tool's name is its id as "${BIN} providers" lists it (moon, mise, sbt). "${BIN} list" names the tools each withheld runner still needs, and "${BIN} list --json" has them as "missing" in "unknowns".`

/**
 * The `trust` command. Mount it as `trust: trustCommand({ globals })`, with
 * the app's global flags; `-C` must be declared as `dir`.
 */
export function trustCommand<G extends FlagSpec = Record<never, never>>(
  options: CommandEnvOptions & { globals?: G } = {},
): DataCommand {
  const { globals, ...env } = options
  return sharedTrustCommand(trustService(env), {
    ...(globals !== undefined ? { globals } : {}),
    summary: "allow this repository's runners to be read by running them",
    description: DESCRIPTION,
    scopeHelp: `one tool, by its id in "${BIN} providers", such as moon or mise`,
  })
}
