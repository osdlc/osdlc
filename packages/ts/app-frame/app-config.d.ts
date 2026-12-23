/**
 * The frame's branding keys, for its own check and every host's inferred
 * `AppConfig`.
 *
 * A host typechecks against the type Nuxt infers from its own app configs,
 * which only has the keys a host happens to set: a product that sets no `icon`
 * gets no `icon` key, and the title bar's read of it fails to typecheck. Nuxt
 * merges `CustomAppConfig` into that inferred type, and every generated
 * tsconfig (the frame's and each host's) includes this package's root `*.d.ts`,
 * so declaring the keys here reaches them all. Keep this file to
 * `CustomAppConfig`: the design-system declarations in types/design-system.d.ts
 * are for the frame's own check only.
 */
declare module '@nuxt/schema' {
  interface CustomAppConfig {
    /**
     * Host branding. The frame reads it for the window title, the context
     * path's root segment and the landing copy; a host's own app config
     * supplies the real values.
     */
    product: { name: string; tagline?: string; icon?: string }
  }
}

export {}
