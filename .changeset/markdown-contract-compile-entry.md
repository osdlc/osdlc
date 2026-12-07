---
'@osdlc/markdown-contract': minor
---

A new entry, `@osdlc/markdown-contract/declarative/compile`, compiles a YAML contract without reading files ([#1223](https://github.com/osdlc/osdlc/issues/1223)). It exports `loadContract` (from YAML text), `compileContractObject` (from an object already parsed) and `DeclarativeError`, and imports no Node module, so a browser bundle can compile a contract it holds as data. `./declarative` still exports the same functions.
