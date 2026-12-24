/**
 * Runs a SCIP indexer over a repository's projects and hands back the files it wrote.
 * Today that is scip-typescript, once per TypeScript project: each directory holding a
 * `tsconfig.json` beside a `package.json`. The repository root counts only when no other
 * project does, since a root config usually spans its members. Projects run a few at a
 * time; one that fails is reported and skipped, not fatal.
 *
 * The indexer type-checks, so this is the slow extractor: seconds per project, cached
 * by whoever keeps the index file for the revision.
 */
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { spawnRunnerAsync, type AsyncCommandRunner } from '@osdlc/command-seam'

/** @experimental */
export interface ScipRunOptions {
  /** Where the `.scip` files go. */
  outDir: string
  /** Projects at once. Default 4. */
  concurrency?: number
  /** The indexer's command line before its arguments. Default `npx --yes @sourcegraph/scip-typescript@0.6.0`. */
  command?: string[]
  /** Per project. Default ten minutes. */
  timeoutMs?: number
  runner?: AsyncCommandRunner
  onProgress?: (line: string) => void
}

/** @experimental */
export interface ScipRun {
  /** Loaded in this order; the prefix is the project's directory. */
  files: { file: string; prefix: string }[]
  failed: { project: string; reason: string }[]
}

const DEFAULT_COMMAND = ['npx', '--yes', '@sourcegraph/scip-typescript@0.6.0']

/**
 * The TypeScript projects among a repository's paths.
 *
 * @experimental
 */
export function typescriptProjects(paths: readonly string[]): string[] {
  const has = new Set(paths)
  const dirs = paths
    .filter((p) => p === 'tsconfig.json' || p.endsWith('/tsconfig.json'))
    .map((p) => dirname(p).replace(/^\.$/, ''))
    .filter((d) => has.has(d ? `${d}/package.json` : 'package.json'))
    .filter((d) => !/(^|\/)(node_modules|fixtures?|__fixtures__|examples?)(\/|$)/.test(d))
  const members = dirs.filter((d) => d !== '')
  return members.length ? members.sort() : dirs
}

/** @experimental */
export async function runScipTypescript(
  root: string,
  projects: readonly string[],
  opts: ScipRunOptions,
): Promise<ScipRun> {
  mkdirSync(opts.outDir, { recursive: true })
  const [bin, ...pre] = opts.command ?? DEFAULT_COMMAND
  const runner = opts.runner ?? spawnRunnerAsync(bin!)
  const files: (ScipRun['files'][number] | undefined)[] = []
  const failed: ScipRun['failed'] = []
  let next = 0
  const worker = async () => {
    for (let i = next++; i < projects.length; i = next++) {
      const project = projects[i]!
      const file = join(opts.outDir, `${project.replace(/[^a-zA-Z0-9.-]+/g, '_') || 'root'}.scip`)
      const t0 = performance.now()
      const r = await runner.run([...pre, 'index', '--output', file], {
        cwd: join(root, project),
        timeoutMs: opts.timeoutMs ?? 600_000,
      })
      if (r.exitCode === 0) {
        files[i] = { file, prefix: project }
        opts.onProgress?.(
          `scip-typescript ${project || '.'}: ${Math.round(performance.now() - t0)} ms`,
        )
      } else {
        const reason = (r.stderr || r.stdout || `exit ${r.exitCode}`)
          .trim()
          .split('\n')
          .slice(-3)
          .join(' ')
        failed.push({ project, reason })
        opts.onProgress?.(`scip-typescript ${project || '.'} failed: ${reason}`)
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(opts.concurrency ?? 4, projects.length) }, worker),
  )
  return { files: files.filter((f) => f !== undefined), failed }
}
