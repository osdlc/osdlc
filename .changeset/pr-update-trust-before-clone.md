---
"@osdlc/pr-update": minor
---

`update` now checks a `--repo` target's trust before it clones or fetches the target, not after. An untrusted target is no longer downloaded only to be skipped: its PRs are skipped `untrusted:` and nothing is cloned or fetched. `update --apply` in a terminal asks about an untrusted target first, before the question about cloning; a yes records the grant, as `pr-update trust` does. Without a terminal, or in a rehearsal, the target is skipped without asking. Under `checkout: local` a target with no checkout is not asked about, since it is never cloned. `--trust` answers yes for one run and saves nothing; the new `--no-trust` answers no and asks nothing. Since the check runs before PRs are selected, you may be asked about a repository that turns out to have no PR to update, and an untrusted target's kept worktrees are left alone even under `--discard-kept`.

**Breaking for a library host that supplies its own `UpdateEnv.targetTrust`:** the gate now receives a `TrustTarget` (exported) instead of a `TargetCheckout`, and must handle a null `path` and `source`: that is a target not cloned yet, trusted by `host/owner/name`. A gate typed `(target: TargetCheckout) => …` no longer compiles. `targetTrustGate` takes a `TrustTarget` too. `TargetCheckout` now extends `TrustTarget`. `ManagedClones.provide` leaves a target that is already `unserved` as it is.
