---
"@osdlc/review-state": minor
---

**Breaking:** Changed: `parseJsonArrays` now throws on empty text, a top-level value that is not a list (such as gh's error body for a failed read) and an item that is not an object; it used to return what it could. It also reads the spliced pages that gh 2.45 and later print when the first page is empty.
