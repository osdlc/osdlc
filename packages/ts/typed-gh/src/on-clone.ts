/**
 * The single-run `gh api` verbs, as a client that may read a clone runs them.
 *
 * `gh api` fills `{owner}` and `{repo}` from the clone but sends every
 * request to gh's default host. So a verb alone, in a clone of a GitHub
 * Enterprise repository, would ask github.com about that repository. These
 * calls ask gh which repository and host the clone is first, as `locate` in
 * `gh-api.ts` does for the multi-step calls.
 */

import type { CommandResult } from '@osdlc/command-seam'

import { ask, cloneRepository, steps, type Place } from './gh-api.ts'
import {
  api,
  fillFromClone,
  graphql,
  hostOf,
  lookedUp,
  readsClone,
  repoOf,
  type ApiOptions,
  type ApiResponse,
  type GhCall,
  type GhTarget,
  type GhVerb,
  type GraphqlOptions,
  type GraphqlPage,
  type GraphqlPartialOptions,
  type GraphqlVariable,
} from './verbs.ts'

/** The clone's repository and host, or the failed run of a lookup that did not give them. */
type Found = { place: Place } | { failed: CommandResult }

/** `cloneRepository` as a probe: its failure is a value, for a call whose own failure is one. */
function probeClone(): GhVerb<Found> {
  const lookup = cloneRepository()
  return {
    ...lookup,
    probe: true,
    parse(r) {
      const place = r.outputIncomplete === true ? null : lookup.parse(r)
      if (place !== null) return { place }
      if (r.exitCode !== 0) return { failed: r }
      const error = r.error ?? 'gh repo view did not say which repository the clone is'
      return { failed: { ...r, exitCode: 1, error } }
    },
  }
}

/**
 * `build(target)` when the target names a repository or a host, so gh runs
 * once. With neither, a call that looks the clone up and then runs
 * `build` for its repository and host.
 *
 * `build` runs once now too, so a bad argument throws when the call is made.
 * A failed lookup fails the call. For a probe such as `api`, whose failure is
 * its answer, the lookup's failure is that answer.
 */
export function onClone<T>(
  target: GhTarget | undefined,
  build: (target: GhTarget | undefined) => GhVerb<T>,
): GhCall<T> {
  const verb = build(target)
  if (repoOf(target) !== undefined || hostOf(target) !== undefined) return verb
  return steps(verb.readOnly, function* () {
    let place: Place
    if (verb.probe === true) {
      const found = yield* ask(probeClone())
      // No stdout: it is the lookup's, not an answer from the endpoint.
      if ('failed' in found) return verb.parse({ ...found.failed, stdout: '' })
      place = found.place
    } else {
      // A run that exits 0 with output it cannot read has thrown already.
      place = (yield* ask(cloneRepository()))!
    }
    return yield* ask(
      build(lookedUp({ repo: `${place.owner}/${place.name}`, hostname: place.host })),
    )
  })
}

/** {@link api} for a client: an endpoint with a placeholder goes to the clone's host. */
export function apiCall(
  endpoint: string,
  opts: ApiOptions,
  target: GhTarget | undefined,
): GhCall<ApiResponse> {
  const verb = api(endpoint, opts, target)
  if (!readsClone(endpoint)) return verb
  return onClone(target, (at) =>
    at === target
      ? verb
      : // Filled here, not by `api`, which refuses the `{branch}` left for gh.
        api(fillFromClone(endpoint, at!.repo!), opts, { hostname: at!.hostname }),
  )
}

/** {@link graphql} for a client: a query with a `fromTarget` variable goes to the clone's host. */
export function graphqlCall(
  query: string,
  variables: Record<string, GraphqlVariable>,
  opts: GraphqlOptions | GraphqlPartialOptions,
  target: GhTarget | undefined,
): GhCall<unknown[] | GraphqlPage[] | null> {
  const readsTarget = Object.values(variables).some((v) => typeof v === 'object' && v !== null)
  if (!readsTarget) return graphql(query, variables, opts, target)
  return onClone(target, (at) => graphql(query, variables, opts, at))
}
