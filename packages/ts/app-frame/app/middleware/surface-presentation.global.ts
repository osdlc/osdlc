/**
 * A route is ADDRESSED the same way everywhere and PRESENTED differently per
 * runtime. This is where the second half is decided.
 *
 * Registry-driven, so it names no route and no domain — the same shape
 * `window-scope.global.ts` has: the target path is looked up in the surface
 * registry (`useSurfaces.ts`), and a path nobody registered passes untouched.
 * A host that registers nothing never notices this file exists.
 *
 * Every entry point rides through here for free — the rail's Settings tab, the
 * palette's "Settings: Open settings", a deep link, a `router.push` inside an
 * experience, a bookmark. A click handler would have to be repeated at every
 * door and would silently miss the doors it does not know about.
 *
 * Runs BEFORE `window-scope.global.ts` (global middleware run in filename
 * order, and `s` sorts before `w`), which matters in exactly one case: a
 * surface window asked for a module route redirects to its own surface here
 * rather than being bounced to `/` there.
 *
 * # The loop guard
 *
 * The settings window's own webview loads `/settings`, so without an identity
 * flag this middleware would fire inside it and open another window, forever.
 * The flag is in the window's own URL — `?win=surface&item=<surface id>` —
 * parsed once at boot by `useShellWindow()`, which is why a client-side
 * navigation that drops the query cannot un-flag the window.
 * `resolveSurfacePresentation` returns `'page'` for that case and this
 * middleware returns undefined, so the route renders in place.
 */
