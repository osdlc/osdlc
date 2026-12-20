---
"@osdlc/typed-gh": minor
---

**Breaking:** On a client that names a repo, `api` throws `RangeError` for an endpoint that holds a placeholder gh would fill from the clone: `{branch}`, or gh's older `:owner`, `:repo` and `:branch`. gh filled them from the working directory's checkout, which can be another repository than the one the client names. Write the branch into the endpoint. A client without a repo is unchanged: gh still fills every placeholder from the clone.
