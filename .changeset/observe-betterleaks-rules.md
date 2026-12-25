---
"@osdlc/observe": minor
---

**Breaking:** the redactor finds secrets with [betterleaks](https://github.com/betterleaks/betterleaks)' rules (MIT, `v2.0.3`) in place of secretlint's preset, so the rule ids in `[REDACTED:<rule>]` and in the counts change. It now knows the keys of some 200 providers rather than 27, and everything the preset found is still found. The two secretlint packages are no longer dependencies, and an ordinary line takes about a third of the time to redact. A large text takes longer than before: about 50 ms rather than 7 ms for 100 KiB of markdown.

What to change where you match on a marker or a count:

| Before                                               | Now                                                                                                                              |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `github`                                             | `github-pat`, `github-oauth`, `github-app-token`, `github-refresh-token`, `github-fine-grained-pat` or `github-token`            |
| `database-connection-string`, `basicauth`            | `generic-credential-uri`, `mongodb-connection-string` or `connection-password`; only the password is replaced, not the whole URL |
| `aws`                                                | `aws-access-token`, `aws-secret-access-key`                                                                                      |
| `auth-scheme` on a `curl` command                    | `curl-auth-header`                                                                                                               |
| `provider-key` on an AWS key id                      | `aws-access-token`                                                                                                               |
| `privatekey`                                         | `private-key`                                                                                                                    |
| another provider's name, such as `slack` or `stripe` | that provider's ids in `src/secret-rules.json`, such as `slack-bot-token` or `stripe-access-token`                               |
