---
"@osdlc/typed-gh": patch
---

"API rate limit already exceeded", GitHub's words once the limit is spent, is a `rate-limited` failure. Over GraphQL it was `exit`, and with a 403 `not-authenticated`, whose hint is to sign in.
