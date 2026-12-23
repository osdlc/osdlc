/**
 * `@osdlc/typed-git` — a typed git client for TypeScript, in a synchronous
 * and an awaitable form.
 *
 * Two clients with the same methods:
 *
 *   - {@link Git} is synchronous and always runs the `git` CLI. Git calls run
 *     one after another gain nothing from being awaited, and a sync client
 *     does not force its callers to be async. It takes a `CommandRunner`, so
 *     tests can pass a fake.
 *   - {@link AsyncGit} is awaitable and takes a {@link GitBackend}, which
 *     replaces what performs git, not how a process is spawned. The default
 *     backend runs the CLI. Any other implementation works with the same
 *     client.
 *
 * Both clients follow one contract. A declared absence returns a value,
 * everything else throws, `try` returns the failure instead of throwing, and
 * `raw` skips the checks. Each verb names the exit codes that mean "not
 * there" for it, such as an unset config key or a ref that does not resolve,
 * and those return `null` / `[]` / `false`. Every other non-zero exit throws
 * the classified failure, so "git broke" is distinct from "nothing there".
 * `git.try.*` is for callers that must tolerate failure. `git.soft.*` is for
 * callers whose fallback is the verb's own absence value.
 *
 * The verb table in `./verbs.ts` is the single definition of every argv,
 * every absence code and every parser, for both clients. Two are in files of
 * their own: `version` in `./git-version.ts`, and the argv and parsing of
 * `catFileBatch` and `catFileBatchChunks` in `./cat-file.ts`.
 *
 * What each client writes itself can differ, so a change to it must be made in
 * both. Besides passing a call's arguments to the verb and running it, that is
 * mainly:
 *
 *   - helpers that compose other verbs: `remoteOwnerRepo`, `hasHistory`,
 *     `mainCheckout`, `repoState`, `isDirty`, `branchExists`, `refs`,
 *     `logLines`, and those under "composed operations", such as `commitOnly`;
 *   - the methods that do not go through a verb: `raw` and the others named
 *     `raw…`, `fileBytesAt`, and the loops of the two batch reads;
 *   - the answer for an empty list, given without running git, in
 *     `checkIgnore`, `checkIgnoreVerbose`, `checkAttr` and `checkoutSide`.
 *
 * Subpath exports: `./client` is everything here except the git-reference
 * parsers, the remote matching built on them, and the checkout walks (and so
 * without `hosted-git-info` on the module graph); `./testing` is the
 * temp-repo fixture builder.
 */

export * from './client.ts'

export {
  parseGitUrl,
  gitSshUrl,
  parseRemoteRepo,
  parseRepoRef,
  type GitHostInfo,
  type RemoteRepo,
  type RepoRef,
  type CloneProtocol,
} from './git-url.ts'

export {
  readRemote,
  sshAliasResolver,
  isSshRemote,
  sameRepo,
  type SshAliasResolver,
  type RepoCoordinate,
} from './remote-match.ts'

export {
  checkoutRoot,
  discoverCheckouts,
  scanForCheckouts,
  DEFAULT_MAX_DEPTH,
  DEFAULT_WARN_AFTER,
} from './checkout-root.ts'
export type { CheckoutScan, DiscoverCheckoutsOptions } from './checkout-root.ts'
