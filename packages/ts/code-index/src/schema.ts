/**
 * The tables of one code index: one repository at one revision.
 *
 * The shape follows SCIP (Document, Symbol, Occurrence), so an index can be read by
 * anything that understands SCIP's model and could be loaded into Glean later. Imports
 * and calls are kept as their own tables because they are what most questions ask and
 * are cheap to answer from a table rather than from occurrences.
 *
 * Paths are repository-relative with `/`. Lines are 1-based.
 *
 * A change to a column, its type, NOT NULL or REFERENCES, a `-- a | b` value list, or the role
 * bits in the occurrences comment changes the index format: bump `SCHEMA_VERSION`.
 *
 * @experimental
 *
 * @experimental
 */

export const SCHEMA_VERSION = 1

/** @experimental */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- One per indexed source or test file.
CREATE TABLE IF NOT EXISTS documents (
  id       INTEGER PRIMARY KEY,
  path     TEXT NOT NULL UNIQUE,
  language TEXT NOT NULL,
  role     TEXT NOT NULL,
  lines    INTEGER NOT NULL
);

-- What a module imports. \`target_path\` is set when the specifier resolved to a file in
-- this repository; \`target_package\` names the package a bare specifier points at,
-- whether or not it resolved (a workspace package resolves to a file and has both).
CREATE TABLE IF NOT EXISTS imports (
  document       INTEGER NOT NULL REFERENCES documents(id),
  specifier      TEXT NOT NULL,
  kind           TEXT NOT NULL,      -- import | export | dynamic | require | type
  line           INTEGER NOT NULL,
  resolution     TEXT NOT NULL,      -- file | package | builtin | virtual | unresolved
  target_path    TEXT,
  target_package TEXT
);
CREATE INDEX IF NOT EXISTS imports_document ON imports(document);
CREATE INDEX IF NOT EXISTS imports_target_path ON imports(target_path);
CREATE INDEX IF NOT EXISTS imports_target_package ON imports(target_package);

-- SCIP symbols: \`symbol\` is SCIP's symbol string, which names the package (manager,
-- name, version) and a descriptor path, so the same symbol has the same id in every
-- index that mentions it. \`document\` and \`line\` locate the definition when it is in
-- this repository.
CREATE TABLE IF NOT EXISTS symbols (
  id              INTEGER PRIMARY KEY,
  symbol          TEXT NOT NULL UNIQUE,
  kind            TEXT,
  display_name    TEXT NOT NULL,
  package_manager TEXT,
  package_name    TEXT,
  package_version TEXT,
  descriptor      TEXT NOT NULL,
  document        INTEGER REFERENCES documents(id),
  line            INTEGER,
  documentation   TEXT
);
CREATE INDEX IF NOT EXISTS symbols_name ON symbols(display_name);
CREATE INDEX IF NOT EXISTS symbols_package ON symbols(package_name);

-- Every place a symbol appears. \`roles\` is SCIP's bit set (1 definition, 2 import,
-- 4 write, 8 read). \`enclosing\` is the function or method whose body holds it.
CREATE TABLE IF NOT EXISTS occurrences (
  document   INTEGER NOT NULL REFERENCES documents(id),
  symbol     INTEGER NOT NULL REFERENCES symbols(id),
  line       INTEGER NOT NULL,
  col        INTEGER NOT NULL,
  end_line   INTEGER NOT NULL,
  end_col    INTEGER NOT NULL,
  roles      INTEGER NOT NULL,
  enclosing  INTEGER REFERENCES symbols(id)
);
CREATE INDEX IF NOT EXISTS occurrences_symbol ON occurrences(symbol);
CREATE INDEX IF NOT EXISTS occurrences_document ON occurrences(document);

-- A reference to a function or method from inside another one's body: the call graph.
-- Derived from occurrences when the index is written.
CREATE TABLE IF NOT EXISTS calls (
  caller   INTEGER NOT NULL REFERENCES symbols(id),
  callee   INTEGER NOT NULL REFERENCES symbols(id),
  document INTEGER NOT NULL REFERENCES documents(id),
  line     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS calls_caller ON calls(caller);
CREATE INDEX IF NOT EXISTS calls_callee ON calls(callee);

-- Full-text search over module text (contentless: snippets are read from the checkout)
-- and over symbol names.
CREATE VIRTUAL TABLE IF NOT EXISTS text_fts USING fts5(body, content='', tokenize='unicode61 tokenchars ''_$''');
CREATE VIRTUAL TABLE IF NOT EXISTS symbol_fts USING fts5(name, descriptor, tokenize='unicode61 tokenchars ''_$''');
`
