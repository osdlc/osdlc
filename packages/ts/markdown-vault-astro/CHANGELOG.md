# @osdlc/markdown-vault-astro

## [Unreleased]

## [0.10.1] - 2026-12-29

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.29.0

## [0.10.0] - 2026-12-28

### Changed

- 94ee2e0: **Breaking:** the transform leaves out a symlink that leads out of the vault, or to a dot file or dot folder in it. It published what the link led to. Set `symlinks: follow` in the config for the old behaviour. A collection's `vaultDir` and `assets.vaultDir` may still be symlinks out of the vault, and a link into such a folder still counts.
- Updated dependencies:
  - @osdlc/cli-tool@0.28.0
  - @osdlc/markdown-render@0.8.8

## [0.9.10] - 2026-12-27

### Changed

- Updated dependencies:
  - @osdlc/markdown-link@0.13.0
  - @osdlc/markdown-render@0.8.7

## [0.9.9] - 2026-12-25

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.27.0
  - @osdlc/markdown-link@0.12.2

### Security

- fd7f7a4: the installed command no longer hands off to the copy of this package in the `node_modules` of the repository you stand in, so a repository cannot choose which copy of the tool runs. To run the version a project pins, start the command there with `npx --no-install` or `pnpm exec`. `dev link` works as before.

## [0.9.8] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/markdown-render@0.8.6

### Fixed

- 7368e77: `export-vault` no longer puts one asset over another of the same name. With an `x.png` at the vault root and another in `_attachments/`, an export into that vault put the first over the second. An asset still where it was published from outside `_attachments/`, with the same bytes, is no longer copied there a second time. If the vault's file differs from the published one, it is kept and a warning names both. An image URL that names a folder is reported as missing and no longer stops the export.

  Fixed: `export-vault` reads images with a `'title'` or `(title)`, a `<src>` or a src with balanced parentheses, which it left as they were without copying their files. It undoes a backslash escape in the src, and in the alt text. In a table cell it writes the alias as `\|alias`. An image whose alt text holds a bracket stays an image, since no embed can hold it.

  Fixed: links and embeds in an embedded note resolve as they do on the note's own page. A link with markup in its alias stayed as text, and a `[[Note]]` in a note that also defines `[Note]: url` failed the build. `![[Note]]` on a page that defines `[Note]: url` renders too. The message for a dangling link names the embedded note it is in.

  Fixed: an embedded note whose file ends in `.MD` is found.

  Fixed: asset lookup resolves `./`, `../` and a leading `/`, where it could pick another file of the same name. It finds a file whose name is stored in decomposed Unicode, or has a `#` in it. It reads an asset folder written as `./_attachments` like `_attachments`.

  Fixed: a media file with `--` or `...` in its name is found when Astro's smartypants has changed them.

  Fixed: `slugify` returns composed letters for Hangul and kana, and lowers the letters `™` and the like expand to.

  Fixed: `--clean` on a destination that is a symlink replaces the folder it names and keeps the link. It refuses when links make a destination the same as, or nested in, another collection's folder. An empty `--vault` or `--config` value is refused.

  Docs corrected: Astro 7 needs `@astrojs/markdown-remark` for remark plugins; a link to no note fails the build unless `danglingRefPolicy` is `warn`; `zod` is always loaded; `:slug` is the file's path as named, not Astro's slugged id. The README now covers `danglingRefPolicy`, a collection's `type`, the config defaults and what an export does.

## 0.9.7

### Patch Changes

- Updated dependencies [04325d0]
  - @osdlc/cli-tool@0.26.0

## 0.9.6

### Patch Changes

- Updated dependencies [323f422]
  - @osdlc/cli-tool@0.25.0

## 0.9.5

### Patch Changes

- 0760346: The README's link to `@osdlc/cli-tool`'s "Running from a checkout" section now reaches the heading.
- Updated dependencies [0760346]
  - @osdlc/cli-tool@0.24.1

## 0.9.4

### Patch Changes

- Updated dependencies [78c3f81]
  - @osdlc/markdown-link@0.12.0
  - @osdlc/markdown-render@0.8.4

## 0.9.3

### Patch Changes

- Updated dependencies [258b109]
  - @osdlc/cli-tool@0.24.0

## 0.9.2

### Patch Changes

- Updated dependencies [f65f8b3]
  - @osdlc/cli-tool@0.23.0

## 0.9.1

### Patch Changes

- Updated dependencies [0b3fbfa]
  - @osdlc/cli-tool@0.22.0

## 0.9.0

### Minor Changes

- e0460e9: `--clean` builds each destination aside and swaps it in, so a run that fails partway leaves the destination as it was. Destination files with no counterpart in the build are reported; `--clean` now refuses to remove them (exit non-zero, names listed) unless `--yes` is passed. New `--dry-run` for `transform` and `export-vault`, new `yes`, `added`, `changed`, `removed` and `orphans` in the API, and a warning about orphans without `--clean`.

## 0.8.5

### Patch Changes

- Updated dependencies [976bbee]
- Updated dependencies [976bbee]
  - @osdlc/cli-tool@0.21.0

## 0.8.4

### Patch Changes

- Updated dependencies [acf57e6]
  - @osdlc/cli-tool@0.20.0

## 0.8.3

### Patch Changes

- Updated dependencies [c2c14f1]
  - @osdlc/markdown-link@0.11.0
  - @osdlc/markdown-render@0.8.2

## 0.8.2

### Patch Changes

- Updated dependencies [55b4303]
  - @osdlc/cli-tool@0.19.0

## 0.8.1

