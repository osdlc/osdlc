---
id: D-09
type: decision
state: accepted
created: 2026-11-07
---

# D-09: The redactor lives here

## Decision

- The package ships a redactor in the `@osdlc/observe/redact` entry:
  `createRedactor`, `redactPatternProblem`, and `appendRedactedJsonl`, the
  JSONL writer with the redactor in front of it.
- It is always on. Options add rules (`envNames`, `extraPatterns`). No option
  removes one.
- It fails closed. When a pass throws, or the secret rules cannot load, the whole
  string is replaced with `[REDACTED:redactor-error]`. It never returns what it
  matched, only counts per rule.
- `appendRedactedJsonl` writes the envelope's own keys (`v`, `ts`, `kind`,
  `writer`, `source`, `session`, `run`, `subject`) when they hold a primitive,
  with a string passed through `redact`, and puts the rest of the line through
  `redactJson`.
- The secret rules are a JSON file in the package, loaded with a dynamic import
  on the first text. Importing the entry loads nothing.
- The entry is stable for 0.x.

## The rules

These came with the redactor from its first consumer, where the maintainer
ruled that redaction is aggressive and always on for content: it cannot be
disabled, only extended.

Four passes each collect ranges over the original text. Overlapping or
adjacent ranges merge, keeping the rule of the earliest start, and each is replaced
as `[REDACTED:<rule>]`.

1. **The secret rules.** betterleaks' rules (MIT), imported as data into
   `src/secret-rules.json`, which the Rust twin runs too, with our own engine:
   keyword, regex, capture group, filter. They cover provider keys and tokens,
   private keys and URL credentials. Its packaged engine is a Go library that
   runs on two platforms and reports lines, not ranges, so it is not used.
   Rules that need a path, low-confidence rules and rules that find a name are
   left out, and so are the parts of a filter that need a token vocabulary, a
   path or the text around the match: without them more is redacted, never
   less. Our own rules in `scripts/local-secret-rules.ts` find the tokens
   secretlint's preset found (the rule set until 0.6) where betterleaks' rules
   stop at a comma, a bracket or an unexpected length. Nothing in the logged
   text can switch a rule off.
2. **Built-in rules.**
   - JWTs, and provider API keys the secret rules' strict shapes miss.
   - PEM and PGP private key blocks, by a linear scan, which the secret rules miss
     on short bodies.
   - Passwords in connection strings, `Authorization` and cookie headers, and
     bearer tokens. A cookie or digest value goes on past a quoted value inside
     it (`theme="dark"; sid=...`).
   - `assigned-secret`: a key name (`password`, `passwd`, `pwd`, `secret`,
     `token`, `api_key`, `access_key`, `private_key`, `credential`, with an
     identifier tail so `DB_PASSWORD` and `client_secret_key` match; `auth`
     takes no tail, so `author` does not; `pass` and `passphrase` only as a
     whole segment, so `DB_PASS` matches and `bypass` does not) followed by
     `:` or `=` and a value. A quoted value redacts to its closing quote, or to
     the end of the line when there is none (a clipped log) and the value has 6
     characters or more. The quote may instead close a string that ends in the
     key, so a lone comma before the next quote is no value
     (`{"stdout":"Password:","exit":1}`), and neither is text with no closing
     quote of its own that starts with a space or with punctuation that follows
     a string (`log("token:", token)`). In JSON inside a
     string (`\"password\":\"...\"`) the escaped quotes count as the quotes. A
     bare value redacts from 6 characters to the next space. Under a password-like key
     in the `key: value` or `key = value` form (YAML, `.ini`, logs), an
     unquoted value runs to the end of the line, so a passphrase with spaces
     goes whole; a shell `PASSWORD=x y` assigns only `x`. Only
     the value is redacted. Token counts (`input_tokens: 12048`) and values
     that read as code (a call, a member chain off a known receiver, a type
     name, `$VAR`) are exempt, except under a password-like key, where only
     type names and variable references are: `password=correct.horse.battery`
     is redacted. An unquoted path under `PWD` or `OLDPWD`, the shell's
     directories, is exempt; one under `DB_PWD`, `db.pwd`, `?user=u&pwd=` or `Uid=sa;Pwd=` is
     not.
   - `high-entropy`: a long token of Shannon entropy 4 or more right after a
     key-like word, so git SHAs and UUIDs in prose pass.
3. **Environment values.** The exact values, 8 characters or longer, of
   environment variables whose names have a secret-like part (`KEY`, `TOKEN`,
   `SECRET`, `PASSWORD`, `PASSWD`, `PASS`, `CREDENTIAL`, `CREDENTIALS`,
   `AUTH`, `PRIVATE`, or `APIKEY` anywhere in the name), except paths and
   sockets (`SSH_AUTH_SOCK`, `GPG_AGENT_INFO`, and names ending `_PATH`,
   `_FILE`, `_SOCK` or `_DIR`), plus the names in `envNames`.
4. **Extra patterns** from `extraPatterns`, reported as `custom:<id>`.
   `redactPatternProblem` refuses the common catastrophic shapes when the
   redactor is built.

`redactJson` also blanks the whole value of a secret-named key, since a
per-string pass cannot see that `{ "password": "hunter22" }` is a secret. A
number there is kept when a whole word of the key says it is a count or a limit
(`token_count`, `tokenLimit`, but not `adminPassword`), and `token` in a plural
(`input_tokens`, but not `tokenString`) is a count.

Every built-in pass has a 100 KiB adversarial-input timing test. Accepted
limits: a bare 40-character AWS secret key with no key name or access key id
nearby looks like any other base64 and survives; a secret split across a line
wrap is not matched; an extra pattern runs unbounded.

## Why

- Logs of agent work hold prompts, tool output and error messages, and those
  hold tokens. A logging library with no redactor leaves every caller to write
  one, and a caller who forgets writes secrets to disk.
- `appendJsonl` stays synchronous and takes any value. Loading the
  secret rules is asynchronous, so redaction is a second writer, not an option
  on the first.
- The envelope's keys are ids and structure. `redactJson` blanks a string under
  `session`, which in a free-form value is often a cookie or token, so the
  writer must keep the envelope's `session` id out of that pass.
- betterleaks is a maintained catalogue of secret shapes, under MIT. The
  built-in rules cover what logs hold that files seldom do: headers,
  assignments, secret-named JSON keys and secret-named environment values.
- A dynamic import keeps the entry cheap for a config loader that only calls
  `redactPatternProblem`, and keeps the rules off the path of a caller that
  never redacts.

## Consequences

- The package carries half a megabyte of rules, even for a caller that never
  imports the redact entry, and one dependency tree fewer.
- betterleaks' rules reach the package only when someone imports a newer tag.
- A new built-in rule is a feature (a patch while 0.x): it can only redact more.
  Renaming a rule id changes the `[REDACTED:<rule>]` markers and the counts, so
  it is a breaking change.
- `Redacted` is a branded string. A field typed `Redacted` refuses a plain
  string at compile time, but a cast still gets past it.
