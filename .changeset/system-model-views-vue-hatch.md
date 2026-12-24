---
"@osdlc/system-model-views-vue": patch
---

Fixed: `ModuleTreemap` and `treemapSvg` hatch a nested package or repo in the treemap's own colour when a page holds several treemaps. Every SVG defined its hatch pattern under one id, so a dark treemap after a light one got the light hatch. The SVG now draws the hatch lines and has no element ids.
