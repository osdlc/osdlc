---
'@osdlc/corpus-query': patch
---

Fixed: `serveRest` and `corpus-query serve` refuse a request whose `Host` header names another host on every loopback address they bind, such as `127.0.0.2` or `127.1`, not only on `127.0.0.1`, `localhost` and `::1`.
