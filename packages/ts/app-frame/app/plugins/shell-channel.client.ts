/**
 * Client-only boot plugin: put the app-wide state on the shell channel.
 *
 * Appearance is the state this was built for. Every appearance axis and the
 * colour mode is a property of the APP, not of a window — the user has a
 * theme, not a theme per window — while each realm holds its own copy of the
 * state.
 *
 * Two slices rather than one, because the two are stored in two places and
 * neither owns the other. The attribute axes live in `useAppearance`'s own
 * persisted blob; colour mode is delegated to `@nuxtjs/color-mode` and is
 * deliberately absent from that blob (one axis, one writer). Folding them into
 * a single message would mean this plugin re-deriving a combined value and
 * splitting it again on the way in.
 *
 * Registered here rather than inside `useAppearance` on purpose. The frame
 * names no design-system layer, so the appearance engine cannot depend on the
 * frame's channel; and the composable is a `packages/ts/ui` concern that has no
 * business knowing an app can have more than one window. The frame owns
 * windows, so the frame owns keeping them in step. It is wired entirely through
 * `useAppearance`'s public `snapshot` / `adopt` / `mode` / `setMode` surface.
 */

import { effectScope } from 'vue'

/** Topics. Namespaced `shell.*` like every other frame-owned id. */
export const APPEARANCE_TOPIC = 'shell.appearance'
export const COLOR_MODE_TOPIC = 'shell.colorMode'

export default defineNuxtPlugin(() => {
  // `snapshot` / `adopt` are part of the host contract (types/design-system.d.ts).
  const appearance = useAppearance()

  // A DETACHED scope, for the reason `useAppearance` uses one for its own stamp
  // and persist watchers: these two registrations must live as long as the app.
  // `registerSharedState` disposes itself with an owning scope — right for a
  // component, wrong here — and a detached scope is the parent of nobody, so
  // nothing upstream can take them down early. There is no teardown to pair it
  // with either: an SPA app is never unmounted and Nuxt has no `app:unmount`
  // hook, so holding the disposers would only look like cleanup that happens.
  effectScope(true).run(() => {
    registerSharedState({
      topic: APPEARANCE_TOPIC,
      // The choices travel with the state. A receiver that inferred choices
      // from the state would store the sender's defaults as choices, and a
      // reset in one window would be undone by the next write in another.
      read: () => appearance.snapshot(),
      // `adopt` normalizes: a closed-axis value the receiving window does not
      // recognise keeps the current value. Open axes (`theme`, `icons`, `panels`)
      // are opaque ids and are applied as sent, even if this build lacks them.
      apply: (value) => appearance.adopt(value),
    })

    registerSharedState({
      topic: COLOR_MODE_TOPIC,
      read: () => appearance.mode.value,
      apply: (value) => appearance.setMode(value),
    })
  })
})
