/**
 * The `when` expression language: the availability clause on a
 * `CommandContribution`. Evaluated against the reactive context keys.
 *
 * Grammar, loosest binding first:
 *
 *   expr    := or
 *   or      := and ( '||' and )*
 *   and     := compare ( '&&' compare )*
 *   compare := unary ( ( '==' | '!=' ) unary )?
 *   unary   := '!' unary | primary
 *   primary := KEY | 'string' | "string" | true | false | '(' expr ')'
 *
 * A KEY is `[A-Za-z_][A-Za-z0-9_.-]*`, so `panelFocus.terminal` is one key.
 * Nothing else is accepted: no key-to-key comparison, no numbers, no `<` or
 * `in`. {@link parseWhen} throws a {@link WhenSyntaxError} at manifest load,
 * so a bad clause fails the module rather than silently never matching.
 *
 * Meaning of a bare key: its truthiness (an unset key is false). `key == true`
 * and `key == false` compare truthiness too, so `x == false` holds for an unset
 * `x`. `key == 'text'` holds only for a key whose value is that string; an unset
 * key equals no string, so `key != 'text'` holds for it. A number compares as its
 * string, so `n == '1'` holds for 1. Since `== true` is truthiness, `key == true`
 * holds for a key set to any non-empty string.
 *
 * `!` binds tighter than `==`, so `!a == 'x'` is rejected ("not an expression")
 * rather than read as `!(a == 'x')`; write the parentheses.
 */

/**
 * A value a context key can hold.
 *
 * @experimental
 */
export type ContextValue = boolean | string | number

/**
 * What {@link parseWhen} throws for a clause it cannot parse. `source` is the
 * clause.
 *
 * @experimental
 */
export class WhenSyntaxError extends Error {
  constructor(
    message: string,
    readonly source: string,
  ) {
    super(`invalid when clause ${JSON.stringify(source)}: ${message}`)
    this.name = 'WhenSyntaxError'
  }
}

type Operand = { kind: 'key'; name: string } | { kind: 'lit'; value: string | boolean }

type Node =
  | Operand
  | { kind: 'not'; operand: Node }
  | { kind: 'and' | 'or'; left: Node; right: Node }
  | { kind: 'eq' | 'ne'; left: Operand; right: Operand }

/**
 * A parsed clause: evaluate it against any key lookup.
 *
 * @experimental
 */
export interface WhenExpression {
  readonly source: string
  /** Every context key the clause reads. */
  readonly keys: ReadonlySet<string>
  /** The strings the clause compares each key with; a key it only tests for truth is absent. */
  readonly literals: ReadonlyMap<string, ReadonlySet<string>>
  evaluate(lookup: (key: string) => ContextValue | undefined): boolean
}

type Token =
  | { t: 'key'; v: string }
  | { t: 'str'; v: string }
  | { t: 'op'; v: '&&' | '||' | '!' | '==' | '!=' | '(' | ')' }
  | { t: 'end' }

const KEY_START = /[A-Za-z_]/
const KEY_PART = /[A-Za-z0-9_.-]/

function tokenize(source: string): Token[] {
  const out: Token[] = []
  let i = 0
  while (i < source.length) {
    const c = source[i]!
    if (/\s/.test(c)) {
      i++
    } else if (c === "'" || c === '"') {
      const end = source.indexOf(c, i + 1)
      if (end === -1) throw new WhenSyntaxError('unterminated string', source)
      out.push({ t: 'str', v: source.slice(i + 1, end) })
      i = end + 1
    } else if (KEY_START.test(c)) {
      let j = i + 1
      while (j < source.length && KEY_PART.test(source[j]!)) j++
      out.push({ t: 'key', v: source.slice(i, j) })
      i = j
    } else {
      const two = source.slice(i, i + 2)
      if (two === '&&' || two === '||' || two === '==' || two === '!=') {
        out.push({ t: 'op', v: two })
        i += 2
      } else if (c === '!' || c === '(' || c === ')') {
        out.push({ t: 'op', v: c })
        i++
      } else {
        throw new WhenSyntaxError(`unexpected character ${JSON.stringify(c)} at ${i}`, source)
      }
    }
  }
  out.push({ t: 'end' })
  return out
}

