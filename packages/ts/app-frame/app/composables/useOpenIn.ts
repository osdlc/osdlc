/**
 * "Open in…" — handing one address inside a scope item to an installed app,
 * as a host capability.
 *
 * The frame draws the affordance (a tab's menu, a tree row's menu) and knows
 * nothing about what an address is or how a host launches anything. So: a
 * host-registered provider, read through module functions, the same shape and
 * the same reasons as `useActiveScope`'s providers and `useDocumentTabs`'
 * verbs.
 *
 * # Why this cannot be a transport call from here
 *
 * The frame has a transport seam (`useTransport`), but the method behind this
 * is the HOST's: a host answers it from its own registry, which is the
 * allowlist deciding whether an address may be opened at all. A frame that
 * called an endpoint directly would be naming that host's API, which is the
 * one thing the frame does not do (§2b.8).
 *
 * # Absence is the default
 *
 * A host that registers nothing gets {@link canOpenIn} `false`, an empty list
 * and a refusal message — never a thrown error and never a silent no-op. Every
 * affordance gates on `canOpenIn()`, so a host without the capability draws no
 * dead buttons.
 */
import { computed, ref, shallowRef, type ComputedRef, type Ref } from 'vue'
import { can } from './useAccess'
import type { ContextMenuGroupDecl } from './useContributions'

/**
 * One app the host can hand a path to.
 *
 * Deliberately three plain fields: an id to name it by, something to render,
 * and whether the host resolved it as the one that would be used if nobody
 * chose. The frame never looks at anything else about an app.
 *
 * @experimental
 */
export interface OpenInApp {
  /** Stable id, opaque here — minted by the host and handed straight back. */
  id: string
  /** Human-friendly name, e.g. "Visual Studio Code". */
  name: string
  /** The host's resolved default for this address. At most one per list. */
  isDefault?: boolean
}

/**
 * What a host supplies to make "Open in…" real.
 *
 * @experimental
 */
export interface OpenInProvider {
  /**
   * The apps offered for `path` inside `scopeItem`, the host's own order,
   * default first where the host has one.
   */
  list(scopeItem: string, path: string): Promise<OpenInApp[]>
  /**
   * Open it, in `appId` or in the host's resolved default when absent.
   * Resolves to `null` on success, else the host's message for the caller to
   * render — the same "null or a reason" contract the registry mutations use.
   */
  open(scopeItem: string, path: string, appId?: string): Promise<string | null>
}

/**
 * `shallowRef`, not `reactive`: a provider is a bag of methods and a deep
 * proxy over it would make the value read back out of the store a DIFFERENT
 * object from the one handed in — which the unregister function below compares
 * against, and which a host holding its own reference would fail to recognise.
 * The frame's other provider seams store bare functions, which Vue does not
 * proxy, so the question does not arise there.
 */
const provider = shallowRef<OpenInProvider | null>(null)

/**
 * Register (or clear, with `null`) the host's open-in provider. Returns the
 * unregister function, matching `registerActiveScope`.
 *
 * @experimental
 */
export function registerOpenIn(next: OpenInProvider | null): () => void {
  provider.value = next
  return () => {
    if (provider.value === next) provider.value = null
  }
}

/**
 * Whether this host can open an address in an app, and the viewer may launch apps.
 *
 * @experimental
 */
export function canOpenIn(): boolean {
  return provider.value !== null && can('launchApps')
}

/**
 * Reactive {@link canOpenIn}, for a `v-if` that must follow registration.
 *
 * @experimental
 */
export function useOpenInAvailable(): ComputedRef<boolean> {
  return computed(canOpenIn)
}

/**
 * The apps offered for `path` inside `scopeItem`.
 *
 * Empty on no provider AND on a provider that failed: a menu has nothing
 * useful to say about the difference, and its "no apps" line is the honest
 * rendering of both.
 *
 * @experimental
 */
export async function listOpenIn(scopeItem: string, path: string): Promise<OpenInApp[]> {
  const host = provider.value
  if (!host) return []
  try {
    return await host.list(scopeItem, path)
  } catch {
    return []
  }
}

/**
 * Open `path` inside `scopeItem`, in `appId` or the host's resolved default.
 * `null` on success, else a message to render.
 *
 * @experimental
 */
export async function openIn(
  scopeItem: string,
  path: string,
  appId?: string,
): Promise<string | null> {
  const host = provider.value
  if (!host) return 'This app cannot open files in another app.'
  try {
    return await host.open(scopeItem, path, appId)
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

/**
 * A context-menu subject that names one address: a path inside a scope item.
 *
 * @experimental
 */
export interface OpenInSubject {
  scopeItem: string
  path: string
}

/**
 * The "Open in" context-menu group for a target type whose subjects are
 * {@link OpenInSubject}s (the registry types subjects as `unknown`). Gated
 * on {@link canOpenIn}, so a host with no provider draws no group.
 * `onFailure` renders the host's refusal; it is a parameter because toasts
 * belong to the `ui` layer, not this module.
 *
 * @experimental
 */
export function openInContextMenuGroup(
  id: string,
  onFailure: (message: string) => void,
): ContextMenuGroupDecl {
  return {
    id,
    label: 'Open in',
    order: 100,
    emptyLabel: 'No apps available',
    when: () => canOpenIn(),
    list: async (subject) => {
      const { scopeItem, path } = subject as OpenInSubject
      const apps = await listOpenIn(scopeItem, path)
      // The context menu draws no selection state, so the label carries the default.
      return apps.map((app) => ({
        id: app.id,
        label: app.isDefault ? `${app.name} (default)` : app.name,
      }))
    },
    run: async (subject, appId) => {
      const { scopeItem, path } = subject as OpenInSubject
      const failure = await openIn(scopeItem, path, appId)
      if (failure !== null) onFailure(failure)
    },
  }
}

/**
 * State and verbs for one "Open in" popover. See {@link useOpenInMenu}.
 *
 * @experimental
 */
export interface OpenInMenu {
  isOpen: Ref<boolean>
  apps: Ref<OpenInApp[]>
  loading: Ref<boolean>
  /** Open (probing `target`'s apps) or close the menu. */
  toggle(isOpen: boolean, target: OpenInSubject | null): Promise<void>
  /** Open the target captured by the last {@link toggle} in `appId`; `null` or a message. */
  choose(appId: string): Promise<string | null>
}

/**
 * One popover's worth of "Open in" state. The target is captured when the
 * menu opens, so a pick opens the file the list was made for even if the
 * caller's selection moved on meanwhile. A list that settles after the menu
 * closed or reopened is dropped.
 *
 * @experimental
 */
export function useOpenInMenu(): OpenInMenu {
  const isOpen = ref(false)
  const apps = ref<OpenInApp[]>([])
  const loading = ref(false)
  let target: OpenInSubject | null = null
  let token = 0

  async function toggle(open: boolean, next: OpenInSubject | null): Promise<void> {
    token += 1
    const mine = token
    isOpen.value = open
    target = open ? next : null
    // Closing keeps the rows, so the closing animation does not flash "no apps".
    loading.value = false
    if (target === null) return
    apps.value = []
    loading.value = true
    const result = await listOpenIn(target.scopeItem, target.path)
    if (mine !== token) return
    apps.value = result
    loading.value = false
  }

  async function choose(appId: string): Promise<string | null> {
    const chosen = target
    token += 1
    isOpen.value = false
    target = null
    if (chosen === null) return null
    return openIn(chosen.scopeItem, chosen.path, appId)
  }

  return { isOpen, apps, loading, toggle, choose }
}
