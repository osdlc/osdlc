---
"@osdlc/code-stats": patch
---

Fixed: exports missed or invented in the API delta, files `count` left out though git lists them, wrong dependency bumps, and Markdown read wrongly after some fences.

- **Exported API:** a file with CRLF line ends reported none of its declarations. Code quoted in a multi-line template or string (`export const x` in a generator's template), and a string that opens with `export { a }`, counted as the file's own. A Rust signature was cut at the `;` of an array type or the `{` of a const argument, so `f(x: [u8; 4], y: u8)` could change unseen, and a new value of a Rust `const` or `static` counted as a change. So did a new member of a one-line `const enum`. `export type * from` was not read. A `/*` in JSX text could hide the exports after it; with `typescript` installed, it no longer does in a file that parses.
- **Counting files:** `.gitignore` patterns match by letter case, as git's do, unless the repository's config sets `core.ignoreCase`. `build` left out `Build/` on every system. A directory a deeper `.gitignore` lets back in (`!build/`) is counted; its files were left out.
- **`.gitattributes`:** `[id]` in a pattern is a character class only, `(auth)` and a leading `/!` are plain text, and `gen/**` no longer matches a file named `gen`, as in git.
- **Paths:** `count` accepts an absolute path that goes through a symlink into the directory, such as a shell's `$PWD`. It failed as outside.
- **Dependencies:** a package in two sections, such as `devDependencies` and `peerDependencies`, is compared section by section. The version it came from could be the other section's. A blank line in a `package.json` section no longer hides the entries after it, and `Cargo.toml` entries followed by a comment or written as `name.workspace = true` or `name.version = "1"` are read.
- **Categories:** a change of only the file mode is `mode` for tests, docs and instructions too, in the documented order.
- **Markdown and `--write`:** a line such as ` ```code``` text ` and a fence inside an HTML comment open no code fence, and ` ```js ` inside a fence does not close it. After one, comments were counted as docs, and `diff --write` and `describe --write` could add their blocks a second time or put a stray fence in the PR description. A `## Change statistics` heading inside an HTML comment no longer draws the block into the comment, and a comment left open at the end is closed before the block, as a fence is.
- **`prep`:** `export { x as default }` is not flagged `test-only-export`, as no other default export is.
- A file holding only a byte-order mark has one line, as git counts it.
- The guide's custom scanner returned one kind too many for a file with a final newline, so it was never used. It is corrected.
