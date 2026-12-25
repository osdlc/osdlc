/**
 * The `docker` plugin: volumes no container uses, dangling images no
 * container uses, and the build cache Docker can reclaim.
 *
 * Detected when `docker` is on PATH and `docker info` answers. Docker missing
 * is silent; installed but not running gives the reason as detect's note, and
 * the plugin stays out of the run. Every candidate is a ref that Docker deletes
 * itself (`docker volume rm`, `docker image rm`, `docker builder prune --all`),
 * so Docker's data folder is never touched and Docker refuses a volume or image
 * a container took up since.
 * A volume is `lost`, so it is held and needs `--allow discard-user-data`;
 * a dangling image is `re-download`, and the build cache, which only a build
 * makes again, `rebuild`.
 * Settings: `plugins.docker.keepVolumes` (default none), volume names never proposed.
 *
 * The daemon is the machine's, not the home folder's, so the plugin is
 * `readsOutsideHome`: the core leaves it out when `HOME` is not the account's
 * own, unless the run opts it in.
 */

import { failureText, firstLine } from '@osdlc/command-seam'
import { z } from 'zod'

import {
  ExplainedError,
  type Explanation,
  type Legend,
  legendEntry,
  SWEEP_AGAIN,
} from './explain.ts'
import { errorText, failureReason, isObject, objector, str } from './helpers.ts'
import { pluginKit, type Kit, type KitOptions, type KitRunResult } from './kit.ts'
import { DELETE_LIMIT_MS } from './run.ts'
import {
  PLUGIN_API,
  builtIn,
  definePlugin,
  type Candidate,
  type DeleteResult,
  type Ctx,
  type Plugin,
} from './types.ts'

/** The plugin's name: its candidates' `owner` and its entry under the config's `plugins`. */
export const DOCKER_PLUGIN = 'docker'

/** The `kind` of a volume candidate, and the start of its id. */
export const DOCKER_VOLUME = 'docker-volume'
/** The `kind` of an image candidate, and the start of its id. */
export const DOCKER_IMAGE = 'docker-image'
/** The `kind` of the build cache candidate, and the start of its id. */
export const DOCKER_BUILD_CACHE = 'docker-build-cache'

/** The note that one of Docker's listings failed, so what it would have listed is not proposed. */
const NOT_LISTED = 'not-listed'

/** What each of the plugin's codes, holds, notes and failures means, for a person. */
export const DOCKER_LEGEND: Legend = {
  [NOT_LISTED]: {
    title: 'Docker listed only part',
    means:
      "One of Docker's listings (volumes, images or the build cache) failed, so what it would have listed is not proposed this run. The rest is. This is a note only.",
    todo: [{ text: 'Check that Docker answers, then sweep again' }, SWEEP_AGAIN],
  },
  'held:volume': {
    title: 'Volume data cannot come back',
    means:
      'No container uses this volume, but what is in it, such as a database, cannot be downloaded or built again. It is held, and runs only when you pick it and allow the loss.',
    todo: [
      {
        text: 'Pick it and allow the loss, if you are sure',
        flag: '--pick <id> --allow discard-user-data',
      },
      {
        text: 'Or never propose it: add its name to the config',
        flag: 'plugins.docker.keepVolumes',
      },
    ],
  },
  'note:down': {
    title: 'Docker did not answer',
    means:
      'docker is installed, but its daemon did not answer, so volumes, images and the build cache are left alone. The plugin was left out.',
    todo: [{ text: 'Start Docker, then sweep again' }, SWEEP_AGAIN],
  },
  'fail:changed': {
    title: 'Changed since the plan',
    means:
      'At delete time Docker showed something other than the plan did: a volume made again under the same name, an image tagged since, or a build cache that grew. It was not removed.',
    todo: [SWEEP_AGAIN],
  },
  'fail:cache-size': {
    title: 'Build cache size not known',
    means:
      'The build cache is pruned only while it is no bigger than the plan showed, and its size could not be read, so it was not pruned.',
    todo: [{ text: 'Check docker builder du, then sweep again' }, SWEEP_AGAIN],
  },
  'fail:not-docker': {
    title: 'Not a Docker item',
    means:
      "The step is not one of this plugin's volumes, images or build cache. This is a bug; nothing was removed.",
  },
}

