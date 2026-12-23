---
"@osdlc/system-model-views-vue": patch
---

`ModelGraph`, `<system-model-graph>`, `EntityDetails` and `EntityOverview` follow a link from `links` or `hrefOf` only when it is relative or uses `http` or `https`, as `treemapSvg` does.
