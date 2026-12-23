---
"@osdlc/corpus-query": patch
---

Fixed: bugs in queries, limits and the servers, and places where the README, guide and TSDoc did not match the code.

- `traverse` with `direction: 'in'` and `via` follows a nested reference field, such as `scope.owner`, by the name `direction: 'out'` uses. A backlink's `field` and an inward edge's are that name too; they were the top-level field, `scope`, which `via` no longer matches inward.
- `serveRest` with `watch` closes its watcher when it cannot listen, so `corpus-query serve --watch` on a taken port exits 1. It printed the error and kept running.
- `maxLimit` cuts the default limit as well as a given one, over REST and MCP. A traversal is cut to 5000 when `maxLimit` is larger; it was refused.
- A query over several types no longer refuses a value that one type's schema rules out when another type holds the field without declaring it. A JSON `null` on an enum field finds the records without the field, as on a number field.
- A `sort` field that holds numbers and strings puts the numbers first. Its order could depend on the order of the records. Facet values with the same count are in order of value: 9 before 10.
- A data field named like a property of every object, such as `constructor`, is no longer read from records that lack it.
- A `corpus` that is a number, a list or an object is a `bad-query`. REST answered 500 and MCP an internal error.
- `formatFilter` quotes a value that starts with `=`, so `>` with `=5` does not read back as `>=` with `5`. It throws `bad-filter` for what no term can say: `in` and `nin` with an empty list, which it wrote as "has no value" and "has a value", and a field with an operator's character in its name.
- The OpenAPI description says that `/types`, `/references` and `/backlinks` answer a list, and that `GET /facets` needs `fields`.
- `queryFromParams` throws `bad-query` for both `q` and `where`. It dropped both, so the query had no filter.
- A filter value that is an object with a key such as `toString` is a `QueryError`. REST answered 500 and MCP an internal error. `contains` and `ncontains` refuse a list or an object as `bad-query`.
- `serveRest` answers a URL it cannot read and a `TRACE` request with a JSON error, not an empty 500, and takes a request line that holds the whole URL.
- The MCP tools' descriptions and the OpenAPI description say the limits in force.
- The MCP resource URI of a corpus whose name holds a space can be read.
