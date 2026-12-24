---
"@osdlc/yaml-splice": patch
---

Security: a document whose collections nest more than 255 levels deep, an alias's copy included, is refused as `invalid_yaml` (`MalformedYaml` for an edit), and an edit that would write one as `InvalidResult`. A short text such as `- - - …` ran out of stack, and a very long path threw a `RangeError`. The Rust crate `yaml-splice` has the same limit for documents.
