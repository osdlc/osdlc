---
"@osdlc/trust-repo": patch
---

Fixed:

- `list`, `listGrants` and `untrustAll` find every grant `isTrusted` accepts. They left out a repository whose path holds a newline or ends in a carriage return.
- A marker is a grant only when it holds the root, and for a scope the scope, it is named after. `isTrusted` took any marker whose first line was not blank, so a damaged one was trusted but not listed. If a tool now asks about such a repository, run its `trust` again.
- A repository whose folder name is longer than 220 characters can be trusted. `trust` failed with `ENAMETOOLONG`, for one scope from 232 characters on. The marker's name now takes the first 220 characters of the folder's name, and the `.scopes` folder's name the first 231. Grants made before keep their place.
