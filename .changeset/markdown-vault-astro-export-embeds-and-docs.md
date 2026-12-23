---
"@osdlc/markdown-vault-astro": patch
---

Fixed: `export-vault` no longer puts one asset over another of the same name. With an `x.png` at the vault root and another in `_attachments/`, an export into that vault put the first over the second. An asset still where it was published from outside `_attachments/`, with the same bytes, is no longer copied there a second time. If the vault's file differs from the published one, it is kept and a warning names both. An image URL that names a folder is reported as missing and no longer stops the export.

Fixed: `export-vault` reads images with a `'title'` or `(title)`, a `<src>` or a src with balanced parentheses, which it left as they were without copying their files. It undoes a backslash escape in the src, and in the alt text. In a table cell it writes the alias as `\|alias`. An image whose alt text holds a bracket stays an image, since no embed can hold it.

Fixed: links and embeds in an embedded note resolve as they do on the note's own page. A link with markup in its alias stayed as text, and a `[[Note]]` in a note that also defines `[Note]: url` failed the build. `![[Note]]` on a page that defines `[Note]: url` renders too. The message for a dangling link names the embedded note it is in.

Fixed: an embedded note whose file ends in `.MD` is found.

Fixed: asset lookup resolves `./`, `../` and a leading `/`, where it could pick another file of the same name. It finds a file whose name is stored in decomposed Unicode, or has a `#` in it. It reads an asset folder written as `./_attachments` like `_attachments`.

Fixed: a media file with `--` or `...` in its name is found when Astro's smartypants has changed them.

Fixed: `slugify` returns composed letters for Hangul and kana, and lowers the letters `™` and the like expand to.

Fixed: `--clean` on a destination that is a symlink replaces the folder it names and keeps the link. It refuses when links make a destination the same as, or nested in, another collection's folder. An empty `--vault` or `--config` value is refused.

Docs corrected: Astro 7 needs `@astrojs/markdown-remark` for remark plugins; a link to no note fails the build unless `danglingRefPolicy` is `warn`; `zod` is always loaded; `:slug` is the file's path as named, not Astro's slugged id. The README now covers `danglingRefPolicy`, a collection's `type`, the config defaults and what an export does.
