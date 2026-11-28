---
"@osdlc/workstation-cleaner": patch
---

A descriptor command argument whose option value after `=` is an absolute path not built from `{path}`, such as `--cache-dir=/`, is refused, as `--cache-dir /` already was.
