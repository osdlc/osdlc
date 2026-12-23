<script setup lang="ts">
// @experimental
/**
 * One Settings row — the mock's `.setrow` + `.tgroup` (`m7`–`m9`).
 *
 * Label and description on the left, a segmented control on the right. Every
 * segmented control in the Appearance, Effects and Icons sections is one of
 * these, so the markup and the `on` rule live in one place.
 *
 * The control owns no state at all. `current` is read on every render and
 * `select` is called on every click, so the row cannot hold a value that
 * disagrees with the store — the ◫ quick control and this row must move one
 * store, not two copies of it.
 *
 * An option can be `disabled` with a `note`, for a value that exists but cannot
 * be chosen; `SettingsIconsSection.vue` says why such values are shown rather
 * than hidden.
 *
 * @experimental
 */
export interface SettingsRowOption {
  value: string
  label: string
  /** Optional leading icon name (any name the host's icon set resolves). */
  icon?: string
  /** Render the option, refuse the click. */
  disabled?: boolean
  /** Tooltip — the reason, on a disabled option. */
  note?: string
}

const props = withDefaults(
  defineProps<{
    /** Row label — the mock's `.sl b`. */
    label: string
    /** Secondary line under it — the mock's `.sl span`. */
    description?: string
    options: SettingsRowOption[]
    /** The value currently in effect. Read, never cached. */
    current: string
    /**
     * `data-settings-row` hook. Also the axis name a spec drives, so it is
     * required rather than derived from the label.
     */
    axis: string
  }>(),
  { description: undefined },
)

const emit = defineEmits<{ (e: 'select', value: string): void }>()

function onSelect(option: SettingsRowOption) {
  if (option.disabled) return
  emit('select', option.value)
}

const rowOptions = computed(() => props.options)
</script>

<template>
  <div class="settings-row" :data-settings-row="axis">
    <div class="settings-row__label">
      <b>{{ label }}</b>
      <span v-if="description">{{ description }}</span>
    </div>
    <div class="settings-row__group" role="group" :aria-label="label">
      <button
        v-for="option in rowOptions"
        :key="option.value"
        type="button"
        class="settings-row__seg"
        :class="{
          'settings-row__seg--on': option.value === current,
          'settings-row__seg--off': option.disabled,
        }"
        :data-settings-option="option.value"
        :data-settings-option-on="option.value === current ? 'true' : 'false'"
        :data-settings-option-disabled="option.disabled ? 'true' : 'false'"
        :aria-pressed="option.value === current"
        :aria-disabled="option.disabled ? 'true' : undefined"
        :title="option.note ?? option.label"
        @click="onSelect(option)"
      >
        <UIcon v-if="option.icon" :name="option.icon" class="settings-row__seg-icon" />
        {{ option.label }}
      </button>
    </div>
  </div>
</template>

<style scoped>
/* `.setrow{display:flex;align-items:center;gap:12px;padding:10px 0;
   border-bottom:1px solid #00000010}` — the hairline is the ink-derived token,
   so the mock's `#00000010` light / `#ffffff10` dark pair is one declaration. */
.settings-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--ds-hairline);
}

.settings-row:last-child {
  border-bottom: 0;
}

/* `.setrow .sl{flex:1;min-width:0}` + `.sl b{font-size:12.5px;display:block}`
   + `.sl span{font-size:11px;color:#8e8e96}` */
.settings-row__label {
  flex: 1;
  min-width: 0;
}

.settings-row__label b {
  display: block;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ds-text-primary);
}

.settings-row__label span {
  display: block;
  margin-top: 2px;
  font-size: 11px;
  line-height: 1.45;
  color: var(--ds-text-label);
}

/* `.tgroup{display:flex;gap:1px;background:#e5e5ea;border:1px solid #cfcfd6;
   border-radius:8px;padding:1.5px}` — same construction the ◫ flyout uses, so
   a segmented control reads identically in the quick menu and in Settings. */
.settings-row__group {
  display: flex;
  flex: 0 0 auto;
  gap: 1px;
  padding: 1.5px;
  border: 1px solid var(--ds-border-control);
  border-radius: var(--ds-radius-group);
  background: var(--ds-bg-chip);
}

/* `.tgroup .tbtn{height:25px;border-radius:6px;border:0;background:transparent}` */
.settings-row__seg {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 25px;
  min-width: 30px;
  padding: 0 9px;
  border: 0;
  border-radius: var(--ds-radius-control);
  background: transparent;
  color: var(--ds-text-secondary);
  font: inherit;
  font-size: 11px;
  white-space: nowrap;
  cursor: pointer;
}

.settings-row__seg:hover {
  color: var(--ds-text-primary);
}

/* `.tgroup .tbtn.on{background:#fff;color:var(--fg);box-shadow:0 .5px 2px #00000022}` */
.settings-row__seg--on {
  background: var(--ds-bg-elevated);
  color: var(--ds-text-primary);
  font-weight: 550;
  box-shadow: var(--ds-shadow-control);
}

/* An option that exists and cannot be chosen. Dimmed rather than removed —
   see the component header. */
.settings-row__seg--off,
.settings-row__seg--off:hover {
  color: var(--ds-text-dim);
  cursor: not-allowed;
}

.settings-row__seg-icon {
  width: var(--ds-icon-sm);
  height: var(--ds-icon-sm);
  flex: 0 0 auto;
}
</style>
