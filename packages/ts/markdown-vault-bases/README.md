# @osdlc/markdown-vault-bases

Runs Obsidian Bases (`.base`) files against a folder of Markdown notes. It evaluates their filters,
formulas, views and summaries in memory. The Obsidian app is not involved.

```ts
import { readFile } from 'node:fs/promises'
import { scanVault } from '@osdlc/markdown-corpus'
import { parseBase, runView } from '@osdlc/markdown-vault-bases'

const vault = await scanVault('/path/to/vault')
const base = parseBase(await readFile('tasks.base', 'utf8'))
const { rows, total } = runView(vault, base, 'All tasks')
```

This package was `@osdlc/markdown-vault-query`. It has the same code under a new name.

## Who it is for

Use it in a Node program that needs the rows of a Base without Obsidian: a report, an export, a
check in CI, or a command that lists notes. It computes the data of a view: rows, groups and
summaries. It does not draw tables or cards.

## Install

```sh
npm install @osdlc/markdown-vault-bases
```

ESM only. Node 22 or later. The vault comes from
[`@osdlc/markdown-corpus`](../markdown-corpus), which is a dependency.

## Use

Run one view of a `.base` file. The `thisPath` option sets what `this` means in expressions:

```ts
import { runView } from '@osdlc/markdown-vault-bases'

const { rows, groups, summaries, total } = runView(vault, base, 'All tasks', {
  thisPath: 'tasks/tasks.base',
})
```

Filter the notes with one expression:

```ts
import { queryExpression } from '@osdlc/markdown-vault-bases'

const late = queryExpression(vault, 'due < today() && status != "done"')
```

Page through the matches with `queryVault`. It returns one page of notes and the `total` before
paging. `offset` and `limit` must be non-negative integers, or it throws a `RangeError`:

```ts
import { queryVault } from '@osdlc/markdown-vault-bases'

const { notes, total } = queryVault(vault, { filter: 'status == "open"', offset: 20, limit: 10 })
```

To evaluate many expressions against one vault yourself, build one link resolver with
`runLinkResolver(vault)` and pass it to `evaluate` as `resolveLink` in the context. Then the table of
note names is built once. Build a new one after the vault changes.

Build the vault from note data that you already hold, such as the result of an API call. Use
`createVaultIndex` from `@osdlc/markdown-corpus`. With `{ resolveLinks: true }` it resolves links
and fills in backlinks by the same rules as `scanVault`.

In an expression, a frontmatter string that is a wikilink becomes a Link value. A string in ISO
date form becomes a Date value.

## Command line

The package installs a `markdown-vault-bases` command:

```sh
markdown-vault-bases query tasks.base --vault ./vault
markdown-vault-bases filter 'file.hasTag("work") && file.mtime > now() - "7d"' --vault ./vault
markdown-vault-bases check a.base b.base
markdown-vault-bases views tasks.base
```

- `query` prints one view as a table. `--json` prints JSON. `--view <name>` picks the view; the
  default is the first one. `--this <path>` sets `this`; the default is the base file when it is
  inside the vault.
- `filter` prints the paths of the notes that match an expression. It takes `--this` and `--json` too.
- `check` parses each `.base` file and exits 1 if one fails.
- `views` lists the views of a `.base` file.

`--vault <dir>` is the folder to scan. The default is the current folder.

A value follows its option as the next argument or after `=`. An unknown option, an option that the
command does not take, or an option with no value prints one line on stderr and exits 1. An argument after `--` is not read as an option. Put an expression that starts with `-`
there:

```sh
markdown-vault-bases filter --vault ./vault -- '-price < 0'
```

## What it supports

