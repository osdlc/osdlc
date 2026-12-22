/**
 * Cross-field rules, evaluated once for every reader: the validator and the zod emitter call
 * {@link evaluateRule} and differ only in how they word a failure and how they test a
 * `matchesWhen` spec.
 */
import type { Rule, Spec, Where } from './pack.ts'
import { read, regex } from './values.ts'

/**
 * The name of a rule: `requiredWhen`, `allowedWhen`, `forbiddenWhen`, `matchesWhen` or `contains`.
 *
 * @experimental
 */
export type RuleName = 'requiredWhen' | 'allowedWhen' | 'forbiddenWhen' | 'matchesWhen' | 'contains'

/** Every rule body: the prop it constrains, the pack's message, and what its kind adds. */
type Bodies = { [R in Rule as keyof R & string]: R[keyof R] }
/**
 * The body of the rule named `N`: the prop it constrains, the pack's message, and what that rule adds.
 *
 * @experimental
 */
export type RuleBody<N extends RuleName = RuleName> = Bodies[N]

/**
 * A rule's name and body: `{ requiredWhen: b }` is `['requiredWhen', b]`.
 *
 * @experimental
 */
export const ruleOf = (rule: Rule): [RuleName, RuleBody] =>
  Object.entries(rule)[0] as [RuleName, RuleBody]

/**
 * How a rule failed. `I` is what the reader's spec test reports for a `matchesWhen`; it is
 * carried in `issue`.
 *
 * @experimental
 */
export type RuleFailure<I = unknown> = {
  [N in RuleName]: {
    rule: N
    body: RuleBody<N>
    /** `contains`: how many items matched. */
    found?: number
    /** `matchesWhen`: what the spec test reported. */
    issue?: I
  }
}[RuleName]

/** Whether every prop of `where` has its value, or one of its values. */
const whereHolds = (value: Record<string, unknown>, where: Where): boolean =>
  Object.entries(where).every(([k, want]) =>
    Array.isArray(want) ? want.includes(read(value, k) as never) : read(value, k) === want,
  )

/**
 * `where` in words: `state is closed and kind is a or b`.
 *
 * @experimental
 */
export const describeWhere = (where: Where): string =>
  Object.entries(where)
    .map(([k, v]) => `${k} is ${Array.isArray(v) ? v.join(' or ') : String(v)}`)
    .join(' and ')

/**
 * Evaluate one rule over a record's value, or undefined when it holds. `test` checks a
 * `matchesWhen` value against its spec and returns what failed, or undefined.
 *
 * @experimental
 */
export function evaluateRule<I>(
  rule: Rule,
  value: Record<string, unknown>,
  test: (spec: Spec, v: unknown) => I | undefined,
): RuleFailure<I> | undefined {
  const [name, body] = ruleOf(rule)
  const present = read(value, body.prop) !== undefined
  const fail = (more: { found?: number; issue?: I } = {}) =>
    ({ rule: name, body, ...more }) as RuleFailure<I>
  switch (name) {
    case 'requiredWhen': {
      const { where } = body as RuleBody<'requiredWhen'>
      return !present && whereHolds(value, where) ? fail() : undefined
    }
    case 'allowedWhen': {
      const { where } = body as RuleBody<'allowedWhen'>
      return present && !whereHolds(value, where) ? fail() : undefined
    }
    case 'forbiddenWhen': {
      const { where } = body as RuleBody<'forbiddenWhen'>
      return present && whereHolds(value, where) ? fail() : undefined
    }
    case 'matchesWhen': {
      const { where, spec } = body as RuleBody<'matchesWhen'>
      if (!present || !whereHolds(value, where)) return undefined
      const issue = test(spec, value[body.prop])
      return issue === undefined ? undefined : fail({ issue })
    }
    case 'contains': {
      const { pattern, min = 1, max } = body as RuleBody<'contains'>
      const v = read(value, body.prop)
      if (!Array.isArray(v)) return undefined
      const re = regex(pattern)
      const found = v.filter((x) => typeof x === 'string' && re.test(x)).length
      return found < min || (max !== undefined && found > max) ? fail({ found }) : undefined
    }
  }
}

/**
 * The validator's wording of a failure, relative to the failing prop, when the rule gives no
 * `message`. A `matchesWhen` names what its spec reported.
 *
 * @experimental
 */
export function ruleMessage(f: RuleFailure<{ message: string }>): string {
  switch (f.rule) {
    case 'requiredWhen':
      return `is required when ${describeWhere(f.body.where)}`
    case 'allowedWhen':
      return `is allowed only when ${describeWhere(f.body.where)}`
    case 'forbiddenWhen':
      return `is not allowed when ${describeWhere(f.body.where)}`
    case 'matchesWhen':
      return `${f.issue!.message} when ${describeWhere(f.body.where)}`
    case 'contains': {
      const { pattern, min = 1, max } = f.body
      const count = max === min ? min : max === undefined ? `at least ${min}` : `${min} to ${max}`
      return `must contain ${count} item(s) matching ${pattern}; found ${f.found}`
    }
  }
}
