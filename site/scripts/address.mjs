// The one place that reads where the site is served: the custom domain in
// wrangler.json's `routes`, which Cloudflare serves it from too. Until a domain
// is set the site is at the Worker's workers.dev address, and `origin` is
// undefined: a temporary address belongs in no canonical link, sitemap or
// redirect. Keep wrangler.json strict JSON, with no comments.
//
// The site is always at the root of its domain, so links are written `/libraries/`.
import { readFileSync } from 'node:fs'

const config = JSON.parse(readFileSync(new URL('../wrangler.json', import.meta.url), 'utf8'))

export const domain = config.routes?.find((route) => route.custom_domain)?.pattern
export const origin = domain && `https://${domain}`
