/**
 * The portfolio file, `osdlc/portfolio.yaml`: the repositories managed
 * together. A member is a repository or another portfolio, so portfolios can
 * nest. Nothing here reads a disk or a network: {@link resolvePortfolio}
 * takes a function that finds another portfolio.
 */

import { z } from 'zod'

import {
  NAME,
  PROJECT_PATH_PATTERN,
  REPOSITORY,
  isRepository,
  projectPathProblem,
} from './names.ts'
import { checkVersion, parseConfigText } from './project.ts'
import { problemsOf } from './issues.ts'
import type { Checked, ConfigProblem } from './problems.ts'

const repository = z
  .string()
  .superRefine((value, ctx) => {
    if (!isRepository(value)) {
      ctx.addIssue({
        code: 'custom',
        message: 'a repository is written `host/owner/name`, such as `github.com/osdlc/osdlc`',
        params: { kind: 'invalid_repo' },
      })
    }
  })
  .meta({ pattern: REPOSITORY.source })

const excluded = z
  .string()
  .superRefine((value, ctx) => {
    const problem = projectPathProblem(value)
    if (problem !== null) {
      ctx.addIssue({ code: 'custom', message: problem, params: { kind: 'invalid_path' } })
    }
  })
  .meta({ pattern: PROJECT_PATH_PATTERN })

/**
 * The schema of a portfolio file, without `version`, which the reader checks
 * itself.
 * @experimental
 */
export const PortfolioSchema = z
  .object({
    slug: z
      .string()
      .superRefine((value, ctx) => {
        if (!NAME.test(value)) {
          ctx.addIssue({
            code: 'custom',
            message: 'a name is lowercase words joined by `-`',
            params: { kind: 'invalid_name' },
          })
        }
      })
      .meta({ pattern: NAME.source })
      .optional()
      .describe("The portfolio's short name: lowercase words joined by `-`."),
    members: z
      .array(
        z.union([
          z
            .object({
              repo: repository.describe('A repository, written `host/owner/name`.'),
              exclude: z
                .array(excluded)
                .default([])
                .describe(
                  'Folders of that repository to leave out, as paths from its root, such as test fixtures that hold project files.',
                ),
            })
            .strict(),
          z
            .object({
              portfolio: repository.describe(
                'The repository that holds another portfolio file. Its members become members of this one.',
              ),
            })
            .strict(),
        ]),
      )
      .default([])
      .describe(
        'The repositories managed together, and the other portfolios whose members join them.',
      ),
  })
  .strict()

/**
 * A member of a portfolio file, in one shape.
 * @experimental
 */
export type PortfolioMember = { repo: string; exclude: string[] } | { portfolio: string }

/**
 * A portfolio file, checked.
 * @experimental
 */
export interface Portfolio {
  version: number
  slug: string | null
  members: PortfolioMember[]
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Check a parsed portfolio file. An empty file is a portfolio with no members.
 * @experimental
 */
export function checkPortfolio(doc: unknown): Checked<Portfolio> {
  const raw = doc ?? {}
  if (!isMapping(raw)) {
    return {
      ok: false,
      problems: [
        { kind: 'not_mapping', path: '(root)', message: 'the file must be a mapping of keys' },
      ],
    }
  }
  const problems: ConfigProblem[] = []
  const version = checkVersion(raw)
  if (typeof version !== 'number') problems.push(version)
  const body = Object.fromEntries(
    Object.entries(raw).filter(([key]) => key !== 'version' && !key.startsWith('x-')),
  )
  const result = PortfolioSchema.safeParse(body)
  if (!result.success) problems.push(...problemsOf([], result.error.issues))
  if (!result.success || problems.length > 0) return { ok: false, problems }

  const seen = new Set<string>()
  const members: PortfolioMember[] = []
  for (const [index, member] of result.data.members.entries()) {
    const id = 'repo' in member ? `repo ${member.repo}` : `portfolio ${member.portfolio}`
    if (seen.has(id)) {
      problems.push({
        kind: 'duplicate_member',
        path: `members.${index}`,
        message: `${id.split(' ')[1]} is listed twice`,
      })
      continue
    }
    seen.add(id)
    members.push(
      'repo' in member
        ? { repo: member.repo, exclude: [...member.exclude] }
        : { portfolio: member.portfolio },
    )
  }
  if (problems.length > 0) return { ok: false, problems }
  return {
    ok: true,
    value: {
      version: typeof version === 'number' ? version : 1,
      slug: result.data.slug ?? null,
      members,
    },
  }
}

/**
 * Check the text of a portfolio file.
 * @experimental
 */
export function parsePortfolio(text: string): Checked<Portfolio> {
  const doc = parseConfigText(text)
  return doc.ok ? checkPortfolio(doc.value) : doc
}

/**
 * One repository of a resolved portfolio: the folders to leave out, and the
 * portfolios it was reached through, outermost first (empty when the starting
 * portfolio lists it).
 * @experimental
 */
export interface PortfolioRepo {
  repo: string
  exclude: string[]
  via: string[]
}

/**
 * Every repository of a portfolio, with the members of the portfolios it
 * lists, and of theirs. `find` gives the portfolio file a repository holds,
 * or `null` when it holds none. `start`, when given, is the repository that
 * holds `portfolio`, so a loop back to it is caught.
 *
 * A repository reached more than once is listed once, as first reached, depth
 * first in file order. A `portfolio` member adds that portfolio's members, not
 * the repository that holds it. A loop is a `portfolio_cycle` problem that
 * names it, and a portfolio that cannot be found is `portfolio_not_found`.
 * @experimental
 */
export function resolvePortfolio(
  portfolio: Portfolio,
  find: (repo: string) => Portfolio | null,
  start?: string,
): Checked<PortfolioRepo[]> {
  const repos: PortfolioRepo[] = []
  const listed = new Set<string>()
  const done = new Set<string>()
  const walk = (current: Portfolio, trail: string[]): ConfigProblem | null => {
    for (const member of current.members) {
      if ('repo' in member) {
        if (listed.has(member.repo)) continue
        listed.add(member.repo)
        repos.push({
          repo: member.repo,
          exclude: [...member.exclude],
          via: trail.slice(start === undefined ? 0 : 1),
        })
        continue
      }
      const at = trail.indexOf(member.portfolio)
      if (at !== -1) {
        return {
          kind: 'portfolio_cycle',
          path: 'members',
          message: `portfolios list each other in a loop: ${[...trail.slice(at), member.portfolio].join(' -> ')}`,
        }
      }
      if (done.has(member.portfolio)) continue
      const inner = find(member.portfolio)
      if (inner === null) {
        return {
          kind: 'portfolio_not_found',
          path: 'members',
          message: `${member.portfolio} has no portfolio file that could be read`,
        }
      }
      const problem = walk(inner, [...trail, member.portfolio])
      if (problem !== null) return problem
      done.add(member.portfolio)
    }
    return null
  }
  const problem = walk(portfolio, start === undefined ? [] : [start])
  return problem === null ? { ok: true, value: repos } : { ok: false, problems: [problem] }
}
