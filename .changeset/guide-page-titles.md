---
'@osdlc/package-checks': minor
---

Added: `package-checks ts` fails a package with a page in `docs/guide/` that has no `title` in its frontmatter, since the site that publishes the page needs one. From code: `shapeTs.guidePages` and `shapeTs.guideProblems`, and `shapeTs.conventionProblems` takes the pages as `guide`.
