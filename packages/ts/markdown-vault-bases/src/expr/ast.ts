/**
 * Expression AST for the Obsidian Bases expression language.
 *
 * Unlike a filter-only AST, every node is an expression producing a value;
 * filters are just expressions whose result is coerced to a boolean.
 *
 * @experimental
 */

export type Expr =
  | LiteralExpr
  | RegexExpr
  | ListExpr
  | ObjectExpr
  | IdentExpr
  | PropExpr
  | IndexExpr
  | CallExpr
  | MethodExpr
  | UnaryExpr
  | BinaryExpr

/** @experimental */
export interface LiteralExpr {
  kind: 'literal'
  value: string | number | boolean | null
}

/**
 * Regex literal: `/pattern/flags`.
 *
 * @experimental
 */
export interface RegexExpr {
  kind: 'regex'
  pattern: string
  flags: string
}

/** @experimental */
export interface ListExpr {
  kind: 'list'
  items: Expr[]
}

/**
 * Object literal: `{"a": 1, "b": 2}`.
 *
 * @experimental
 */
export interface ObjectExpr {
  kind: 'object'
  entries: Array<{ key: string; value: Expr }>
}

/**
 * Bare identifier: a note property, a scope root (file/formula/this/note), or a
 * local (value/index/acc in a lambda, values in a summary).
 *
 * @experimental
 */
export interface IdentExpr {
  kind: 'ident'
  name: string
}

/**
 * Dotted access that is not a call: `file.name`, `note.status`, `formula.total`.
 *
 * @experimental
 */
export interface PropExpr {
  kind: 'prop'
  object: Expr
  name: string
}

/**
 * Bracket access: `list[0]`, `file.properties["due date"]`.
 *
 * @experimental
 */
export interface IndexExpr {
  kind: 'index'
  object: Expr
  index: Expr
}

/**
 * Global function call: `today()`, `date("2025-01-01")`, `if(x, a, b)`.
 *
 * @experimental
 */
export interface CallExpr {
  kind: 'call'
  name: string
  args: Expr[]
}

/**
 * Method call on a receiver: `file.hasTag("x")`, `status.lower()`, `list.filter(value > 2)`.
 *
 * @experimental
 */
export interface MethodExpr {
  kind: 'method'
  object: Expr
  name: string
  args: Expr[]
}

/** @experimental */
export interface UnaryExpr {
  kind: 'unary'
  op: '!' | '-'
  operand: Expr
}

/** @experimental */
export type BinaryOp =
  '==' | '!=' | '>' | '<' | '>=' | '<=' | '&&' | '||' | '+' | '-' | '*' | '/' | '%'

/** @experimental */
export interface BinaryExpr {
  kind: 'binary'
  op: BinaryOp
  left: Expr
  right: Expr
}
