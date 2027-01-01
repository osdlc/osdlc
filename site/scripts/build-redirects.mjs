// Writes redirects/, the pages GitHub Pages serves at the site's old address,
// https://osdlc.github.io/osdlc/. Each sends its reader to the same path at the
// new one. Run it after `build`: it makes one page for each page in dist/.
//
// The API reference gets none of its own, since it has thousands of files. A
// path with no page gets 404.html, which redirects with JavaScript. Feed readers
// run none, so the blog's feeds are copied; their links are to the new address.
import { cp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { origin } from './address.mjs'

if (!origin) throw new Error('wrangler.json has no custom domain yet, so there is nowhere to redirect to')

const siteRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(siteRoot, 'dist')
const out = join(siteRoot, 'redirects')

const files = (await readdir(dist, { recursive: true })).map((file) => file.replaceAll('\\', '/'))
const feeds = files.filter((file) => /^blog\/.*rss.*\.xml$/.test(file))
const pages = files.filter(
  (file) => /(^|\/)index\.html$/.test(file) && !file.startsWith('api/'),
)

if (feeds.length === 0) throw new Error('dist/ has no blog feed to copy to the old address')

await rm(out, { recursive: true, force: true })
await mkdir(out, { recursive: true })
for (const page of pages) {
  await mkdir(dirname(join(out, page)), { recursive: true })
  await writeFile(join(out, page), stub(`${origin}/${page.replace(/index\.html$/, '')}`))
}
for (const feed of feeds) await cp(join(dist, feed), join(out, feed))
await writeFile(join(out, '404.html'), stub(`${origin}/`, { refresh: false }))

console.log(`wrote ${pages.length} redirects and ${feeds.length} feeds to ${origin} into ${out}`)

// The script keeps the query and the #heading, which a meta refresh drops. The
// refresh is for a reader without JavaScript. The 404 page has none: it cannot
// know the path without JavaScript, and would send every reader to the home page.
function stub(url, { refresh = true } = {}) {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Moved to ${url}</title>
<script>location.replace(${JSON.stringify(origin)} + location.pathname.replace(/^\\/osdlc(?=\\/|$)/, '') + location.search + location.hash)</script>
${refresh ? `<link rel="canonical" href="${url}">\n<noscript><meta http-equiv="refresh" content="0; url=${url}"></noscript>\n` : ''}<p>This page moved to <a href="${url}">${url}</a>.</p>
</html>
`
}