/**
 * {@link DOCKER_LEGEND}'s entry for `key` with this row's facts: `why`, and
 * each `<name>` in a todo's flag replaced by `fill[name]`.
 */
const tell = (
  key: string,
  why?: string,
  fill: Readonly<Record<string, string>> = {},
): Explanation => legendEntry(DOCKER_LEGEND, key, why, { fill })

/** The error `message`, told as {@link DOCKER_LEGEND}'s `key`. */
const failure = (key: string, message: string): ExplainedError =>
  new ExplainedError(message, tell(key, message))

/** `discover` runs several Docker commands, and `docker builder du` may wait on its builder. */
const DOCKER_DISCOVER_LIMIT_MS = 2 * 60_000

/** `docker builder du` waits on its builder, which may be remote or stopped; well inside {@link DOCKER_DISCOVER_LIMIT_MS}. */
const DU_LIMIT_MS = 60_000

/** `docker system df -v` sizes every container and volume to print an image's own layers; well inside {@link DOCKER_DISCOVER_LIMIT_MS}. */
const DF_LIMIT_MS = 30_000

/** A running daemon answers `docker info` at once; well inside detect's 30s hook limit. */
const INFO_LIMIT_MS = 10_000

/**
 * How long before the daemon's clock a volume must have been made to be
 * proposed. Docker prints `CreatedAt` to whole seconds, so one made again in
 * the second the plan saw would look the same; this keeps that second well
 * behind the plan, and absorbs the daemon's clock being set back some minutes.
 */
const FRESH_VOLUME_MS = 10 * 60_000

/** An RFC 3339 time, as Docker prints `CreatedAt` and `SystemTime`, in ms; undefined when `text` is not one. */
export function rfc3339(text: string): number | undefined {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/.test(text)) return undefined
  const ms = Date.parse(text)
  return Number.isNaN(ms) ? undefined : ms
}

/** The ref of the one build cache candidate: what `docker builder prune` reclaims. */
const BUILD_CACHE_REF = 'reclaimable'

/** Options for {@link dockerPlugin}, over the kit's. */
export interface DockerOptions extends KitOptions {
  /** Volume names never proposed, even when no container uses them. */
  keepVolumes?: readonly string[] | undefined
}

/** The non-blank lines of `text`, trimmed. */
const lines = (text: string): string[] =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '')

/** Size prefixes; each one's index is the power of 1000 (or 1024) it stands for. */
const PREFIXES = ['', 'k', 'm', 'g', 't', 'p']

/**
 * Bytes in a size as Docker prints it (`1.2GB`, `512kB`, `0B`, also `1.5GiB`);
 * undefined when it is not one, such as `N/A`.
 */
export function dockerBytes(text: string): number | undefined {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([kmgtp]?)(i?)b\s*$/i.exec(text)
  if (m === null) return undefined
  const power = PREFIXES.indexOf(m[2]!.toLowerCase())
  return Math.round(Number(m[1]) * (m[3] === '' ? 1000 : 1024) ** power)
}

/** The hex part of an image id, as short as Docker prints one. */
const shortId = (id: string): string => id.replace(/^sha256:/, '').slice(0, 12)

/**
 * Each image's bytes in layers no other image shares, which is what deleting it
 * frees, by {@link shortId}, from the `Images` of `docker system df -v`. One
 * Docker did not work out (`N/A`) is left out.
 */
export function uniqueSizes(stdout: string): Map<string, number> {
  let rows: unknown
  try {
    rows = JSON.parse(stdout)
  } catch {
    rows = undefined
  }
  const sizes = new Map<string, number>()
  for (const row of Array.isArray(rows) ? rows.filter(isObject) : []) {
    const bytes = dockerBytes(str(row.UniqueSize))
    if (bytes !== undefined) sizes.set(shortId(str(row.ID)), bytes)
  }
  return sizes
}

