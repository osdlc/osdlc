/**
 * Deprecated, removed in the next release: the `components:extend` hook that
 * registers every `Ds` component of this layer a second time under its old `D`
 * name, so `<DButton>` keeps rendering `DsButton`. A component the app already
 * has under that name wins. The old composable, utility and CSS names are plain
 * files (scripts/generate-compat.mjs).
 */
import { join } from 'node:path'

/** The part of Nuxt's component record the hook reads. */
export interface LayerComponent {
  pascalName: string
  kebabName: string
  filePath: string
}

/** Adds the old `D` name of each `Ds` component under `componentsDir`. */
export function addOldComponentNames(
  components: LayerComponent[],
  componentsDir = join(import.meta.dirname, '..', 'app', 'components'),
): void {
  // Nuxt writes `filePath` with `/` on every platform; `join` uses `\\` on Windows.
  const layerDir = `${componentsDir.replaceAll('\\', '/')}/`
  const taken = new Set(components.map((c) => c.pascalName))
  for (const component of components.slice()) {
    if (
      !component.filePath.replaceAll('\\', '/').startsWith(layerDir) ||
      !/^Ds[A-Z]/.test(component.pascalName)
    ) {
      continue
    }
    const pascalName = `D${component.pascalName.slice(2)}`
    if (taken.has(pascalName)) continue
    const kebabName = component.kebabName.replace(/^ds-/, 'd-')
    components.push({ ...component, pascalName, kebabName })
  }
}
