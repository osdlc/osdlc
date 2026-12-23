---
"@osdlc/markdown-ui": patch
---

Fixed: the live editor opens in a host's dev server. Vite pre-bundled `@osdlc/markdown-editor` with a second `@codemirror/state`, so the editor threw "Unrecognized extension value in extension set" and never mounted. The layer now excludes it from pre-bundling.