### Patch Changes

- Updated dependencies [8694223]
  - @osdlc/markdown-link@0.10.0
  - @osdlc/markdown-render@0.8.1

## 0.8.0

### Minor Changes

- 258384e: First public release. Maps an Obsidian-style vault into Astro content collections: rewrites embeds and frontmatter asset references to published paths, copies the assets, and resolves `[[wikilinks]]` and `![[embeds]]` at build time with a remark plugin. Ships a `markdown-vault-astro` CLI. `package.json` was set to 0.7.1 by hand, so this minor changeset makes the first public version 0.8.0; the versions before it were never published, and the history in `CHANGELOG.md` rebuilds them from the git history.
  
  Compared with the unpublished 0.7.1: the vault directory is a setting (`loadConfig(path, { vault })`, the CLI's `--vault`, the file's `vault:`, else `<astroRoot>/vault`), and no environment variable or shared vault config file is read; `zod` is now a peer dependency (`^4`, as Astro 7 uses) and the package uses zod 4 inside, so `wikilinkRef` returns a zod 4 schema; `engines.node` is `>=22`; the package ships a built `dist/`. `RunOptions`, `RewriteOptions`, `FileRewriteResult` and `Direction` are exported. `remarkWikilinksFromConfig(configPath, { vault })` takes a `vault` option like `loadConfig`. `./remark` no longer re-exports `WIKILINK_RE`, `FIELD_MAX` and `MAX_SCAN_LENGTH` from `@osdlc/markdown-render`. `rewriteFile`, `buildRefIndex`, `resolveRef`, `pathKey` and `exportVault` are marked experimental.
  
  `markdown-vault-astro check` exits 1 and names the missing assets. A frontmatter block scalar (`|`, `>-`) is no longer rewritten as an asset reference. A dangling wikilink-ref error names the note it came from.
  
  `export-vault --clean` (and `transform --clean`) refuses a destination that is or contains the vault, the Astro project, an asset directory, the working directory, the home directory or a git root, so a collection with `vaultDir: .` cannot delete the vault. Frontmatter values that are not plain or quoted scalars (flow collections, anchors, aliases, tags, block-scalar headers with either) are left untouched. An embed alias ending in `\` exports as a valid image. The image scan on export is linear. `.md` is matched case-insensitively, so `Note.MD` is a note. The asset manifest is stat-ed at most every 250 ms and re-read when its size or inode changes, not only its mtime.

### Patch Changes

- Updated dependencies [258384e]
  - @osdlc/markdown-render@0.8.0

## History before the first public release

These versions were never published. They are rebuilt from the git history.

### [0.7.1] - 2026-10-31 (unpublished)

#### Added

- `include(collection, rel, text)` option on `transform` and `exportVault`.

### [0.7.0] - 2026-10-31 (unpublished)

#### Changed

- Breaking: Obsidian is removed from library and API names; the CLI, config file and embed node
  type use `markdown-astro` and `wikiEmbed`.

### [0.6.2] - 2026-10-31 (unpublished)

#### Added

- The CLI prints its version with `--version`.

### [0.6.1] - 2026-10-30 (unpublished)

#### Fixed

- A child directory whose name starts with `..` is no longer treated as nested.

### [0.6.0] - 2026-10-30 (unpublished)

#### Changed

- Breaking: `loadConfig` rejects collections whose directories are equal or nested.

### [0.5.2] - 2026-10-30 (unpublished)

#### Fixed

- `--clean` keeps a destination whose source is missing or has no notes.

### [0.5.1] - 2026-10-30 (unpublished)

#### Fixed

- A frontmatter value keeps its trailing comment when rewritten.

### [0.5.0] - 2026-10-30 (unpublished)

#### Changed

- Breaking: wikilink and asset resolution match between vault and Astro; a link that only matched
  through the old ASCII slug no longer resolves.

### [0.4.2] - 2026-10-29 (unpublished)

#### Fixed

- Slug, asset URL, frontmatter and export round-trip defects.

### [0.4.1] - 2026-10-27 (unpublished)

#### Added

- The CLI main returns its exit code, and runs from a development checkout.

### [0.4.0] - 2026-10-19 (unpublished)

#### Changed

- Breaking: the remaining Obsidian names are renamed.

### [0.3.0] - 2026-10-19 (unpublished)

#### Changed

- Breaking: the package and its CLI are renamed to `markdown-astro`.

### [0.2.0] - 2026-10-18 (unpublished)

#### Added

- Build-time rendering of embeds by kind: image, video, audio, PDF, note, heading and block.

#### Changed

- Breaking: non-image embeds and sized images stay `![[...]]` in the transform output.

### [0.1.5] - 2026-10-17 (unpublished)

#### Fixed

- Frontmatter handling moved to the lossless frontmatter library.

### [0.1.4] - 2026-10-12 (unpublished)

#### Fixed

- Wikilink scanning reads the alias from the source.

### [0.1.3] - 2026-10-11 (unpublished)

#### Changed

- Link scanning moved to the shared link-parsing library.

### [0.1.2] - 2026-08-14 (unpublished)

#### Changed

- Wikilink tokenization is delegated to the shared markdown renderer.

### [0.1.1] - 2026-08-07 (unpublished)

#### Fixed

- Wikilink and embed patterns are bounded against pathological input.

### [0.1.0] - 2026-07-12 (unpublished)

#### Added

- Initial version: rewrites embedded assets and frontmatter asset references to published paths,
  leaves relational wikilinks as written, and ships a remark plugin that resolves wikilinks at
  build time, plus a CLI.
