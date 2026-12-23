---
"@osdlc/code-host": patch
---

Security: this package's failures and auth checks no longer show a credential written into the `origin` URL, or a Forgejo token.

- The user name, password and query of an `origin` URL show as `***`, in the `remote` check of `githubAuthChecks` and in `bad-remote` failures.
- An `origin` URL with an `@` outside its user part, with a query, or with `user:password@` and no scheme is a `bad-remote` failure. So is the short form `git@host:owner/repo` with a second `@` or a query. GitHub and Forgejo repositories have none of these in their names.
- `forgejoAuthChecks` drops line breaks from the token, as the adapter does, and leaves the token out of its `detail`.

If you keep a token in a remote's URL and have shared the output of a tool that prints these checks, replace that token.
