<script setup lang="ts">
// @experimental
/**
 * Settings ▸ Icons — the mock's `setSec === 'icons'` pane (`m7`–`m9`).
 *
 * One control (the rendering) and three specimen rows drawn at the live
 * `--ds-icon-sm` / `--ds-icon-md` / `--ds-icon-lg` tokens, the 3-step scale the
 * mock's hint names.
 *
 * Unavailable renderings stay on screen, disabled and with their note, because
 * hiding them would show a one-value axis and no reason.
 * Why they are unavailable, and how a host enables one, is on `DsIconRendering`
 * in packages/ts/ui/app/composables/useAppearance.ts.
 */
const appearance = useAppearance()

const iconOptions = computed(() =>
  appearance.iconRenderings.value.map((rendering) => ({
    value: String(rendering.id),
    label: rendering.label,
    disabled: !rendering.available,
    note: rendering.available ? rendering.description : rendering.unavailableNote,
  })),
)

/** The parked entries, listed under the control so the reason is readable, not only hoverable. */
const unavailable = computed(() => appearance.iconRenderings.value.filter((r) => !r.available))

/** The mock's three specimen rows, at the three scale steps. */
const specimens = [
  {
    size: 'md',
    caption: '16px · tabs & buttons',
    token: '--ds-icon-md',
    names: [
      'i-lucide-folder',
      'i-lucide-file',
      'i-lucide-search',
      'i-lucide-layout-dashboard',
      'i-lucide-brush',
      'i-lucide-shield',
      'i-lucide-copy',
      'i-lucide-image',
      'i-lucide-archive',
      'i-lucide-square-check',
    ],
  },
  {
    size: 'sm',
    caption: '13px · dense chrome',
    token: '--ds-icon-sm',
    names: [
      'i-lucide-settings',
      'i-lucide-clock',
      'i-lucide-zap',
      'i-lucide-link',
      'i-lucide-layers',
      'i-lucide-trending-up',
      'i-lucide-pin',
      'i-lucide-crosshair',
      'i-lucide-sun',
      'i-lucide-moon',
    ],
  },
  {
    size: 'lg',
    caption: '22px · dock & hero',
    token: '--ds-icon-lg',
    names: [
      'i-lucide-wrench',
      'i-lucide-sparkles',
      'i-lucide-gem',
      'i-lucide-smile',
      'i-lucide-newspaper',
      'i-lucide-git-graph',
    ],
  },
] as const
</script>

<template>
  <div class="settings-pane" data-settings-section-body="icons">
    <h4 class="settings-pane__title">Icon style</h4>
    <p class="settings-pane__hint">
      One geometry, three renderings — every icon in the shell redraws from the same 24×24 source.
      Sizes are snapped to a 3-step scale: 13px dense chrome, 16px tabs &amp; buttons, 22px+ dock.
    </p>

    <SettingsControlRow
      axis="icons"
      label="Style"
      description="Outline strokes · solid fills · duotone soft fill + stroke."
      :options="iconOptions"
      :current="String(appearance.icons.value)"
      @select="(value: string) => appearance.setIcons(value)"
    />

    <p
      v-for="rendering in unavailable"
      :key="String(rendering.id)"
      class="icon-note"
      :data-settings-icon-unavailable="String(rendering.id)"
    >
      <UIcon name="i-lucide-info" class="icon-note__glyph" />
      <span>
        <b>{{ rendering.label }}</b>
        — {{ rendering.unavailableNote }}
      </span>
    </p>

    <!-- `.icodemo` — one specimen strip per scale step. -->
    <div
      v-for="row in specimens"
      :key="row.size"
      class="icon-demo"
      :data-settings-icon-demo="row.size"
    >
      <span class="icon-demo__cap">{{ row.caption }}</span>
      <span class="icon-demo__set">
        <UIcon
          v-for="name in row.names"
          :key="name"
          :name="name"
          class="icon-demo__icon"
          :style="{ width: `var(${row.token})`, height: `var(${row.token})` }"
        />
      </span>
    </div>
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

.icon-note {
  display: flex;
  gap: 6px;
  margin: 10px 0 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--ds-text-muted);
}

.icon-note__glyph {
  width: var(--ds-icon-sm);
  height: var(--ds-icon-sm);
  flex: 0 0 auto;
  margin-top: 1px;
}

.icon-note b {
  font-weight: 600;
  color: var(--ds-text-secondary);
}

/* `.icodemo{display:flex;gap:14px;align-items:center;padding:12px 14px;
   background:#fff;border:1px solid #e3e3e8;border-radius:10px;margin-top:10px;
   flex-wrap:wrap}` */
.icon-demo {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
  margin-top: 10px;
  padding: 12px 14px;
  border: 1px solid var(--ds-border-subtle);
  border-radius: var(--ds-radius-surface);
  background: var(--ds-bg-elevated);
}

/* `.icodemo .cap{font-size:9.5px;color:#9a9aa2;letter-spacing:.6px;
   text-transform:uppercase;font-weight:700;margin-right:2px}` */
.icon-demo__cap {
  margin-right: 2px;
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.6px;
  text-transform: uppercase;
  color: var(--ds-text-dim);
}

/* `.icodemo .set{display:flex;gap:9px;align-items:center;color:#3c3c42}` */
.icon-demo__set {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 9px;
  color: var(--ds-text-secondary);
}

.icon-demo__icon {
  flex: 0 0 auto;
}
</style>
