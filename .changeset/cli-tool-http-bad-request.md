---
"@osdlc/cli-tool": patch
---

`serveHttp` answers 400 to a request target that is not a valid URL, such as `GET http://[bad`, and 405 with an `Allow` header to a `TRACE` request. Before, both answered 500, as if the handler had failed. The handler does not run for either.
