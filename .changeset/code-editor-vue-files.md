---
"@osdlc/code-editor": minor
---

`.vue` files have syntax colours: the script as JavaScript or TypeScript, plain CSS in `<style>`, and the bindings in the template. `CodeLanguageId` gains `'vue'`. The grammar is `@codemirror/lang-vue`, a new dependency, and loads only when a `.vue` file is shown.