function parseTokens(
  tokens: Token[],
  source: string,
): { node: Node; keys: Set<string>; literals: Map<string, Set<string>> } {
  let pos = 0
  const keys = new Set<string>()
  const literals = new Map<string, Set<string>>()
  const peek = () => tokens[pos]!
  const isOp = (v: string) => peek().t === 'op' && (peek() as { v: string }).v === v
  const fail = (message: string): never => {
    throw new WhenSyntaxError(message, source)
  }

  const parseOr = (): Node => {
    let left = parseAnd()
    while (isOp('||')) {
      pos++
      left = { kind: 'or', left, right: parseAnd() }
    }
    return left
  }
  const parseAnd = (): Node => {
    let left = parseCompare()
    while (isOp('&&')) {
      pos++
      left = { kind: 'and', left, right: parseCompare() }
    }
    return left
  }
  const parseCompare = (): Node => {
    const left = parseUnary()
    if (isOp('==') || isOp('!=')) {
      const kind = isOp('==') ? 'eq' : 'ne'
      pos++
      const right = parseUnary()
      const operand = (n: Node): Operand =>
        n.kind === 'key' || n.kind === 'lit'
          ? n
          : fail('== and != compare a key with a literal, not an expression')
      const l = operand(left)
      const r = operand(right)
      if (l.kind === r.kind) {
        return fail(
          l.kind === 'key'
            ? '== and != compare a key with a literal, not two keys'
            : '== and != compare a key with a literal, not two literals',
        )
      }
      if (isOp('==') || isOp('!=')) fail('comparisons do not chain; combine them with && or ||')
      const [key, literal] = l.kind === 'key' ? [l, r] : [r, l]
      if (key.kind === 'key' && literal.kind === 'lit' && typeof literal.value === 'string') {
        const values = literals.get(key.name) ?? new Set<string>()
        literals.set(key.name, values.add(literal.value))
      }
      return { kind, left: l, right: r }
    }
    return left
  }
  const parseUnary = (): Node => {
    if (isOp('!')) {
      pos++
      return { kind: 'not', operand: parseUnary() }
    }
    return parsePrimary()
  }
  const parsePrimary = (): Node => {
    const tok = peek()
    pos++
    if (tok.t === 'key') {
      if (tok.v === 'true' || tok.v === 'false') return { kind: 'lit', value: tok.v === 'true' }
      keys.add(tok.v)
      return { kind: 'key', name: tok.v }
    }
    if (tok.t === 'str') return { kind: 'lit', value: tok.v }
    if (tok.t === 'op' && tok.v === '(') {
      const inner = parseOr()
      if (!isOp(')')) fail('missing closing parenthesis')
      pos++
      return inner
    }
    return fail(tok.t === 'end' ? 'unexpected end of expression' : `unexpected ${describe(tok)}`)
  }

  const node = parseOr()
  if (peek().t !== 'end') fail(`unexpected ${describe(peek())}`)
  return { node, keys, literals }
}

function describe(tok: Token): string {
  return tok.t === 'end' ? 'end' : tok.t === 'op' ? `'${tok.v}'` : JSON.stringify(tok.v)
}

type Lookup = (key: string) => ContextValue | undefined

function valueOf(node: Operand, lookup: Lookup): ContextValue | undefined {
  return node.kind === 'key' ? lookup(node.name) : node.value
}

function equal(left: Operand, right: Operand, lookup: Lookup): boolean {
  const [key, lit] = left.kind === 'key' ? [left, right] : [right, left]
  const actual = valueOf(key, lookup)
  const expected = (lit as { value: string | boolean }).value
  if (typeof expected === 'boolean') return Boolean(actual) === expected
  return actual !== undefined && String(actual) === expected
}

function run(node: Node, lookup: Lookup): boolean {
  switch (node.kind) {
    case 'key':
      return Boolean(lookup(node.name))
    case 'lit':
      return Boolean(node.value)
    case 'not':
      return !run(node.operand, lookup)
    case 'and':
      return run(node.left, lookup) && run(node.right, lookup)
    case 'or':
      return run(node.left, lookup) || run(node.right, lookup)
    case 'eq':
      return equal(node.left, node.right, lookup)
    case 'ne':
      return !equal(node.left, node.right, lookup)
  }
}

const cache = new Map<string, WhenExpression>()

/**
 * Parse a clause, throwing {@link WhenSyntaxError} on anything outside the grammar. Cached by source.
 *
 * @experimental
 */
export function parseWhen(source: string): WhenExpression {
  const hit = cache.get(source)
  if (hit) return hit
  const { node, keys, literals } = parseTokens(tokenize(source), source)
  const expression: WhenExpression = {
    source,
    keys,
    literals,
    evaluate: (lookup) => run(node, lookup),
  }
  cache.set(source, expression)
  return expression
}
