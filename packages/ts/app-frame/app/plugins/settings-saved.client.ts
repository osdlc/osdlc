// Client-only boot plugin: one relay per realm that turns another window's
// settings save into this window's `settings:saved` hook. It lives here, not in
// a settings form, because the window whose caches need the hook usually has
// no form for that namespace mounted (see `useSettingsSection.ts`'s header).
//
// No teardown: like `shell-channel.client.ts`, the relay lives as long as the
// app, and an SPA app is never unmounted.
import { relaySettingsSaved } from '../composables/useSettingsSection'

export default defineNuxtPlugin((nuxtApp) => {
  relaySettingsSaved(nuxtApp)
})
