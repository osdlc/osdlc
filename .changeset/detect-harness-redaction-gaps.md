---
"@osdlc/detect-harness": patch
---

Fixed: secrets in MCP URLs and arguments that the redaction rule covers, but that a report could still show in part or in full, now read `<redacted>`. This covers every URL in an argument, a user part that holds an `@`, a header value that holds a line break, and an `Authorization:` header written onto its `-H` flag, and every `KEY=value` argument whose key, the text before its first `=`, names a secret, whatever its punctuation.

Reports made by an earlier version can hold such a value. If you kept or shared one, check it, and replace any credential you find.
