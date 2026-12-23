---
"@osdlc/ui": minor
---

Added: `DsPathChange` and `DsPathChangeTree` (a rename, move, delete or restore drawn as before and after folder trees, with the `DsPathChangeNode` type, `computePathChange` and `describeOperation`), `DsAttachmentView` (one image, PDF, video or audio attachment drawn from a URL you give it), `DsFileSaveBanners` (save error, changed on disk and lost compare-and-swap) and `DsDisclosure` (a collapsed section with a label and a first-line summary around your own content). Fixed: `scripts/migrate-ds.mjs`, which the README tells you to run, was missing from the published package, so `files` now lists it.
