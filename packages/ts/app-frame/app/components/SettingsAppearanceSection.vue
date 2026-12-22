<script setup lang="ts">
// @experimental
/**
 * Settings ▸ Appearance — the mock's `setSec === 'theme'` pane (`m7`–`m9`).
 *
 * Light/dark first, then the theme cards and the Flat sub-axis (present only
 * while Flat is active). The `contrast` axis is
 * not offered here: AA is the product default, and the mock palette it can
 * switch to is a comparison for the design Lab (`pages/lab.vue`).
 *
 * # It is a VIEW over `useAppearance()`, not a second copy of the state
 *
 * Every control reads the composable on render and writes it on click. No local
 * ref mirrors an axis, so the ◫ quick control (`ShellLayoutControl.vue`) stays
 * in sync by construction rather than by a watcher: its mode segment and this
 * pane's Mode row read and write the same `useAppearance()` state.
 *
 * # The theme cards render REAL TOKENS, not painted hexes
 *
 * The mock's `thumb()` hard-codes three hexes per theme, which works because
 * the mock knows all five. A registry cannot: a host shell registering its own
 * palette would get a blank card. So each preview is a subtree stamped with
 * that theme's own `data-theme` (plus `.dark` when the mode is dark, because
 * the dark theme blocks are `.dark[data-theme=…]` and need both on one
 * element), and its three bands paint `--ds-bg-rail`, `--ds-bg-stage` and
 * `--ds-icon-tile-bg` — the same three tiers the mock's three bands stand for.
 * A theme registered from outside this package therefore previews itself.
 *
 * This is the subtree-vs-root parity the token layer is built for. Whichever
 * preset is the DEFAULT still needs an explicit `[data-theme=…]` block of its
 * own: the default is absence, and a card cannot opt into an absent attribute,
 * so without one it previews whatever the document root is themed as.
 */
const appearance = useAppearance()

const modes = [
  { value: 'light', label: 'Light', icon: 'i-lucide-sun' },
  { value: 'dark', label: 'Dark', icon: 'i-lucide-moon' },
]

const flatColors = [
  { value: 'hi', label: 'High color' },
  { value: 'lo', label: 'Low color' },
]

/**
 * The card's short trailing note — the mock takes everything before the em
 * dash of the theme's own tooltip (`tip.split('—')[0]`). Same rule here over
 * the registry's `description`, so a registered theme gets the same treatment
 * without supplying a second string.
 */
function shortNote(description: string | undefined): string {
  if (!description) return ''
  const head = description.split('—')[0]?.trim() ?? ''
  return head.replace(/\.$/, '')
}

const isDark = computed(() => appearance.isDark.value)
</script>

<template>
  <div class="settings-pane" data-settings-section-body="appearance">
    <SettingsControlRow
      axis="mode"
      label="Mode"
      description="Window-wide, same as the layout quick control in the titlebar."
      :options="modes"
      :current="appearance.resolvedMode.value"
      @select="(value: string) => appearance.setMode(value as 'light' | 'dark')"
    />

    <h4 class="settings-pane__title">Theme</h4>
    <p class="settings-pane__hint">
      A theme is a preset over the same variables the Effects pane tweaks — accent, surfaces,
      shadows. Light/dark applies inside any theme.
    </p>

    <div class="theme-grid" data-settings-theme-grid>
      <button
        v-for="theme in appearance.themes.value"
        :key="String(theme.id)"
        type="button"
        class="theme-card"
        :class="{ 'theme-card--on': appearance.theme.value === theme.id }"
        :data-settings-theme="String(theme.id)"
        :data-settings-theme-on="appearance.theme.value === theme.id ? 'true' : 'false'"
        :title="theme.description"
        :aria-pressed="appearance.theme.value === theme.id"
        @click="appearance.setTheme(theme.id)"
      >
        <!-- The live preview: a themed subtree, not three painted hexes. -->
        <span
          class="theme-card__preview"
          :class="{ dark: isDark }"
          :data-theme="String(theme.id)"
          :data-settings-theme-preview="String(theme.id)"
        >
          <span class="theme-card__band theme-card__band--rail" />
          <span class="theme-card__band theme-card__band--stage" />
          <span class="theme-card__band theme-card__band--accent" />
        </span>
        <span class="theme-card__label">
          {{ theme.label }}
          <UIcon
            v-if="appearance.theme.value === theme.id"
            name="i-lucide-check"
            class="theme-card__check"
          />
          <span class="theme-card__note">{{ shortNote(theme.description) }}</span>
        </span>
      </button>
    </div>

    <!-- The mock gates this row on the active theme, and so does this: Flat's
         hi/lo is a SUB-axis, and `data-flat` is stamped only while Flat is
         active however the value is remembered. -->
    <SettingsControlRow
      v-if="appearance.theme.value === 'flat'"
      axis="flatColor"
      label="Flat color mode"
      description="High color leans on the accent; low color goes near-monochrome."
      :options="flatColors"
      :current="appearance.flatColor.value"
      @select="(value: string) => appearance.setFlatColor(value as 'hi' | 'lo')"
    />
  </div>
