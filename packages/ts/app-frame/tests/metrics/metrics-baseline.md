# Frame metrics baseline

Recorded before any change to the module runtime, so each later frame PR can show a before and after.

## What was measured

`registerModule` and the keydown dispatcher (`useKeybindings.ts`) as they stood before the change.
Both are timed by a vitest micro-measurement, not by booting the app, so the numbers are
deterministic in shape and cheap to rerun. They exclude Nuxt boot, webview startup, Vue rendering
and real browser event delivery.

| Measure | Definition at the baseline |
|---|---|
| Per-module register to usable | One `registerModule(manifest)` call. The registry had no `ACTIVE` state and registration was synchronous, so the module was usable when the call returned. |
| Boot | First `registerModule` call until the last of the 21 modules has returned. |
| Keydown to `command.run` | One call of the dispatcher's `keydown` listener, until the matched command's `run` has returned. |

Fixture: 21 synthetic modules (the workbench's experience count) with 6 commands each, 126 in total,
every one carrying a keybinding, half of them gated (a `context` field when this was recorded; a
`when` clause). The real app registers fewer commands and fewer keybindings (a count of
`keybinding:` declarations gives about 40), so this is the heavier case. Each module also
contributes a nav row, a settings section, an extension and a doc page. Context menus and deep links
are left out because their registries have no reset and would accumulate across repeated boots.

Dispatch cases, each 20,000 timed events after 2,000 warm-up events, with all 126 commands
registered and a keydown on a `mac` OS:

| Case | Event |
|---|---|
| `hit-first` | Chord of the first registered command. |
| `hit-last-ungated` | Chord of a late, ungated command (module 20, command 4). |
| `hit-last-gated` | Chord of the last command, which is gated and passes the gate (the active module is `synthetic-20`). |
| `miss-full-scan` | A chord nothing owns: every command is scanned and none runs. |

Boot is repeated 200 times; per-module samples are pooled (4,200 samples).

## Baseline

Times in milliseconds. Node under jsdom on the owner's Mac (Darwin 25.6), vitest 5.0.5, three
consecutive runs on a quiet machine. Percentiles are nearest-rank. Loaded-machine runs are
slower: one run at load average about 16 on 10 cores gave a boot p50 of 0.92 ms against 0.33 ms
here. Compare only against runs on a quiet machine, and record the load average with the numbers.

### Boot (21 modules, 126 commands)

| | p50 | p95 | p99 | max |
|---|---|---|---|---|
| Boot until all 21 modules are usable (200 runs) | 0.33 | 0.39 to 0.40 | 0.49 to 1.0 | 2.4 to 3.8 |
| Per module register to usable (4,200 samples) | 0.0155 | 0.019 to 0.021 | 0.027 | 2.1 to 3.5 |

The max per-module sample is an outlier (one slow call among 4,200); the harness does not record
its cause, so do not read it as steady state.

### Keydown to `command.run` (126 commands registered)

| Case | p50 | p95 | p99 |
|---|---|---|---|
| `hit-first` | 0.0005 | 0.0008 to 0.0010 | 0.0016 to 0.0018 |
| `hit-last-ungated` | 0.031 | 0.032 to 0.036 | 0.036 to 0.042 |
| `hit-last-gated` | 0.036 | 0.038 to 0.043 | 0.041 to 0.047 |
| `miss-full-scan` | 0.036 | 0.037 to 0.088 | 0.043 to 0.15 |

Dispatch cost is linear in the commands scanned before the match: about 0.28 microseconds per
command, so a full scan of 126 commands is about 35 microseconds. The provisional budget in the
decision (p95 at most 1 ms with every command registered) holds with a margin of about 11x against
the worst case (`miss-full-scan` p95 about 0.09 ms) and about 25x against the hit cases (about 0.04
ms).

### Budgets derived

The decision marks its budgets provisional until this baseline lands. From these numbers:

- Boot budget, workbench: baseline plus 10% is p50 0.36 ms and p95 0.44 ms for the registry alone.
  Sub-millisecond figures are noisy, so a later PR should compare medians over at least the same
  200 runs, and treat a regression only when p50 moves by more than 10% on a quiet machine.
- Keydown budget: keep p95 at most 1 ms with every command registered. Current worst case is
  about 0.09 ms.

Detach timing is in [Detach time](./detach-metrics.md).

## Reproduce

From `packages/ts/app-frame`:

```sh
FRAME_METRICS_OUT=/path/to/out.json npx vitest run tests/frameMetrics.test.ts
```

The JSON has `boot` (`boot` and `perModule` stats), `dispatch` (`cases`, each with `samples`,
`min`, `p50`, `p95`, `p99`, `max`, `mean`) and `unregister` (`all` and `perModule` stats).
Without `FRAME_METRICS_OUT` the suite only checks correctness (every command registered, the right
command ran) and asserts no timing thresholds, so it is safe in CI. The heavy tests carry a 120 s
timeout so they pass under load. `FRAME_METRICS_BOOT_RUNS` and `FRAME_METRICS_DISPATCH_ITERATIONS`
override the 200 boot (and unregister) runs and 20,000 dispatch iterations; keep them at the
defaults for comparable numbers. Run on a quiet machine and compare p50 first.

## Rerunning against a new runtime

The measurement code is independent of the registry runtime, not of its manifest shape:

- `tests/metrics/frameMetrics.ts` holds the fixture builder (`syntheticManifests`,
  `WORKBENCH_SHAPE`), the event builder (`eventForChord`), the percentile maths (`summarize`) and
  the measures (`measureBootRuns`, `measureDispatch`, `measureUnregisterRuns`).
- It reaches a runtime through the `FrameUnderTest` interface (`register`, `reset`, `keydown`, and
  an optional `unregister`), but the fixture builder is pinned to the `ModuleManifest` contract; a
  new manifest shape needs a fixture change, and then before and after are no longer the same
  manifests. A new runtime implements that interface (an async `register` that resolves when the
  module is `ACTIVE` is supported) and calls the same functions with the same shape, so before and
  after use identical manifests, events and iteration counts.
- `tests/frameMetrics.test.ts` is the binding: it wires `registerModule`, `unregisterModule`, the
  real `useKeybindings` listener and the real `matchChord`, stubbing only the Nuxt auto-imports the
  dispatcher reads.

## Not yet done

The task also asks for `useFrameMetrics()`, a "Frame diagnostics" settings section and workbench
and SDF in-app numbers; none is built. `window.__frameMetrics` exists only for detach samples
(`window.__frameMetrics.detach`). In-app numbers would add Nuxt boot and rendering on top of the
figures above.

## After 

The same harness (`tests/metrics`, same fixture, event mix and counts) rebound to the fiber runtime:
`register` is `registerModule` (a module with no `inject` and a synchronous `setup` is `ACTIVE` when
the call returns), `reset` is `disposeModules`, and a new `unregister` measure times
`unregisterModule`. The harness was re-run for BOTH sides back-to-back on the same machine, three
alternating runs each (before = `frame/metrics-baseline` at its review-fix commit, after = this
branch), because the machine was loaded during runs 1 and 2 and the absolute figures moved by up to
3x between runs. Run 3 was quiet on both sides and is the fair comparison; runs 1 and 2 show the
spread. Times in milliseconds, p50 unless stated, shown as run 1 / run 2 / run 3.

| Measure | Before (3 runs) | After (3 runs) | Quiet run 3, change |
|---|---|---|---|
| Boot, 21 modules, p50 | 0.932 / 0.760 / 0.353 | 0.452 / 0.970 / 0.380 | within noise (+7.6% and +28% p50 on the two runs) |
| Boot, p95 | 1.92 / 1.29 / 1.19 | 2.57 / 2.88 / 0.435 | not comparable (tail noise) |
| Per module register to usable, p50 | 0.041 / 0.028 / 0.0176 | 0.021 / 0.041 / 0.0177 | +0.6% |
| Per module, p95 | 0.058 / 0.056 / 0.051 | 0.066 / 0.065 / 0.0215 | not comparable (tail noise) |
| `hit-first` | 0.0011 / 0.0007 / 0.0006 | 0.0011 / 0.0013 / 0.0005 | -17% |
| `hit-last-ungated` | 0.075 / 0.036 / 0.031 | 0.033 / 0.074 / 0.031 | -1% |
| `hit-last-gated` | 0.086 / 0.038 / 0.036 | 0.086 / 0.086 / 0.036 | -1% |
| `miss-full-scan` | 0.076 / 0.076 / 0.032 | 0.075 / 0.074 / 0.031 | -2% |
| `miss-full-scan` p95 | 0.088 / 0.105 / 0.033 | 0.115 / 0.087 / 0.031 | -6% |
| Unregister, per module, p50 | no unregister existed | 0.365 / 0.382 / 0.228 | new |
| Unregister, all 21 modules, p50 | no unregister existed | 11.7 / 11.7 / 4.76 | new |

Reading it:

- Dispatch is unchanged, as expected: the dispatcher and the command list are the same; p95 stays
  about 0.03 to 0.13 ms, far under the 1 ms budget.
- Boot shows no detectable change: the run-to-run spread exceeds the delta (run 1 improved, run 2
  was +28% on p50, the quiet-run figure was +7.6%, about 27 microseconds over 21 modules).
  Registration now also creates an effect scope, a context and about 8 disposer closures per
  module, so a small real cost is expected but is not resolved by this machine. Per-module
  register (+0.6%) is likewise within noise.
- Unregister is new. About 0.23 ms per module on the quiet run (4.8 ms for all 21), roughly 13x the
  cost of registering one. Each removal is a linear scan of the reactive command and extension
  arrays, so teardown is O(modules x commands). Fine for runtime unload and tests; if bulk teardown
  ever matters, index contributions by owner.
- No leak: the leak test in `tests/moduleRuntime.test.ts` shows the keydown listener is removed,
  watcher callbacks stop firing after unload (the test counts callback runs, not live watchers), and
  the extension, command, settings, doc and context-menu counts return to their pre-register values.
- Not measured: tail percentiles are too noisy to call a regression either way on this machine.

## After  (context keys and `when`)

Same harness, same fixture shape, event mix and counts. Two fixture changes, both forced by the
change under test: the half-gated commands carry `when: "activeModule == '<id>'"` instead of
`context: '<id>'` (the field is gone), and the harness sets the `activeModule` context key to
`synthetic-20` where it used to stub the route. The gate is the same string comparison either side.
Before = the first commit of this branch (the previous tip), after = this branch, three runs each,
back-to-back on the same machine. Load average was 3.7 to 4.1 on 10 cores throughout (moderate,
steady; the spread between runs is small). Times in milliseconds, shown as run 1 / run 2 / run 3.

The dispatcher now scans newest first and stops at the first command whose `when` holds (an ungated
match is only a fallback), because a holding `when` beats no `when` and the later registration wins.
That reverses which end of the list is cheap, so `hit-first` and `hit-last-*` swap costs.

| Case | Before p50 | After p50 | Before p95 | After p95 |
|---|---|---|---|---|
| `hit-first` | 0.0005 / 0.0005 / 0.0005 | 0.0291 / 0.0290 / 0.0285 | 0.0007 / 0.0007 / 0.0007 | 0.0551 / 0.0542 / 0.0381 |
| `hit-last-ungated` | 0.0306 / 0.0306 / 0.0308 | 0.0292 / 0.0293 / 0.0288 | 0.0312 / 0.0314 / 0.0314 | 0.0350 / 0.0364 / 0.0363 |
| `hit-last-gated` | 0.0350 / 0.0350 / 0.0351 | 0.0007 / 0.0007 / 0.0007 | 0.0361 / 0.0360 / 0.0360 | 0.0008 / 0.0008 / 0.0017 |
| `miss-full-scan` | 0.0304 / 0.0305 / 0.0302 | 0.0290 / 0.0290 / 0.0285 | 0.0320 / 0.0317 / 0.0309 | 0.0621 / 0.0670 / 0.0309 |

Reading it:

- The worst case is a full scan of 126 commands, and it did not move: p50 about 0.029 ms before and
  after. Its p95 is noisier after (0.031 to 0.067 ms against 0.031 to 0.032), and p99 reaches about
  0.09 ms. Every case's p95 stays at or under 0.067 ms, about 15x under the 1 ms budget
 .
- `hit-first` is the one case that got slower, from 0.0005 to 0.029 ms p50. It now has to scan the
  whole list, since a later command could share the chord and win. A hit near the end of the list is
  correspondingly faster (`hit-last-gated` 0.035 to 0.0007 ms). The real app has about 40 bound
  commands, so its scan is about a third of this fixture's.
- Boot (21 modules, 200 runs) p50 0.362 / 0.360 / 0.377 before and 0.384 / 0.387 / 0.390 after,
  about +6%; per module p50 0.017 to 0.018 before and 0.0181 to 0.0185 after. Registration now
  parses each `when` clause once (cached by source) and rejects a bad one. The boot p95 is 0.42 to
  0.46 before and 0.48 to 0.75 after; run 3's tail is one noisy sample set, so read p50. The delta
  is under the 10% boot threshold set above, but not by a wide margin.
- Not measured: the cost of the `focusin` listener and the `activeModule` watcher, which run on
  focus and route changes, not on keydown.