export default defineNuxtRouteMiddleware((to, from) => {
  if (import.meta.server) return

  /**
   * Is the app still booting?
   *
   * THE fact the cold/warm split turns on, and `from` alone cannot supply it.
   * vue-router performs its own install-time navigation before Nuxt's guard is
   * in place, so by the time the middleware chain runs for the `force: true`
   * replace in `app:created`, `currentRoute` is ALREADY the deep-linked route —
   * a `from` that matches, on a load with no history whatsoever.
   *
   * It is also what makes cancelling unsafe here: during hydration a falsy
   * middleware result does not abort the navigation, it shows Nuxt's 404 page
   * (the router plugin's own `isHydrating` branch). Both readings say the same
   * thing — there is nothing on screen yet for a cancel to preserve.
   */
  const hydrating = useNuxtApp().isHydrating
  const cancel = (): false | undefined => (hydrating ? undefined : false)

  const context = useShellWindow()

  // ── A window that IS a surface is that surface, and nothing else.
  //
  // It boots at `/` carrying its identity (a deep boot path is the one thing
  // that cannot be relied on over Tauri's asset protocol — see
  // `shellWindowUrl`), so this redirect is also how it ARRIVES at its route.
  //
  // A DIFFERENT registered surface on the desktop is the exception: `/help`
  // from the settings window, or a help button inside a detached view, falls
  // through to open in its own OS window, and this window does not move. In a
  // browser there is no other window to hand it to, and presenting it here
  // would let the navigation leave this route without the identity below, so
  // it is bounced back like any other route.
  const own = ownSurface(context.value)
  const requested = findSurfaceForPath(to.path)
  const elsewhere = requested !== undefined && requested.id !== own?.id && isDesktopRuntime()
  if (own && !elsewhere) {
    // The identity rides ALONG, it is not consumed. `useShellWindow()` parses
    // `location.search` once and nothing persists what it found, so the query
    // is the only record this window is a surface window — strip it here and
    // the window is a surface window exactly until its first reload, after
    // which it re-parses an empty search, resolves to the workbench, and this
    // middleware opens a second settings window from inside the settings one.
    //
    // Which is also why arriving on the right PATH is not enough: an in-window
    // navigation that dropped the keys gets them stamped back rather than
    // being waved through.
    const identity = {
      [SHELL_WINDOW_QUERY.mode]: context.value.mode,
      [SHELL_WINDOW_QUERY.item]: context.value.item,
    }
    const carriesIdentity =
      to.query[SHELL_WINDOW_QUERY.mode] === identity[SHELL_WINDOW_QUERY.mode] &&
      to.query[SHELL_WINDOW_QUERY.item] === identity[SHELL_WINDOW_QUERY.item]
    // The redirect re-enters this middleware; this is what terminates it.
    if (samePath(to.path, own.path) && carriesIdentity) return
    return navigateTo({ path: own.path, query: { ...to.query, ...identity } }, { replace: true })
  }

  const surface = requested

  // A navigation dismisses a modal that is standing over the route being left.
  // Without this, Back out of an overlaid route leaves the dialog floating over
  // a page it was never opened from. Focus is deliberately NOT restored: the
  // thing that opened it is on the route we are leaving.
  const overlay = useSurfaceOverlay()
  const displacing = overlay.surface !== null && overlay.surface.id !== surface?.id
  // Captured BEFORE the dismiss, which clears the flag. A standalone modal IS
  // the presentation of the route on screen — what is under it is the blank
  // placeholder that route renders — so dismissing it leaves nothing to present
  // the next surface OVER. See `resident` below.
  const leavingStandalone = displacing && overlay.standalone
  if (displacing) {
    dismissSurfaceOverlay()
  }

  if (surface === undefined) return

  const query = Object.fromEntries(
    Object.entries(to.query).map(([key, value]) => [key, String(value ?? '')]),
  )

  // ── Already presenting this surface: a second navigation to it is a
  // RE-REQUEST, not a new container.
  //
  // This is not an optimisation, it is what keeps boot from 404ing: Nuxt runs
  // the chain twice on a cold load, the second pass (the `force: true`
  // replace) sees a matching `from` (see `hydrating` above), and cancelling it
  // would show Nuxt's 404 page. Refresh the query — a deep link naming a
  // different section must move the pane — and go no further.
  const alreadyOpen = overlay.surface !== null && overlay.surface.id === surface.id
  if (alreadyOpen) {
    overlay.query = query
    // Standalone stands ON this route, so the navigation must complete;
    // an overlay does not, so the redundant one is cancelled.
    return overlay.standalone ? undefined : cancel()
  }

  // Is there a route on screen at all? vue-router's START_LOCATION matches
  // nothing, and a boot-time navigation is not a route you were on however
  // well it matches — see `hydrating` above.
  const onScreen = from.matched.length > 0 && !hydrating
  // Is there a route on screen to present OVER? Narrower, and only this feeds
  // the presentation decision: a standalone modal that was just dismissed
  // leaves a matched route that is nothing but a blank placeholder, so
  // presenting over THAT and cancelling the navigation would strand the user
  // on a bare page once the new modal is closed.
  const resident = onScreen && !leavingStandalone
  const presentation = resolveSurfacePresentation({
    surface,
    window: context.value,
    desktop: isDesktopRuntime(),
    resident,
  })

  if (presentation === 'window') {
    // Fire-and-forget: awaiting a window creation would hold the router's
    // navigation open for the round trip, and the answer does not change what
    // this window does — which is nothing.
    void openSurfaceWindow(surface, query, useAppConfig().product?.name)
    // The current window does not move. In a desktop runtime this is the whole
    // point: `/settings` opens a window, it does not replace what you were
    // looking at.
    //
    // Cold is the one case that cannot be cancelled — returning `false` during
    // the initial hydration shows Nuxt's 404 rather than aborting — so a
    // desktop window booted straight at a surface route hands the surface to
    // its own window and goes home instead.
    // `onScreen`, not `resident`: whether this window stays put is about
    // having somewhere to stay, not about having something to present over.
    return onScreen ? cancel() : navigateTo('/', { replace: true })
  }

  if (presentation === 'overlay') {
    openSurfaceOverlay(surface, query)
    // "Do not leave the page", mechanically: the navigation is cancelled, so
    // the route you were on is not merely still visible, it is still MOUNTED.
    return cancel()
  }

  if (presentation === 'standalone') {
    // Nothing to present over — either a cold load, or a standalone modal that
    // was just dismissed to make way for this one. A cold load cannot cancel
    // (see `hydrating` above), so either way the navigation goes through and
    // the modal opens over the bare shell. The
    // address bar keeps `/settings` and its query, so a shared deep link still
    // means what it said.
    openSurfaceOverlay(surface, query, { standalone: true })
  }

  // `'page'` falls through: this window IS the surface.
})
