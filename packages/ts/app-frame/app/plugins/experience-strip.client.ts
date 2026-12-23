/**
 * The strip's right-click menu — "move it back to the titlebar".
 *
 * `m5-rail.html` moves the experience axis between its two placements by
 * right-clicking the strip itself, and the frame implements that through the
 * SAME registry a module would use to add a context-menu row
 * (`registerContextMenu`, the public API `registerModule` fans
 * `contributes.contextMenus` into). No component hand-rolls a menu, and a host
 * that wants a third row on this menu adds one without editing the frame.
 *
 * The ✓ is a `label` function so it reflects the live position at the moment
 * of the right-click rather than at registration — `useContextMenu` calls the
 * label with the subject when it opens.
 */
import {
  EXPERIENCE_STRIP_MENU,
  useExperienceStrip,
  type ExperienceStripPosition,
} from '../composables/useExperienceStrip'

const CHOICES: { position: ExperienceStripPosition; label: string }[] = [
  { position: 'top', label: 'In the titlebar' },
  { position: 'rail', label: 'As a left rail (VS Code style)' },
]

export default defineNuxtPlugin({
  name: 'shell-experience-strip',
  setup() {
    const position = useExperienceStrip()

    registerContextMenu(
      EXPERIENCE_STRIP_MENU,
      CHOICES.map((choice, index) => ({
        id: `shell.strip.${choice.position}`,
        order: index,
        label: () => `${position.value === choice.position ? '✓ ' : ''}${choice.label}`,
        run: () => {
          position.value = choice.position
        },
      })),
    )
  },
})