This list follows the code. The syntax is the one in the
[Obsidian Bases help](https://help.obsidian.md/bases/syntax).

- **Filters.** A string expression, or an `and`, `or` or `not` group of them. `not` means none of
  the entries. A base has global filters. A view has its own.
- **Expressions.** Arithmetic, comparison and boolean operators. Method calls. Indexing with
  `list[0]` and `obj["key"]`. Literals for lists, objects and regular expressions. The scopes
  `note.`, `file.` and `formula.`, bare property names, and `this`.
- **Global functions.** `date`, `duration`, `escapeHTML`, `file`, `html`, `icon`, `if`, `image`,
  `link`, `list`, `max`, `min`, `now`, `number`, `random`, `today`.
- **Methods.** Any value: `toString`, `isTruthy`, `isType`, `isEmpty`. String: `contains`,
  `containsAll`, `containsAny`, `startsWith`, `endsWith`, `lower`, `title`, `trim`, `reverse`,
  `repeat`, `slice`, `split`, `replace`, `length`. Number: `abs`, `ceil`, `floor`, `round`,
  `toFixed`. List: `contains`, `containsAll`, `containsAny`, `join`, `reverse`, `flat`, `unique`,
  `sort`, `slice`, `sum`, `mean`, `average`, `median`, `stddev`, `length`, and `filter`, `map` and
  `reduce` with `value`, `index` and `acc` in scope. Date: `date`, `time`, `format`, `relative`, and
  the fields `year` to `millisecond`. Duration: the fields `days` to `milliseconds`. Link:
  `asFile`, `linksTo`. File: `hasTag`, `hasLink`, `hasProperty`, `inFolder`, `asLink`. Regexp:
  `matches`. Object: `keys`, `values`.
- **Dates.** `format` takes Moment-style tokens. A date plus a duration string works:
  `now() + "1d"`. `date + "1M"` adds calendar months.
- **Views.** `table`, `cards`, `list` and other types. `order` lists the columns. `sort` takes
  several keys; the older `column:` spelling of `property:` is read too. `groupBy` and `limit` are
  supported. Keys that the package does not model are kept as written.
- **Summaries.** Built in: `Average`, `Sum`, `Min`, `Max`, `Median`, `Stddev`, `Range`,
  `Earliest`, `Latest`, `Checked`, `Unchecked`, `Empty`, `Filled`, `Unique`. A custom summary is a
  formula over `values`.
- **Errors.** An error in one cell becomes an `ErrorValue` in that cell. It does not fail the
  query, as in Obsidian.

## Errors

- `parseBase` throws `BaseParseError`. Its `path` says where in the file, and its `cause` holds the
  YAML or expression error behind it.
- `parseExpression` throws `ExpressionError`.
- `evaluate` throws `ExpressionEvalError`, which is not the global `EvalError`. `evaluateSafe`
  returns an `ErrorValue` instead.

Input nested too deeply for the stack ends in the same errors: `BaseParseError`, `ExpressionError`,
or an `ErrorValue`. So does a cell whose lists or objects nest more than 500 deep. Only `evaluate` lets the `RangeError` through.

## Not implemented

- Drawing. The package returns data, not tables, cards or maps.
- File watching. `file.backlinks` is computed when the vault is scanned.
- Functions that a plugin registers.

## Stability

The package is at 0.x. Every export has an `@experimental` tag in its TSDoc and may change in a
minor release. Changes are in the [CHANGELOG](./CHANGELOG.md).

The experimental exports:

- `parseBase`, `extractEmbeddedBases`, `BaseParseError`, `BaseDef`, `BaseViewDef`, `FilterNode`, `SortKey`
- `parseExpression`, `ExpressionError`, `tokenize`, `Token`, `TokenType`
- `Expr`, `LiteralExpr`, `RegexExpr`, `ListExpr`, `ObjectExpr`, `IdentExpr`, `PropExpr`, `IndexExpr`, `CallExpr`, `MethodExpr`, `UnaryExpr`, `BinaryOp`, `BinaryExpr`
- `evaluate`, `evaluateSafe`, `resolveNote`, `runLinkResolver`, `EvalContext`
- `DateValue`, `DurationValue`, `LinkValue`, `FileValue`, `RegexpValue`, `HtmlValue`, `ImageValue`, `IconValue`, `ErrorValue`, `ExpressionEvalError`, `LinkResolver`, `Value`
- `isTruthy`, `isEmptyValue`, `valueEquals`, `compareValues`, `toDisplayString`, `toNumber`, `typeName`, `parseDate`, `parseDuration`, `fromFrontmatter`
- `formatDateMoment`, `formatRelative`
- `runView`, `queryBase`, `queryExpression`, `queryVault`, `selectView`, `matchesFilter`, `evaluatePropertyId`
- `QueryOptions`, `FilterQueryOptions`, `FilterQueryResult`, `ViewResult`, `ViewRow`, `ViewGroup`

A test checks that this list and the tags agree.

## Security

The command reads the files you point it at. Use it on folders you trust. A regular expression in a
base or a filter can take unbounded time, so do not run one from a party you do not trust in a
process you share. See [SECURITY.md](./SECURITY.md).

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md). Design decisions and open tasks are in
[docs/planning](https://github.com/osdlc/osdlc/tree/main/packages/ts/markdown-vault-bases/docs/planning).
Test fixture vaults are under `tests/fixtures`.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
