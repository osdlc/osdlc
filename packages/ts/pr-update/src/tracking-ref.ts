/**
 * The tracking ref of `branch` at `remote`, by its full name. git reads the short `origin/main` as
 * a tag or a local branch of that name first, so every git call gets this one. The short name is
 * for pr-update's own messages.
 */
export function trackingRef(remote: string, branch: string): string {
  return `refs/remotes/${remote}/${branch}`
}
