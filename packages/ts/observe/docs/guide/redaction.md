---
title: Keeping secrets out of logs
sidebar:
  order: 1
description: What the redactor does to a log line, what it catches and misses, and how to wire it into a writer.
---

Logs of agent work are full of text you did not write: the prompt a person
typed, the output of every shell command an agent ran, error messages, HTTP
headers. That text carries secrets. An agent runs `env`, a test prints a
connection string, a failed `git push` echoes a token in its URL. If a log
writer puts that text on disk as it is, the log becomes a copy of every secret
the agent saw.

`@osdlc/observe/redact` is the filter that runs before the write. It replaces
each secret it finds with a marker that names the rule that found it, and it
tells you how many it replaced. It never gives the secret back.

## What happens to a line

```ts
import { createRedactor } from '@osdlc/observe/redact'

const redactor = createRedactor()
const { text, redactions } = await redactor.redact(
  'curl -H "Authorization: Bearer dk-7f3a9c2e11b4" https://api.example.com',
)
```

| | |
|---|---|
| `text` | `curl -H "Authorization: Bearer [REDACTED:curl-auth-header]" https://api.example.com` |
| `redactions` | `{ "curl-auth-header": 1 }` |

The rest of the line is untouched, so the log still says what happened. Only
the secret is gone, and `curl-auth-header` says why it was taken.

More examples, each run through the same redactor:

| Logged text | Becomes |
|---|---|
| `DB_PASSWORD=correct-horse-battery-staple npm run migrate` | `DB_PASSWORD=[REDACTED:assigned-secret] npm run migrate` |
| `connecting to postgres://app:s3cr3t-pa55@db.internal/prod` | `connecting to postgres://app:[REDACTED:generic-credential-uri]@db.internal/prod` |
| `git push https://x-access-token:ghp_…@github.com/acme/app.git` | `git push https://x-access-token:[REDACTED:generic-credential-uri]@github.com/acme/app.git` |
| `commit 4f3a9c2e11b4d8e7…, usage {"input_tokens": 12048}` | unchanged: a git SHA and a token count are not secrets |
| `const token = session.id` | unchanged: the value is code, not a secret |

## Logging a whole event

Most logs are JSON lines, not strings. `appendRedactedJsonl` takes the line you
would have given `appendJsonl`, redacts it, and appends it:

```ts
import { appendRedactedJsonl, createRedactor } from '@osdlc/observe/redact'

const redactor = createRedactor()

await appendRedactedJsonl(
  'logs/tools.jsonl',
  {
    v: 1,
    ts: '2026-11-07T10:00:00.000Z',
    kind: 'tool.output',
    source: 'hook',
    session: 's-01JABCDEFGHJKMNPQRSTVWXYZ0',
    tool: 'Bash',
    output: 'pushed with ghp_…', // a GitHub token in the command's output
  },
  redactor,
)
```

The file gets:

```json
{"v":1,"ts":"2026-11-07T10:00:00.000Z","kind":"tool.output","source":"hook","session":"s-01JABCDEFGHJKMNPQRSTVWXYZ0","tool":"Bash","output":"pushed with [REDACTED:github-pat]"}
```

The envelope's own fields (`v`, `ts`, `kind`, `writer`, `source`, `session`,
`run`, `subject`) keep their keys and values. They are ids and structure, and a
reader needs them to join one log to another. A string in one still goes through
`redact`, which leaves an id as it is and takes a secret out of free text in
`subject`. Every other field goes through `redactJson`.

That split matters for one key in particular. Inside free-form data,
`redactJson` treats a string under `session` as a secret, because there it is
usually a cookie or a session token:

```ts
await redactor.redactJson({
  prompt: 'deploy it',
  headers: { authorization: 'Basic YWRhOmh1bnRlcjI=' },
  password: 'hunter2',
  max_tokens: 100,
  session: 'abc',
})
// {
//   prompt: 'deploy it',
//   headers: { authorization: '[REDACTED:assigned-secret]' },
//   password: '[REDACTED:assigned-secret]',
//   max_tokens: 100,
//   session: '[REDACTED:assigned-secret]',
// }
```

Calling `redactJson` on a whole envelope would blank its `session` id.
`appendRedactedJsonl` keeps the envelope out of that pass, which is why it is the
writer to use.

## What it looks for

Four passes run over the original text, and every range any of them finds is
replaced:

