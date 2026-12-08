---
'@osdlc/typed-gh': minor
---

`api` and `graphql` with `paginate` no longer pass `--slurp`, so they work with gh
older than 2.48, such as Debian's and Ubuntu's packages. New: `parseJsonPages`
reads what `gh api --paginate` prints. A gh that lacks a flag, command or
`--json` field now fails with a message that says it may be too old. Results are
unchanged, with one exception: under gh 2.45 and later, a paginated REST call
that fails after some pages returns `body: null` with `malformed: true`. A test
fake that printed the `--slurp` shape, one array of pages, must print the pages
one after another.
