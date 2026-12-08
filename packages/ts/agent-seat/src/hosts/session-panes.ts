/**
 * A host's memory of which pane belongs to which session:
 * `<runtime>/hosts/<name>/sessions/<slug>.json` ({@link sessionIdSlug}), holding the session id,
 * the host's own pane identifier (WezTerm's pane id, Orca's terminal handle, herdr's pane id)
 * and the cwd it was opened in. The host writes it when it opens a pane for a session and resolves a
 * later `send`/`find`/`focus`/`capture`/`close` for that session through it,
 * so two sessions in one worktree reach two different panes.
 *
 * The identifier is only a hint: a host checks it against its own live
 * listing before acting, because panes close and a restarted app reissues ids.
 */

import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { ensureDir, readJsonOrNull, sessionIdSlug, writeJsonAtomic } from '../util.ts'
import { isRecord } from '../json.ts'

/** What a host remembers about the pane it opened for a session. */
export interface RememberedPane {
  /** The host's own pane identifier. */
  pane: string
  /** The working directory the pane was opened in, so a reissued id can be told from the original. */
  cwd: string
}

/**
 * `<dir>/sessions/<slug>.json`: one file per session, so concurrent launches never overwrite each
 * other. The name is a slug with a 128-bit hash, not the id itself, so it is unique on
 * case-insensitive file systems and valid on Windows.
 */
function filePath(dir: string, sessionId: string): string {
  return join(dir, 'sessions', `${sessionIdSlug(sessionId, 32)}.json`)
}

/** The pane remembered for `sessionId`, or null. A file that names another id is ignored. */
export function recallSessionPane(dir: string, sessionId: string): RememberedPane | null {
  const data = readJsonOrNull(filePath(dir, sessionId))
  if (!isRecord(data) || data['id'] !== sessionId) return null
  const { pane, cwd } = data
  return typeof pane === 'string' && typeof cwd === 'string' ? { pane, cwd } : null
}

/** One remembered pane with the session it belongs to. */
export interface SessionPane extends RememberedPane {
  sessionId: string
}

/**
 * Every pane remembered under `dir`, newest file first: the way back from a pane in a host's
 * listing to the session it was opened for ({@link sessionOfPane}). An unreadable directory or
 * file is skipped.
 */
export function rememberedSessionPanes(dir: string): SessionPane[] {
  const folder = join(dir, 'sessions')
  let names: string[]
  try {
    names = readdirSync(folder).filter((n) => n.endsWith('.json'))
  } catch {
    return []
  }
  const found: Array<SessionPane & { mtimeMs: number }> = []
  for (const name of names) {
    const path = join(folder, name)
    const data = readJsonOrNull(path)
    if (!isRecord(data)) continue
    const { id, pane, cwd } = data
    if (typeof id !== 'string' || typeof pane !== 'string' || typeof cwd !== 'string') continue
    let mtimeMs = 0
    try {
      mtimeMs = statSync(path).mtimeMs
    } catch {
      // Sorted last.
    }
    found.push({ sessionId: id, pane, cwd, mtimeMs })
  }
  return found
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .map(({ sessionId, pane, cwd }) => ({ sessionId, pane, cwd }))
}

/**
 * The session a listed pane was opened for: the newest of `remembered` with that pane id that
 * `isSamePane` accepts, or null. A file stays after its session ends and a restarted app
 * reissues ids, so the id alone proves nothing: each host passes its own second check (the
 * pane's folder, or that it spawned the pane), run only for records with the id.
 */
export function sessionOfPane(
  remembered: readonly SessionPane[],
  pane: string,
  isSamePane: (r: SessionPane) => boolean,
): string | null {
  return remembered.find((r) => r.pane === pane && isSamePane(r))?.sessionId ?? null
}

/** The pane remembered for the request's session id, or null when it carries none or none was remembered. */
export function boundPane(dir: string, target: { sessionId?: string | undefined }): string | null {
  return target.sessionId === undefined
    ? null
    : (recallSessionPane(dir, target.sessionId)?.pane ?? null)
}

/**
 * Remembers `paneId` (opened in `cwd`) for `sessionId`. A failure is reported on stderr and
 * not thrown: the session still runs, and later requests for it resolve by `cwd`.
 */
export function rememberSessionPane(
  dir: string,
  sessionId: string,
  paneId: string,
  cwd: string,
): void {
  try {
    ensureDir(join(dir, 'sessions'))
    writeJsonAtomic(filePath(dir, sessionId), { id: sessionId, pane: paneId, cwd })
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    process.stderr.write(`[host] could not remember the pane of session ${sessionId}: ${detail}\n`)
  }
}
