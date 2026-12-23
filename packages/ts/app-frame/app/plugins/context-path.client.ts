/**
 * The frame's own path-segment providers, registered through the SAME public
 * API a host or a third party uses (extension contract §2b.1). If these two
 * could not go through `registerPathSegments`, the surface would be wrong.
 *
 *   app        — the product name, bold, clicking it goes home.
 *   experience — the active module's title, resolved from the route through
 *                the module registry's own base-route matcher.
 *
 * Everything between them (scope, subtree pin) and after them (sub-function,
 * open file) is the host's, because only the host knows what those are. See
 * `PATH_SEGMENT_ORDER` for the conventional slots.
 *
 * `segments()` runs inside a computed, so reading `router.currentRoute` here
 * makes the experience segment recompute on navigation with no watcher.
 */
import type { PathSegment } from '../composables/useContextPath'

export default defineNuxtPlugin(() => {
  const appConfig = useAppConfig()
  // `useRouter()`, not `nuxtApp.$router`: the injected property is typed
  // `unknown` in a host that type-checks this layer (a host may), and
  // `unknown` makes both reads below an error rather than a navigation.
  const router = useRouter()
  const contributions = usePlatform()

  registerPathSegments({
    id: 'frame.app',
    order: PATH_SEGMENT_ORDER.app,
    segments: (): PathSegment => ({
      id: 'app',
      kind: 'app',
      label: appConfig.product?.name ?? 'App',
      title: appConfig.product?.tagline ?? appConfig.product?.name,
      onSelect: () => {
        void router.push('/')
      },
    }),
  })

  registerPathSegments({
    id: 'frame.experience',
    order: PATH_SEGMENT_ORDER.experience,
    segments: (): PathSegment | null => {
      const path = router.currentRoute.value.path
      const id = activeModuleId(path)
      const module = contributions.experiences.find((entry) => entry.id === id)
      if (!module) return null
      return {
        id: `experience:${module.id}`,
        kind: 'experience',
        label: module.title,
        icon: module.icon,
        title: module.description,
      }
    },
  })
})
