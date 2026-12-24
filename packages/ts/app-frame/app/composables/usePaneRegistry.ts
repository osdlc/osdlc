/**
 * Pane content registry — the cross-boundary channel that lets a routed page
 * fill the layout's named pane regions it cannot reach with slots.
 *
 * A page rendered through `<NuxtPage>` is a *descendant* of the layout, and Vue
 * slots flow only ancestor → child, so a page can never supply the layout's
 * named slots. This registry closes that gap: the layout provides a reactive
 * `Record<region, renderFn>` above the page; a `<PaneContent>` inside the page
 * writes its slot's render function into a region on mount and clears it on
 * unmount; a layout-level `<PaneOutlet>` reads and renders whatever the region
 * holds. Because the stored function closes over the page's own setup scope,
 * region content stays reactive to the page's local state with no shared store
 * and no prop threading.
 *
 * Region identity is an opaque, caller-chosen string, matching `@osdlc/panes-vue`.
 */
import { provide, inject, reactive, type InjectionKey, type VNodeChild } from 'vue'

/**
 * Opaque, caller-chosen pane region id (e.g. 'secondary', 'main', 'aux').
 *
 * @experimental
 */
export type PaneRegion = string

/**
 * A render function for a region's content — invoked as a functional component.
 *
 * @experimental
 */
export type PaneRenderFn = () => VNodeChild

/**
 * Reactive map from region id to the content currently registered for it.
 *
 * @experimental
 */
export type PaneRegistry = Record<PaneRegion, PaneRenderFn>

/**
 * Reactive map from region id to a per-view title override for that region's
 * pane header/rail. A page sets it via `<PaneContent title="…">`; the layout
 * reads it to drive the pane chrome, falling back to the pane's base title
 * (e.g. 'Navigation') when a region has no override registered.
 *
 * @experimental
 */
export type PaneTitleRegistry = Record<PaneRegion, string>

/**
 * The injection key of the {@link PaneRegistry}. {@link providePaneRegistry}
 * provides under it and {@link usePaneRegistry} injects it, so most code needs
 * neither the key nor `inject`.
 *
 * @experimental
 */
export const PaneRegistryKey: InjectionKey<PaneRegistry> = Symbol('pane-registry')
/**
 * The injection key of the {@link PaneTitleRegistry}, which
 * {@link providePaneRegistry} provides beside the content.
 *
 * @experimental
 */
export const PaneTitleRegistryKey: InjectionKey<PaneTitleRegistry> = Symbol('pane-title-registry')

/**
 * The pair provided to descendants: content render fns + per-view title overrides.
 *
 * @experimental
 */
export interface ProvidedPaneRegistry {
  /** Region → content render fn. */
  content: PaneRegistry
  /** Region → per-view title override for the pane header/rail. */
  titles: PaneTitleRegistry
}

/**
 * Create an empty reactive registry. Kept separate from {@link providePaneRegistry}
 * so the registry mechanism is unit-testable without a component instance
 * (mirrors `createPaneGroup` in `@osdlc/panes-vue`).
 *
 * @experimental
 */
export function createPaneRegistry(): PaneRegistry {
  return reactive<PaneRegistry>({})
}

/**
 * Create an empty reactive title registry (see {@link createPaneRegistry}).
 *
 * @experimental
 */
export function createPaneTitleRegistry(): PaneTitleRegistry {
  return reactive<PaneTitleRegistry>({})
}

/**
 * Create the content + title registries and provide them to descendants. Call
 * once from the layout (the ancestor of `<NuxtPage>`); returns both for any
 * local use.
 *
 * @experimental
 */
export function providePaneRegistry(): ProvidedPaneRegistry {
  const content = createPaneRegistry()
  const titles = createPaneTitleRegistry()
  provide(PaneRegistryKey, content)
  provide(PaneTitleRegistryKey, titles)
  return { content, titles }
}

/**
 * Inject the content registry provided by an ancestor that called {@link providePaneRegistry}.
 *
 * @experimental
 */
