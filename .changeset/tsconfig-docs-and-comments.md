---
'@osdlc/tsconfig': patch
---

Fixed: the README and the comments in the presets; no option changes. The README now says that `node-lib` needs `@types/node` and `bun-lib` needs `@types/node` and `@types/bun`, that `source-shipped` is for source that imports `./x.ts` whether you ship it or build it, that tsc accepts an import with no extension that Node.js then rejects, and to set `rootDir` with `build`. It no longer says that the presets overwrite a framework config's `paths`; they do not.