/** The objects in `--format '{{json .}}'` output, one per line; a line that is not one is skipped. */
export function jsonLines(stdout: string): Record<string, unknown>[] {
  return lines(stdout).flatMap((line) => {
    try {
      const row: unknown = JSON.parse(line)
      return isObject(row) ? [row] : []
    } catch {
      return []
    }
  })
}

/** The bytes on the `Reclaimable:` line of `docker builder du`; undefined when there is none. */
export function reclaimable(stdout: string): number | undefined {
  const line = /^\s*Reclaimable:\s*(\S+)\s*$/m.exec(stdout)
  return line === null ? undefined : dockerBytes(line[1]!)
}

/** Containers or volumes inspected per `docker ... inspect`, so its argv stays well under ARG_MAX. */
const INSPECT_BATCH = 500

/** Whether Docker printed at least one error line, and every one says a container, volume or image is gone. */
const onlyGone = (r: KitRunResult): boolean => {
  const errors = lines(r.stderr)
  return (
    errors.length > 0 && errors.every((l) => /no such (container|volume|image|object)/i.test(l))
  )
}

/**
 * Whether `docker builder du` failed only because this Docker has no `builder du`
 * (no buildx): the old `builder` group answers it with its own usage, and with
 * `DOCKER_BUILDKIT=1` Docker says buildx is missing.
 */
const noBuilderDu = (r: KitRunResult): boolean =>
  /is not a docker command|unknown command|unknown flag|Usage:\s+docker builder COMMAND|buildx component is missing/i.test(
    failureText(r),
  )

/** `args` as an error shows them: more than one name after `--` is counted, not listed. */
const shownArgs = (args: readonly string[]): string => {
  const at = args.indexOf('--')
  const names = at < 0 ? 0 : args.length - at - 1
  return names > 1 ? [...args.slice(0, at + 1), `<${names} names>`].join(' ') : args.join(' ')
}

/** The label every Compose volume carries with its project's name. */
const COMPOSE_PROJECT = 'com.docker.compose.project'

/**
 * The compose project a volume belongs to, from its `Labels` (`a=b,c=d`): the value
 * after the first `=`, up to the next `,` that starts another `key=` pair.
 */
export const composeProject = (labels: string): string | undefined => {
  const at = `,${labels}`.indexOf(`,${COMPOSE_PROJECT}=`)
  if (at < 0) return undefined
  const rest = labels.slice(at + COMPOSE_PROJECT.length + 1)
  const next = /,[^,=]+=/.exec(rest)
  return next === null ? rest : rest.slice(0, next.index)
}

