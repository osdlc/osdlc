---
"@osdlc/package-checks": minor
---

Add the Nuxt layer shape. A package named in the new `nuxtLayers` setting is
checked as a layer that ships source, with `nuxt`, `vue` and `@nuxt/ui` as
peers, a `files` allow-list and `nuxt.config.ts` as `main`. The new
`package-checks layer-smoke` command packs a layer and builds it in a scratch
Nuxt app. Packages not in `nuxtLayers` are checked as before.
