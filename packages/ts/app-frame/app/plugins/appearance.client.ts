// Client-only boot plugin: hands the product's `appConfig.appearance` to the
// design-system layer's defaults seam before anything reads appearance state,
// so the shell paints the product's look on first frame rather than the
// package's (design-system.md §2g.1).
//
// FIRST among this layer's plugins by filename, which is how Nuxt orders them,
// and that ordering is a first-paint nicety rather than a correctness rule:
// `setAppearanceDefaults()` re-reads anything already hydrated, exactly as
// `setAppearanceStore()` does.
//
// The read lives here and not in `useAppearance()` because `appConfig` is the
// FRAME's contract with a product. The design-system layer knows nothing about
// products, runs in Storybook with no Nuxt app config at all, and hydrates from
// a `useState` initializer that is outside any app context.
export default defineNuxtPlugin(() => {
  const { appearance } = useAppConfig() as { appearance?: DsAppearanceDefaults }
  if (appearance) setAppearanceDefaults(appearance)
})