1. **The secret rules.** The keys and tokens of some 200 cloud, chat,
   package-registry, payment and AI providers (AWS, GCP, GitHub, Slack, npm,
   OpenAI, Anthropic, Stripe, SendGrid...), private keys, and passwords in URLs.
   Most are the rules of
   [betterleaks](https://github.com/betterleaks/betterleaks). The rest are ours,
   for tokens that stand where a log puts them, such as before a comma. A match
   that looks like a placeholder (`$TOKEN`, `****`) or is not random enough to be
   a key is left alone.
2. **Rules for what logs hold that files seldom do.**
   - `Authorization` and `Cookie` headers, and `Bearer ...` tokens.
   - A value assigned to a secret-sounding name: `DB_PASSWORD=...`,
     `DB_PASS=...`, `"api_key": "..."`, `client_secret: ...`, also when the
     JSON is itself inside a string (`\"api_key\":\"...\"`). Under a
     password-like name, `password: correct horse battery staple` is redacted
     to the end of the line, spaces and all.
   - JWTs, provider API keys, PEM and PGP private key blocks, passwords inside
     URLs.
   - A long, random-looking token right after a word like `key` or `token`.
3. **Your environment.** The value of every environment variable whose name
   contains a part such as `KEY`, `TOKEN`, `SECRET`, `PASSWORD` or `AUTH`, and is
   8 characters or longer. If `DEPLOY_TOKEN=dk-7f3a9c2e11b4` is set, that exact
   string is redacted wherever it appears, whatever surrounds it.
4. **Your patterns**, if you add any (below).

## What it does not catch

Redaction lowers the chance that a secret reaches a log. It is not a guarantee.

- **A secret with no shape and no context.** A bare 40-character AWS secret key
  with no key name or access key id nearby looks like any other base64 string.
- **A secret split across a line wrap.**
- **A secret far from the words that give it away.** Where a rule needs text around
  the secret, such as the provider's name, it reads at most 500 characters of it.
  The Rust twin has no such limit, so it can find one this misses.
- **Your own secret formats**, until you add them.

Keep logs as private as the things they record.

## Adding your own rules

You can add rules. You cannot turn one off.

```ts
const redactor = createRedactor({
  // A secret whose variable name does not say so.
  envNames: ['BUILD_SIGNER'],
  // An in-house key format. Reported as `custom:ticket-key`.
  extraPatterns: [{ id: 'ticket-key', regex: 'TK-[A-Z0-9]{12}' }],
})
```

A pattern runs on every line you log, so a slow one slows every write.
`createRedactor` refuses the patterns known to be catastrophically slow, such
as `(a+)+$`, and throws. To report a bad pattern earlier, for example while
loading a config file, call `redactPatternProblem`. It loads nothing:

```ts
import { redactPatternProblem } from '@osdlc/observe/redact'

redactPatternProblem('TK-[A-Z0-9]{12}') // null: fine
redactPatternProblem('(a+)+$') // '... risks catastrophic backtracking'
redactPatternProblem('(') // 'Invalid regular expression: /(/g: Unterminated group'
```

The check is a heuristic. Keep your patterns simple and bounded.

## Where the secret rules come from

`src/secret-rules.json` is generated. To take a newer betterleaks, clone the
tag you want and run

```sh
pnpm --filter @osdlc/observe rules:import <checkout>
pnpm --filter @osdlc/observe conformance:write
```

The first writes the rules, the Rust crate's copy of them, and a made-up sample
for each rule in the conformance suite. It stops at a pattern or a filter it
does not know. Read the diff, then run the tests of both packages. Our own rules
are in `scripts/local-secret-rules.ts`.

Not every rule is taken: one that needs a file's path, one betterleaks itself
holds in low confidence, and one that finds a client id or a host name, which is
no secret, are left out. The import lists them. No rule ever calls a provider to
try a key.

## When something goes wrong

The redactor fails closed. If a pass throws, or the secret rules cannot be loaded,
the whole string is replaced:

```ts
{ text: '[REDACTED:redactor-error]', redactions: { 'redactor-error': 1 } }
```

You lose that string, not your secrets. In a line written by
`appendRedactedJsonl` that can include the envelope's own strings, such as `ts`.
If a `toJSON` or a getter in the value throws, `redactJson` replaces the whole
value. When that happens in one of a line's fields, `appendRedactedJsonl` writes
the envelope's fields alone. Count `redactor-error` if you
want to know it happened. If the secret rules failed to load, the next call tries
again.

The text being logged cannot switch the redactor off either. A file an agent
printed may contain a `// gitleaks:allow` comment. The redactor ignores it.

## Making the type system help

`redact` returns `Redacted`, a string type that only the redactor produces.
Declare the free-text fields of your log events with it, and the compiler
refuses a plain string:

```ts
import type { Redacted } from '@osdlc/observe/redact'

interface ToolOutputEvent {
  kind: 'tool.output'
  output: Redacted
}

const { text } = await redactor.redact(rawOutput)
const ok: ToolOutputEvent = { kind: 'tool.output', output: text }
const bad: ToolOutputEvent = { kind: 'tool.output', output: rawOutput } // type error
```

A cast (`rawOutput as Redacted`) still gets past it, so treat a cast to
`Redacted` as something a reviewer should question.

## Cost

- Importing `@osdlc/observe/redact` loads nothing heavy. The secret rules, half
  a megabyte of JSON, load with the first text.
- A secret rule runs only on a text that holds one of its keywords, and is
  compiled the first time that happens, so most lines run few of them.
- The cost grows with the keywords a text holds. An ordinary log line takes about
  50 µs, and 100 KiB of markdown about 50 ms.
- No built-in rule nests an unbounded quantifier, and a line is read a
  bounded number of times to find where its quoted values end. Each has a test that feeds
  it 100 KiB of input built to make it backtrack and requires it to finish
  quickly.

## Reference

| Export | What it is |
|---|---|
| `createRedactor(options?)` | Builds a `Redactor`. Reads the environment once, here. Throws on a bad extra pattern. |
| `Redactor.redact(text)` | Redacts a string. Returns `{ text: Redacted, redactions }`. Never throws. |
| `Redactor.redactJson(value)` | Redacts every string in a JSON-like value, keys included. Never throws. |
| `appendRedactedJsonl(path, line, redactor, options?)` | Redacts all but the envelope's fields, then appends the line. |
| `redactPatternProblem(regex)` | Why a pattern would be refused, or `null`. |
| `mergeRedactions(into, from)` | Adds one set of per-rule counts into another. |
| `RedactorOptions` | `env`, `envNames`, `extraPatterns`, and `lint`, a stand-in for the secret rules in tests. |
| `Redacted`, `Redactions`, `RedactionRange` | The branded string, the per-rule counts, and a `[start, end, rule]` range. |

Why the redactor lives in this package, and the full rule list, are in
[D-09](../planning/decisions/D-09-the-redactor-lives-here.md).