/** The `docker` plugin on `kit`, or on a kit built from `opts`. Settings: `keepVolumes`. */
export function dockerPlugin(
  opts: DockerOptions = {},
  kit: Kit = pluginKit(DOCKER_PLUGIN, opts),
): Plugin {
  const keep = new Set(opts.keepVolumes ?? [])

  /**
   * `docker <args>` once it exited 0, or failed in a way `tolerate` accepts;
   * otherwise throws with Docker's own message.
   */
  const docker = async (
    args: readonly string[],
    ctx: Ctx,
    o: { timeoutMs?: number; tolerate?: (r: KitRunResult) => boolean } = {},
  ): Promise<KitRunResult> => {
    const r = await kit.run(['docker', ...args], { signal: ctx.signal, timeoutMs: o.timeoutMs })
    if (!r.ok && o.tolerate?.(r) !== true) {
      throw new Error(`docker ${shownArgs(args)} failed: ${firstLine(failureReason(r))}`)
    }
    return r
  }

  /** The stdout of `docker <args> -- <names>`, in batches; a name gone since its listing is not a failure. */
  const inspect = async (args: readonly string[], names: readonly string[], ctx: Ctx) => {
    const out: string[] = []
    for (let i = 0; i < names.length; i += INSPECT_BATCH) {
      const batch = names.slice(i, i + INSPECT_BATCH)
      out.push((await docker([...args, '--', ...batch], ctx, { tolerate: onlyGone })).stdout)
    }
    // A batch's last line may lack its newline.
    return out.join('\n')
  }

  /** The image ids of every container, running or stopped: any one of them keeps its image. */
  const imagesInUse = async (ctx: Ctx): Promise<Set<string>> => {
    const listed = await docker(['container', 'ls', '--all', '--quiet', '--no-trunc'], ctx)
    const ids = lines(listed.stdout)
    const out = await inspect(['container', 'inspect', '--format', '{{.Image}}'], ids, ctx)
    return new Set(lines(out))
  }

  /**
   * Each volume's `CreatedAt` by name, as the daemon keeps it, so a volume
   * removed and made again under its name is told apart. One removed since
   * its listing has none.
   */
  const volumesCreated = async (
    names: readonly string[],
    ctx: Ctx,
  ): Promise<Map<string, string>> => {
    const out = await inspect(['volume', 'inspect', '--format', '{{json .}}'], names, ctx)
    return new Map(jsonLines(out).map((row) => [str(row.Name), str(row.CreatedAt)]))
  }

  /** The daemon's clock, which stamps a volume's `CreatedAt`, in ms; throws when it gives none. */
  const daemonNow = async (ctx: Ctx): Promise<number> => {
    const r = await docker(['info', '--format', '{{.SystemTime}}'], ctx, {
      timeoutMs: INFO_LIMIT_MS,
    })
    const at = rfc3339(r.stdout.trim())
    if (at === undefined) {
      throw new Error(`docker info gave no time: ${firstLine(r.stdout, '(nothing)')}`)
    }
    return at
  }

  const volumes = async (ctx: Ctx): Promise<Candidate[]> => {
    const out = await docker(
      ['volume', 'ls', '--filter', 'dangling=true', '--format', '{{json .}}'],
      ctx,
    )
    const rows = jsonLines(out.stdout).filter(
      (row) => str(row.Name) !== '' && !keep.has(str(row.Name)),
    )
    if (rows.length === 0) return []
    // Read before the inspect, so a volume made again after it is stamped later than this.
    const daemonAt = await daemonNow(ctx)
    const created = await volumesCreated(
      rows.map((row) => str(row.Name)),
      ctx,
    )
    return rows.flatMap((row): Candidate[] => {
      const name = str(row.Name)
      const at = created.get(name) ?? ''
      // Without its creation time, a volume made again under this name could not be told apart;
      // one made too lately could be made again in the second the plan saw.
      const madeAt = rfc3339(at)
      if (madeAt === undefined || madeAt > daemonAt - FRESH_VOLUME_MS) return []
      const project = composeProject(str(row.Labels))
      const why =
        project === undefined
          ? 'no container uses this volume'
          : `no container uses this volume of compose project ${project}`
      return [
        kit.candidate({
          kind: DOCKER_VOLUME,
          ref: name,
          name,
          why,
          costDescription: 'lost',
          // The core holds a `lost` one; this says why, and how to keep it for good.
          heldBecause: tell('held:volume', `Volume ${name}: ${why}.`, {
            id: `${DOCKER_VOLUME}:${name}`,
          }),
          evidence: { kind: DOCKER_VOLUME, name, driver: str(row.Driver), created: at },
        }),
      ]
    })
  }

  const images = async (ctx: Ctx): Promise<Candidate[]> => {
    const out = await docker(
      ['image', 'ls', '--filter', 'dangling=true', '--no-trunc', '--format', '{{json .}}'],
      ctx,
    )
    const rows = jsonLines(out.stdout).filter((row) => str(row.ID) !== '')
    if (rows.length === 0) return []
    // `image ls` only prints a size that counts shared layers; without df's, an image has none.
    const [used, df] = await Promise.all([
      imagesInUse(ctx),
      docker(['system', 'df', '-v', '--format', '{{json .Images}}'], ctx, {
        timeoutMs: DF_LIMIT_MS,
        tolerate: () => true,
      }),
    ])
    const unused = rows.map((row) => str(row.ID)).filter((id) => !used.has(id))
    if (unused.length === 0) return []
    const sizes = uniqueSizes(df.ok ? df.stdout : '')
    return unused.map((id): Candidate => {
      const bytes = sizes.get(shortId(id))
      return kit.candidate({
        kind: DOCKER_IMAGE,
        ref: id,
        why: 'a dangling image: it has no tag and no container uses it',
        ...(bytes === undefined ? {} : { bytes }),
        costDescription: 're-download',
        // The id is the image's content; `CreatedAt` is printed in the local time zone, so it stays out.
        evidence: { kind: DOCKER_IMAGE, id },
      })
    })
  }

  const buildCache = async (ctx: Ctx): Promise<Candidate[]> => {
    // Without buildx there is no build cache to propose.
    const r = await docker(['builder', 'du'], ctx, {
      timeoutMs: DU_LIMIT_MS,
      tolerate: noBuilderDu,
    })
    if (!r.ok) return []
    const bytes = reclaimable(r.stdout)
    if (bytes === undefined || bytes === 0) return []
    return [
      kit.candidate({
        kind: DOCKER_BUILD_CACHE,
        ref: BUILD_CACHE_REF,
        why: 'build cache no build is using',
        bytes,
        // Nothing fetches a build cache back: a build makes it again.
        costDescription: 'rebuild',
        // The size moves with every build, so it stays out of the evidence; `capped` holds it to the plan's.
        capped: true,
        evidence: { kind: DOCKER_BUILD_CACHE },
      }),
    ]
  }

  /** Why each listing of the last `discover` failed. */
  let unlisted: string[] = []
  /** Counts `discover` calls, so one the core abandoned cannot set `unlisted` after a later one. */
  let discoveries = 0

  return builtIn({
    name: DOCKER_PLUGIN,
    legend: DOCKER_LEGEND,
    readsOutsideHome: true,
    // `delete` reads `builder du` before the prune gets a full delete limit of its own.
    limits: { discover: DOCKER_DISCOVER_LIMIT_MS, delete: DELETE_LIMIT_MS + DU_LIMIT_MS },
    async detect(ctx) {
      if (!kit.onPath('docker')) return false
      try {
        await docker(['info', '--format', '{{.ServerVersion}}'], ctx, { timeoutMs: INFO_LIMIT_MS })
      } catch (err) {
        const note = `Docker is installed but did not answer; its volumes, images and build cache are left alone (${errorText(err)})`
        return { active: false, note, explain: tell('note:down', note) }
      }
      return true
    },
    /**
     * Volumes, images and the build cache, each on its own: one that fails
     * leaves out only its own candidates, and `object` says so in a note on the
     * first of the others. With no other to note it on, this throws.
     */
    async discover(ctx) {
      const call = ++discoveries
      unlisted = []
      const found = await Promise.allSettled([volumes(ctx), images(ctx), buildCache(ctx)])
      const failed = found.flatMap((f) => (f.status === 'rejected' ? [errorText(f.reason)] : []))
      if (call === discoveries) unlisted = failed
      const candidates = found.flatMap((f) => (f.status === 'fulfilled' ? f.value : []))
      if (failed.length > 0 && candidates.length === 0) throw new Error(failed.join('; '))
      return candidates
    },
    object(all) {
      const first = all.find((c) => c.owner === DOCKER_PLUGIN)
      if (first === undefined) return []
      return unlisted.map((why) =>
        objector(DOCKER_PLUGIN)(
          first,
          'note',
          NOT_LISTED,
          `Docker could not list everything: ${why}`,
        ),
      )
    },
    async delete(c, ctx): Promise<DeleteResult> {
      const gone = (what: string): DeleteResult => ({
        text: `already gone: ${what}`,
        outcome: 'already-gone',
      })
      if (c.ref !== undefined && c.kind === DOCKER_VOLUME) {
        const was = await docker(
          ['volume', 'inspect', '--format', '{{json .}}', '--', c.ref],
          ctx,
          { tolerate: onlyGone },
        )
        if (!was.ok) return gone(`volume ${c.ref}`)
        if (str(jsonLines(was.stdout)[0]?.CreatedAt) !== c.evidence.created) {
          throw failure('fail:changed', `changed: volume ${c.ref} is not the one the plan showed`)
        }
        const r = await docker(['volume', 'rm', '--', c.ref], ctx, {
          timeoutMs: DELETE_LIMIT_MS,
          tolerate: onlyGone,
        })
        return r.ok
          ? { text: `docker volume rm removed volume ${c.ref}`, outcome: 'removed' }
          : gone(`volume ${c.ref}`)
      }
      if (c.ref !== undefined && c.kind === DOCKER_IMAGE) {
        // `image rm` untags and removes an image with one tag, so one tagged since the re-check is left.
        const was = await docker(
          ['image', 'inspect', '--format', '{{json .RepoTags}}', '--', c.ref],
          ctx,
          { tolerate: onlyGone },
        )
        if (!was.ok) return gone(`image ${c.ref}`)
        const listed: unknown = JSON.parse(was.stdout.trim() || 'null')
        // Older daemons list a dangling image's missing tag as `<none>:<none>`.
        const tags = Array.isArray(listed) ? listed.filter((t) => t !== '<none>:<none>') : []
        if (tags.length > 0) {
          throw failure(
            'fail:changed',
            `changed: image ${c.ref} is tagged ${tags.join(', ')} since the plan`,
          )
        }
        const r = await docker(['image', 'rm', '--', c.ref], ctx, {
          timeoutMs: DELETE_LIMIT_MS,
          tolerate: onlyGone,
        })
        return r.ok
          ? { text: `docker image rm removed image ${c.ref}`, outcome: 'removed' }
          : gone(`image ${c.ref}`)
      }
      if (c.kind === DOCKER_BUILD_CACHE && c.ref === BUILD_CACHE_REF) {
        // The prune takes every unused record, so it runs only while they come to no more than
        // the re-check read, which `capped` held to what the plan showed.
        if (c.bytes === undefined)
          throw failure('fail:cache-size', 'the build cache has no size to hold it to')
        const du = await docker(['builder', 'du'], ctx, { timeoutMs: DU_LIMIT_MS })
        const now = reclaimable(du.stdout)
        if (now === undefined) {
          throw failure('fail:cache-size', 'docker builder du printed no Reclaimable: total')
        }
        if (now > c.bytes) {
          throw failure(
            'fail:changed',
            `changed: the build cache grew from ${c.bytes} to ${now} bytes reclaimable since the re-check`,
          )
        }
        // `--all`: every unused record, as du's `Reclaimable:` counts, not only dangling ones.
        const pruned = await docker(['builder', 'prune', '--all', '--force'], ctx, {
          timeoutMs: DELETE_LIMIT_MS,
        })
        const total = /^\s*Total(?: reclaimed space)?:\s*(\S+)\s*$/m.exec(pruned.stdout)?.[1]
        if (total === undefined) {
          return { text: 'docker builder prune removed the build cache', outcome: 'removed' }
        }
        const freed = dockerBytes(total)
        const text = `docker builder prune freed ${total}`
        if (freed === undefined) return { text, outcome: 'removed' }
        return { text, outcome: freed === 0 ? 'freed-nothing' : 'removed', freed }
      }
      throw failure(
        'fail:not-docker',
        `docker: ${c.id} is not a Docker volume, image or build cache`,
      )
    },
  })
}

/** The `docker` plugin as the command line builds it. Settings: `keepVolumes`. */
export const dockerDefinition = definePlugin({
  name: DOCKER_PLUGIN,
  api: PLUGIN_API,
  readsOutsideHome: true,
  legend: DOCKER_LEGEND,
  settings: z.strictObject({
    keepVolumes: z
      .array(z.string())
      .default([])
      .describe('Volume names never proposed, even when no container uses them.'),
  }),
  create: ({ settings, kit }) => dockerPlugin({ keepVolumes: settings.keepVolumes }, kit),
})
