// Client-only boot plugin: the frame's own settings sections, registered
// through the SAME public `registerSettings` an experience or a host binding
// uses. There is no built-in list inside the Settings page — if the frame's
// own sections could not get in through the public surface, the surface would be
// wrong (extension contract §2b.1).
//
// The `order` values leave gaps on purpose: a contributor can land BETWEEN two
// frame sections, which a concatenated list could never produce. the host's
// `/scope-lab` page demonstrates it.
//
// `shell.notifications` and `editor` are the zod-mode sections, the
// declarative-mode half of the page. `'notify.os'` is read live by
// useNotifications.ts's `resolveNotifyGate` to gate OS-native desktop
// notifications (ignored on web); `editor` is read through
// `useEditorSettings()`.
import { z } from 'zod'
import { EDITOR_SETTINGS_NAMESPACE } from '../composables/useEditorSettings'
import { KEYBINDINGS_SECTION_ID } from '../composables/useKeybindingOverrides'
import {
  shellNotifyLabels,
  shellNotifyRequires,
  shellNotifySchema,
} from '../utils/shellNotifySettings'

const editorSettings = z.object({
  vimMode: z
    .boolean()
    .default(false)
    .describe('Modal (vim-style) editing in the markdown editors.'),
  showToolbar: z
    .boolean()
    .default(true)
    .describe('Show the fixed formatting toolbar over the editor.'),
})

export default defineNuxtPlugin(() => {
  registerSettings({
    id: 'shell.notifications',
    title: 'Notifications',
    description: 'How notifications reach you.',
    icon: 'i-lucide-bell',
    order: 0,
    namespace: 'shell',
    schema: shellNotifySchema,
    fieldLabels: shellNotifyLabels,
    fieldRequires: shellNotifyRequires,
  })

  // The appearance engine's three panes. Components rather than schemas: their
  // state is `useAppearance()`, which persists itself through its own injected
  // store, so routing it through the settings transport would give one axis
  // two writers — the same reason `mode` is excluded from the appearance blob.
  registerSettings({
    id: 'shell.appearance',
    title: 'Appearance',
    description: 'Colour mode and theme.',
    icon: 'i-lucide-palette',
    order: 10,
    component: defineAsyncComponent(() => import('../components/SettingsAppearanceSection.vue')),
  })

  registerSettings({
    id: 'shell.icons',
    title: 'Icons',
    description: 'Icon rendering and the size scale.',
    icon: 'i-lucide-sparkles',
    order: 20,
    component: defineAsyncComponent(() => import('../components/SettingsIconsSection.vue')),
  })

  registerSettings({
    id: 'shell.effects',
    title: 'Effects',
    description: 'Radius, shadows, density, path style and collapsed panels.',
    icon: 'i-lucide-toggle-left',
    order: 30,
    component: defineAsyncComponent(() => import('../components/SettingsEffectsSection.vue')),
  })

  registerSettings({
    id: KEYBINDINGS_SECTION_ID,
    title: 'Keyboard shortcuts',
    description: 'See and change the shortcut of every command.',
    icon: 'i-lucide-command',
    order: 35,
    component: defineAsyncComponent(() => import('../components/SettingsKeybindingsSection.vue')),
  })

  registerSettings({
    id: EDITOR_SETTINGS_NAMESPACE,
    title: 'Editor',
    description: 'Markdown and code editor behavior.',
    icon: 'i-lucide-keyboard',
    order: 40,
    namespace: EDITOR_SETTINGS_NAMESPACE,
    schema: editorSettings,
  })
})
