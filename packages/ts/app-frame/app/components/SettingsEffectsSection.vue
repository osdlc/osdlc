<script setup lang="ts">
// @experimental
/**
 * Settings ▸ Effects — the mock's third pane: `m9`'s five rows plus a rail row.
 * No local state: every row reads and writes `useAppearance()`.
 *
 * Every row but Collapsed panels drives a closed enum. That one sets the user
 * layer of `@osdlc/panes-vue`'s indicator precedence (see `DsPanelIndicator` in
 * packages/ts/ui/app/composables/useAppearance.ts for what `auto` means), and
 * its options come from that package's live indicator registry, so a style an
 * app registers appears here as it does in the right-click override menu.
 *
 * The row is hidden when no pane group is mounted rather than rendered inert,
 * matching the ◫ flyout's panel group.
 */
const appearance = useAppearance()
const paneController = useActivePaneController()

const radii = [
  { value: 'sharp', label: 'Sharp' },
  { value: 'soft', label: 'Soft' },
  { value: 'round', label: 'Round' },
  { value: 'crisp', label: 'Crisp' },
]

const shadows = [
  { value: 'flat', label: 'Flat' },
  { value: 'soft', label: 'Soft' },
  { value: 'deep', label: 'Deep' },
]

const rails = [
  { value: 'flat', label: 'Flat' },
  { value: 'washed', label: 'Washed' },
  { value: 'chassis', label: 'Chassis' },
]

const densities = [
  { value: 'comfy', label: 'Comfortable' },
  { value: 'cozy', label: 'Cozy' },
  { value: 'compact', label: 'Compact' },
  { value: 'trim', label: 'Trim' },
]

const paths = [
  { value: 'crumb', label: 'Breadcrumb' },
  { value: 'chips', label: 'Chips' },
  { value: 'fused', label: 'Fused' },
]

/**
 * From the live registry, hidden styles filtered out — the same list the
 * package's own override menu builds. `auto` is prepended as the no-choice
 * option; it is `DS_APPEARANCE_DEFAULTS.panels` and stamps no attribute.
 */
const panelOptions = computed(() => {
  const controller = paneController.value
  if (!controller) return []
  return [
    {
      value: 'auto',
      label: 'Automatic',
      note: 'Follow whatever this app configured for each panel.',
    },
    ...controller.indicators
      .list()
      .filter((style) => !style.hidden)
      .map((style) => ({
        value: style.id,
        label: style.label,
        note: style.description,
      })),
  ]
})
</script>

<template>
  <div class="settings-pane" data-settings-section-body="effects">
    <h4 class="settings-pane__title">Effects</h4>
    <p class="settings-pane__hint">
      Tweak the shape language independently of the theme. Themes may still flatten shadows on their
      own (Stylish flat, High contrast).
    </p>

    <SettingsControlRow
      axis="radius"
      label="Corner radius"
      description="Windows, cards, buttons, tabs, tiles."
      :options="radii"
      :current="appearance.radius.value"
      @select="
        (value: string) => appearance.setRadius(value as 'sharp' | 'soft' | 'round' | 'crisp')
      "
    />

    <SettingsControlRow
      axis="shadow"
      label="Drop shadows"
      description="Cards and windows, dock, popovers."
      :options="shadows"
      :current="appearance.shadow.value"
      @select="(value: string) => appearance.setShadow(value as 'flat' | 'soft' | 'deep')"
    />

    <SettingsControlRow
      axis="rail"
      label="Rail"
      description="The scope column's treatment: share the window chrome, take an accent wash, or wear a dark chassis. Derived from the active theme."
      :options="rails"
      :current="appearance.rail.value"
      @select="(value: string) => appearance.setRail(value as 'flat' | 'washed' | 'chassis')"
    />

    <SettingsControlRow
      axis="density"
      label="Density"
      description="Row heights, paddings, list gaps — and the window chrome: the titlebar measures 52 / 46 / 37px. Trim keeps Cozy's chrome and shrinks the type to 13px over an 11px caption."
      :options="densities"
      :current="appearance.density.value"
      @select="
        (value: string) => appearance.setDensity(value as 'comfy' | 'cozy' | 'compact' | 'trim')
      "
    />

    <SettingsControlRow
      axis="path"
      label="Title bar path"
      description="How the context path renders — see the titlebar lab page for the study."
      :options="paths"
      :current="appearance.path.value"
      @select="(value: string) => appearance.setPath(value as 'crumb' | 'chips' | 'fused')"
    />

    <SettingsControlRow
      v-if="panelOptions.length"
      axis="panels"
      label="Collapsed panels"
      description="The default for every panel. Right-click any indicator to override the style for that one panel — a per-panel choice outranks this. The vault column always folds to its mini-rail, because the tiles still carry scope."
      :options="panelOptions"
      :current="String(appearance.panels.value)"
      @select="(value: string) => appearance.setPanels(value)"
    />
  </div>
</template>

<style scoped>
.settings-pane__title {
  margin: 0 0 4px;
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.1px;
  color: var(--ds-text-primary);
}

.settings-pane__hint {
  margin: 0 0 14px;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--ds-text-label);
}
</style>
