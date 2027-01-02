/**
 * Turns the issues of a schema check into the spec's problems, by rules that
 * do not depend on the schema library, so a reader in another language names
 * the same fault the same way.
 */

import type { z } from 'zod'

import type { ConfigProblem, ProblemKind } from './problems.ts'

type Issue = z.core.$ZodIssue

/**
 * The problems of `issues`, with each path under `prefix`.
 *
 * - A key a mapping does not define is `unknown_key`, at the key.
 * - A check of the spec's own (a name, a path, a repository) carries its kind.
 * - A value that may take several forms (a command or a `run` step, a name or
 *   a list or a map) is checked against the form of its own type: text
 *   against the text form, a list against the list form, a mapping against
 *   the mapping form. Its problems are that form's. A value of no accepted
 *   type is `invalid`.
 * - Anything else is `invalid`.
 */
export function problemsOf(prefix: readonly string[], issues: readonly Issue[]): ConfigProblem[] {
  const out: ConfigProblem[] = []
  for (const issue of issues) {
    const at = [...prefix, ...issue.path.map(String)]
    const where = at.length > 0 ? at.join('.') : '(root)'
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) {
        out.push({
          kind: 'unknown_key',
          path: [...at, key].join('.'),
          message: 'the spec does not define this key',
        })
      }
    } else if (issue.code === 'invalid_union') {
      const form = issue.errors.find(
        (option) => !option.some((i) => i.code === 'invalid_type' && i.path.length === 0),
      )
      if (form === undefined) {
        out.push({ kind: 'invalid', path: where, message: 'not a form this value can take' })
      } else out.push(...problemsOf(at, form))
    } else {
      const params = issue.code === 'custom' ? (issue.params as { kind?: ProblemKind }) : undefined
      out.push({ kind: params?.kind ?? 'invalid', path: where, message: issue.message })
    }
  }
  return out
}
