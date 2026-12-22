---
"@osdlc/review-state": minor
---

Added: `postReview`, `checkReviewPayload`, `reply`, `comment`, `resolveThread`, `PostError`, `Posted` and `ReviewPayload` are exported, all experimental, so a caller can post without going through the command line. Fixed: `parseJsonArrays` reads the spliced pages that gh 2.45 and later print when the first page is empty, and throws on empty text, a page that is not a list (such as gh's error body for a failed read) and an item that is not an object. **Breaking:** `parseJsonArrays` now throws on empty text, a top-level value that is not a list and an item that is not an object; it used to return what it could.
