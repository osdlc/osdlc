---
'@osdlc/agent-call': minor
---

Several API keys for one agent, tried in order. `parseKeyList(value)` splits a
value such as a CI secret set to `work-key,personal-key` on commas and ASCII
whitespace. A `KeyRing` holds the keys for one environment variable, and
`callWithKeys(ring, spec, call)` runs `call` with the first key that still works
set in `spec.env`. A run that fails with `error.cause` `auth` or `quota` retires
its key for the ring's life and runs again with the next; any other result, a
rate limit included, is returned as it is. `KeyedCall` says which key ran, which
keys the call passed over (by position, never the key) and whether every key is
retired. Experimental. The Rust twin `osdlc-agent-call` gains the same as
`parse_key_list`, `KeyRing` and `call_with_keys`, and the conformance suite gains
the `parse_key_list` and `key_ring` sections.
