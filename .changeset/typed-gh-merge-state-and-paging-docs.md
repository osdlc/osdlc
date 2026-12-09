---
'@osdlc/typed-gh': patch
---

Documentation only. `graphql` with `paginate`: select the paged connection's
`pageInfo { hasNextPage endCursor }` before its `nodes` and before any other
connection's `pageInfo`, because gh pages by the first `pageInfo` in each
answer. With another one first, gh can follow its cursor and the pages come
back wrong with no error. The library does not check the order. `api` with
`paginate` reads 100 rows a page: gh asks for that when the endpoint names no
`per_page`. The README shows `prView` reading only the merge state (`mergeable`,
`mergeStateStatus`, `reviewDecision`, `mergedAt`), which it reads through
`gh api graphql` on every gh release from 2.4.0.