</template>

<style scoped>
/* `.setpane h4{margin:0 0 4px;font-size:13.5px;letter-spacing:-.1px}` */
.settings-pane__title {
  margin: 0 0 4px;
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.1px;
  color: var(--ds-text-primary);
}

/* `.setpane .shint{font-size:11.5px;color:#8e8e96;margin-bottom:14px;line-height:1.5}` */
.settings-pane__hint {
  margin: 0 0 14px;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--ds-text-label);
}

/* `.themegrid{display:grid;grid-template-columns:repeat(2,1fr);gap:11px;margin:6px 0 4px}` */
.theme-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 11px;
  margin: 6px 0 4px;
}

/* `.thcard{border:2px solid #d8d8de;border-radius:11px;overflow:hidden;
   background:#fff;text-align:left;padding:0}` */
.theme-card {
  overflow: hidden;
  padding: 0;
  border: 2px solid var(--ds-border);
  border-radius: var(--ds-radius-surface);
  background: var(--ds-bg-elevated);
  text-align: left;
  cursor: pointer;
}

/* `.thcard.on{border-color:var(--accent);
   box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 22%,transparent)}` —
   the ring weight is the wash-edge token rather than a fourth ratio. */
.theme-card--on {
  border-color: var(--ds-accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ds-accent) var(--ds-wash-edge), transparent);
}

/* `.thcard .thprev{height:64px;display:flex;align-items:stretch}` */
.theme-card__preview {
  display: flex;
  align-items: stretch;
  height: 64px;
}

.theme-card__band {
  display: block;
}

/* The mock's 1 / 2 / 1 band ratio. Each band paints the tier it stands for, so
   the swatch IS the theme rather than a picture of it. */
.theme-card__band--rail {
  flex: 1;
  background: var(--ds-bg-rail);
  border-right: 1px solid var(--ds-border);
}

.theme-card__band--stage {
  flex: 2;
  background: var(--ds-bg-stage);
  border-right: 1px solid var(--ds-border);
}

.theme-card__band--accent {
  flex: 1;
  background: var(--ds-icon-tile-bg);
}

/* `.thcard .thlb{display:flex;align-items:center;gap:7px;padding:7px 10px;
   font-size:12px;font-weight:650}` */
.theme-card__label {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 7px 10px;
  font-size: 12px;
  font-weight: 650;
  /* The name never wraps: at two cards per row "High contrast" broke onto a
     second line and made that card taller than its neighbour, which reads as a
     layout bug rather than as a longer label. The note beside it is the part
     that gives way. */
  white-space: nowrap;
  color: var(--ds-text-primary);
}

.theme-card__check {
  width: var(--ds-icon-sm);
  height: var(--ds-icon-sm);
  flex: 0 0 auto;
  color: var(--ds-accent-text);
}

/* `.thcard .thlb span{font-weight:400;color:#8e8e96;font-size:10.5px}` */
.theme-card__note {
  min-width: 0;
  margin-left: auto;
  overflow: hidden;
  font-size: 10.5px;
  font-weight: 400;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--ds-text-label);
}
</style>
