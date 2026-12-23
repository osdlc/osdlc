# @osdlc/prettier-config

A shared [Prettier](https://prettier.io) config: no semicolons, single quotes,
trailing commas everywhere, 100 columns, two-space indent, and
`htmlWhitespaceSensitivity: "ignore"`. `.md` files are left alone (see below).

## Install

```sh
npm install --save-dev @osdlc/prettier-config prettier
```

`pnpm add -D @osdlc/prettier-config prettier` and `yarn add -D @osdlc/prettier-config prettier` work too.

## Use

Name the package in your Prettier config. In `package.json`:

```json
{ "prettier": "@osdlc/prettier-config" }
```

Or in a `.prettierrc`:

```text
"@osdlc/prettier-config"
```

The quotes are required in `.prettierrc`. It is parsed as YAML, and YAML
reserves `@` at the start of an unquoted value.

## Whitespace in HTML and Vue

`htmlWhitespaceSensitivity: "ignore"` lets Prettier add or remove whitespace
around and inside inline elements, which can change what the browser shows. For
example, this config formats

```html
<p>See <a href="#">the docs</a>.</p>
```

as

```html
<p>
  See
  <a href="#">the docs</a>
  .
</p>
```

and the browser then shows a space before the full stop. In a Vue template a
space can also disappear: by default, Vue drops whitespace between two elements
when it contains a line break, so `<b>two</b> <i>three</i>` loses its space.

To avoid most of this, set the option to `"css"`, Prettier's default, or to
`"strict"`. `"css"` goes by each tag's default display, and `"strict"` treats
whitespace around every tag as significant. In a Vue template Prettier can still
break a long line between two elements, and that space is lost.

Use a `prettier.config.mjs` in place of the `"prettier"` key or `.prettierrc`
above. Prettier reads only one config file in a folder, and it looks for those
two first:

```js
import base from '@osdlc/prettier-config' with { type: 'json' }

export default { ...base, htmlWhitespaceSensitivity: 'css' }
```

## Indentation and `.editorconfig`

The config sets neither `useTabs` nor `endOfLine`. Prettier also reads
`.editorconfig`, so one with `indent_style = tab` gives tabs instead of the two
spaces, and its `end_of_line` applies too.

## `.md` files are not formatted

The config has one override. It stops Prettier from formatting `.md` files:

```json
{ "files": "*.md", "options": { "requirePragma": true } }
```

Prettier pads markdown table columns on every pass, which conflicts with a
dedicated markdown formatter. Prettier has no config option to exclude a
language. `overrides` sets options, there is no `ignore` key, and
`excludeFiles` only removes a file from that override's options. With
`requirePragma` set, Prettier returns a file unchanged when it lacks a
`@format` or `@prettier` pragma. A file that adds the pragma is formatted
again.

Prettier still formats `.mdx`, `.markdown` and its other markdown file names,
because `files: "*.md"` does not match them.

## Ignore files

`.prettierignore` is read from the directory Prettier runs in and does not
cascade, so each project keeps its own. This package does not ship one.

## Source and releases

Developed and released in
[osdlc/osdlc](https://github.com/osdlc/osdlc/tree/main/packages/ts/prettier-config),
under `packages/ts/prettier-config`. Report issues at
[osdlc/osdlc/issues](https://github.com/osdlc/osdlc/issues).

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
