/**
 * A module that does not exist in this window is not reachable by URL either.
 *
 * Filtering the nav and the palette makes a workbench-only module *unoffered*
 * in a focused window. That is most of "off by construction", but not all of
 * it: a bookmark, a deep link, or a `router.push` left over from a shared
 * component would still land on the module's page, and the page would then
 * render a cross-scope surface inside a window that is one scope item. This
 * closes that door.
 *
 * Registry-driven, so it names no route and no domain: the module whose base
 * route covers the target path is looked up and asked whether it exists here
 * (`ModuleManifest.windows`) and whether the viewer holds its
 * `requiresPermissions`. A module that declares neither passes untouched, so
 * this is inert for every host that has not opted in.
 *
 * It also keeps a focused window's identity in its address. `useShellWindow()`
 * reads `?win=focused&item=<id>` once at boot, and an in-window navigation drops
 * that query; without it, a reload turns the window into a second workbench.
 * So a navigation that lacks the keys gets them back. A surface window's keys
 * are stamped by `surface-presentation.global.ts`.
 */
export default defineNuxtRouteMiddleware((to) => {
  const context = useShellWindow()
  const { mode, item } = context.value
  if (
    mode === 'focused' &&
    item &&
    (to.query[SHELL_WINDOW_QUERY.mode] !== mode || to.query[SHELL_WINDOW_QUERY.item] !== item)
  ) {
    // No `replace`: the redirect keeps the original navigation's push or replace.
    return navigateTo({
      path: to.path,
      query: { ...to.query, [SHELL_WINDOW_QUERY.mode]: mode, [SHELL_WINDOW_QUERY.item]: item },
      hash: to.hash,
    })
  }
  const access = useAccess()
  const module = findModule(activeModuleId(to.path))
  if (module === undefined) return
  // Permissions are judged only once known: a reload onto a gated module must
  // not bounce a viewer whose access has not arrived yet. Failing open then is
  // fine: the server enforces, and the page's own controls still gate via `can`.
  const permitted = !access.ready.value || modulePermitted(module)
  if (moduleVisibleInWindow(module, context.value.mode) && permitted) return
  return navigateTo('/')
})