export function usePaneRegistry(): PaneRegistry {
  const registry = inject(PaneRegistryKey)
  if (!registry) {
    throw new Error(
      'usePaneRegistry() must be called under a component that called providePaneRegistry().',
    )
  }
  return registry
}

/**
 * The identity of one `<PaneContent>` registration.
 *
 * Cleanup has to tell "my entry" from "the entry of the instance that replaced
 * me", and Vue makes that a live question: an incoming page component mounts
 * **before** the outgoing one unmounts, so navigating between two notes runs
 * new-mount → register → old-unmount → clear. Comparing the stored *value* is
 * enough for content (a render fn is its own identity) and not enough for a
 * title, which is a string: two views carrying the same one — two notes both
 * titled "Notes", the entity browser switching `:type` — are
 * indistinguishable, and the outgoing instance would delete the incoming one's
 * title because it matched. An opaque per-instance token is the identity a
 * string does not have.
 *
 * @experimental
 */
export type PaneToken = symbol

/**
 * A fresh registration identity. One per `<PaneContent>` instance.
 *
 * @experimental
 */
export function createPaneToken(): PaneToken {
  return Symbol('pane-content')
}

/**
 * Region → the token that currently owns it, per registry.
 *
 * Outside the reactive registries on purpose: ownership is bookkeeping for the
 * two components, nothing renders off it, and a reactive write here would
 * invalidate every outlet effect on a mount that changed nothing visible. The
 * `WeakMap` is keyed by the content registry, which is the object a layout
 * provides once and both components hold for as long as the app does.
 */
const owners = new WeakMap<PaneRegistry, Record<PaneRegion, PaneToken>>()

function ownersOf(registry: PaneRegistry): Record<PaneRegion, PaneToken> {
  let map = owners.get(registry)
  if (!map) {
    map = {}
    owners.set(registry, map)
  }
  return map
}

/**
 * Take `region` for one `<PaneContent>` instance: its content, its title, and
 * the ownership that lets it clean up after only itself.
 *
 * Claiming is unconditional — the newest mount is the one the layout should be
 * showing. A claim with no title clears any title the previous owner left, so
 * a region never renders one view's content under another view's heading.
 *
 * @experimental
 */
export function claimPaneRegion(
  registry: PaneRegistry,
  titles: PaneTitleRegistry,
  region: PaneRegion,
  token: PaneToken,
  render: PaneRenderFn,
  title?: string,
): void {
  ownersOf(registry)[region] = token
  registry[region] = render
  setPaneTitle(registry, titles, region, token, title)
}

/**
 * Retitle a region — for a `title` prop that changes without a remount (the
 * entity browser switching `:type` on one component). A no-op for a token that
 * no longer owns the region.
 *
 * @experimental
 */
export function setPaneTitle(
  registry: PaneRegistry,
  titles: PaneTitleRegistry,
  region: PaneRegion,
  token: PaneToken,
  title: string | undefined,
): void {
  if (ownersOf(registry)[region] !== token) return
  if (title === undefined) delete titles[region]
  else titles[region] = title
}

/**
 * Give `region` up, if `token` still owns it. An outgoing instance whose
 * successor has already claimed the region does nothing at all.
 *
 * @experimental
 */
export function releasePaneRegion(
  registry: PaneRegistry,
  titles: PaneTitleRegistry,
  region: PaneRegion,
  token: PaneToken,
): void {
  const map = ownersOf(registry)
  if (map[region] !== token) return
  delete map[region]
  delete registry[region]
  delete titles[region]
}

/**
 * Inject the title registry provided by an ancestor that called {@link providePaneRegistry}.
 *
 * @experimental
 */
export function usePaneTitleRegistry(): PaneTitleRegistry {
  const titles = inject(PaneTitleRegistryKey)
  if (!titles) {
    throw new Error(
      'usePaneTitleRegistry() must be called under a component that called providePaneRegistry().',
    )
  }
  return titles
}
