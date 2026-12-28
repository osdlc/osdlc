---
"@osdlc/trust-repo": patch
---

Fixed: `list` and `listGrants` leave out a grant an older release made for a repository key or a scope that is now refused, such as one with a control character from U+0080 to U+009F. It has not counted since 0.6.3, and `untrust` refused the key that `list` gave.
