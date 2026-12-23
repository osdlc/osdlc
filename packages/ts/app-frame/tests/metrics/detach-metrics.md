# Detach time

What `view.detach` costs, measured for
the task against the budget in
the task: at most 500 ms on
desktop, including webview boot.

## Definition

`ms = firstPaintAt - t0`, both read from `Date.now()` (same clock for every window of one machine).

- `t0`: the moment `view.detach` runs in the source window, before `serialize`. It travels in the
  new window's boot URL (`view.t0`).
- `firstPaintAt`: in the new window, the second `requestAnimationFrame` callback after the view
  mounted (the first moment it has been presented), reported in the `detached` message. On the
  `/view/[contribution]` route a panel's `ready` delays the report, by 3 s at most; the story used
  below has no `ready`.

So the number includes serialize, opening the window, booting the bundle, restore, mount and the
first paint. It excludes the main window dropping the tab, which happens after the ack. The main
window records each sample in `window.__frameMetrics.detach` (and `useViewHost().measurements`).

## Measurements

Load average 1.9 / 3.0 / 3.9 on 10 cores (Darwin 25.6), Chromium 151, quiet machine.

| Measurement | Runs | p50 | p95 | Max |
|---|---|---|---|---|
| Vitest, protocol only: real `BroadcastChannel`, synchronous window boot (3 runs of 100) | 100 | 0.024 ms | 0.055 to 0.061 ms | 0.18 ms |
| Playwright, real Chromium, cold context (empty cache) | 10 | 52 ms | 73 ms | 73 ms |
| Playwright, real Chromium, warm (same context, dock then detach again) | 20 | 53 ms | 76 ms | 104 ms |

The vitest figure is the protocol's own cost and deliberately excludes window boot; its assertions
are correctness only, so it cannot flake. The Playwright figure is a real `window.open` of a second
page over `BroadcastChannel`, against a STATIC Storybook build (`Frame/DetachedView`). The window
there boots a small story bundle, so it is a floor for a browser, not the Nuxt app's boot.

**Not measured:** the desktop path (`WebviewWindow`, Tauri `emitTo`) and the Nuxt route
`/view/[contribution]` boot. The 500 ms desktop budget is therefore unverified; the browser result
(about 50 ms) says the frame's own part is small, and the webview boot is what remains.

## Rerun

```sh
DETACH_METRICS_OUT=/tmp/detach.json bunx vitest run tests/detachedViews.test.ts
```

For the browser run, build the static Storybook (`npx storybook build -o storybook-static` in this
package), serve it, open `iframe.html?id=frame-detachedview--main`, and call
`window.__detachHarness.detach()`; the popup is `frame-detachedview--detached`.
