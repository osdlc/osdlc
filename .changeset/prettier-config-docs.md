---
'@osdlc/prettier-config': patch
---

Fixed: the README and the package description. The README now says that the config sets `htmlWhitespaceSensitivity: "ignore"`, which can change the spaces a browser shows around inline elements, and how to set it back. It also says that an `.editorconfig` can still switch to tabs, and that only `.md` files are left alone: `.markdown` files are formatted, as `.mdx` files are. It no longer says that Prettier parses the `.md` files it skips. The config itself does not change.
