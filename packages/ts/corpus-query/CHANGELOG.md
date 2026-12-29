# @osdlc/corpus-query

## [Unreleased]

## [0.1.18] - 2026-12-29

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.29.0

## [0.1.17] - 2026-12-28

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.28.0
  - @osdlc/corpus-schema@0.11.0

## [0.1.16] - 2026-12-25

### Changed

- Updated dependencies:
  - @osdlc/cli-tool@0.27.0
  - @osdlc/corpus-schema@0.10.0

## [0.1.15] - 2026-12-23

### Fixed

- 711f25c: `serveRest` and `corpus-query serve` refuse a request whose `Host` header names another host on every loopback address they bind, such as `127.0.0.2` or `127.1`, not only on `127.0.0.1`, `localhost` and `::1`.

## [0.1.14] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/corpus-schema@0.9.1

### Fixed

- 1e9bd8f: bugs in queries, limits and the servers, and places where the README, guide and TSDoc did not match the code.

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

## 0.1.13

### Patch Changes

- Updated dependencies [04325d0]
  - @osdlc/cli-tool@0.26.0

## 0.1.12

### Patch Changes

- Updated dependencies [323f422]
  - @osdlc/cli-tool@0.25.0

## 0.1.11

### Patch Changes

- Updated dependencies [ea5311a]
  - @osdlc/corpus-schema@0.9.0

## 0.1.10

### Patch Changes

- Updated dependencies [2e6ae37]
  - @osdlc/corpus-schema@0.8.0

## 0.1.9

### Patch Changes

- Updated dependencies [258b109]
  - @osdlc/cli-tool@0.24.0

## 0.1.8

### Patch Changes

- Updated dependencies [0a7762c]
  - @osdlc/corpus-schema@0.7.0

## 0.1.7

### Patch Changes

- Updated dependencies [f65f8b3]
  - @osdlc/cli-tool@0.23.0

## 0.1.6

### Patch Changes

- Updated dependencies [0b3fbfa]
  - @osdlc/cli-tool@0.22.0

## 0.1.5

### Patch Changes

- Updated dependencies [fb0034a]
- Updated dependencies [3e9f995]
- Updated dependencies [f9fc6f0]
  - @osdlc/corpus-schema@0.6.0

## 0.1.4

### Patch Changes

- c6b292d: The `watch` option says that a change made just after the server starts can go unseen: `fs.watch` has no ready signal.

## 0.1.3

### Patch Changes

- Updated dependencies [976bbee]
- Updated dependencies [976bbee]
  - @osdlc/cli-tool@0.21.0

## 0.1.2

### Patch Changes

- Updated dependencies [acf57e6]
  - @osdlc/cli-tool@0.20.0

## 0.1.1

### Patch Changes

- Updated dependencies [55b4303]
  - @osdlc/cli-tool@0.19.0

## 0.1.0

### Minor Changes

- 94d8b23: First release. Query one corpus-schema corpus through four surfaces that share one core: a TypeScript API (`findRecords`, `countFacets`, `readRecord`, `getReferences`, `getBacklinks`, `traverse`, `describeCorpus`, `listTypes`, `describeType`, and `corpusQuery` to bind them to a corpus), the `corpus-query` command, a read-only REST server (`serveRest`, and `createRestHandler` as a fetch-style handler) and an MCP server (`createMcpServer`, `serveMcpStdio`, `createMcpHandler`). A query is plain JSON: type, corpus, filters, full-text search, sort, limit, offset and field projection. Filters also have a short string form, such as `status=done kind~claim confidence>=0.7`. Queries span referenced corpora, and an unknown type or field is an error that lists what exists. The core reads the data `loadCorpus` of `@osdlc/corpus-schema` returns and loads no `node:` module. Every export is experimental.
