<script setup lang="ts">
// @experimental
/**
 * The focus band — the whole focus stereotype in one component.
 *
 * The mocks made focus a *stereotype* rather than a feature: one visual
 * language everywhere, whatever surface entered it. Enter with `⌖` (or a
 * double-click on the item's representation), and you get a hue-tinted band
 * across the chrome, a hue edge on the shell body, and `esc` to leave. This
 * component is all three, so a host cannot ship half of it:
 *
 *   1. it RENDERS the band, tinted with the item's own hue;
 *   2. it publishes that hue to the layout through `useChromeTint()`, which is
 *      what puts the tint on the chrome around it;
 *   3. it owns `esc`, so exiting is the same gesture in every host.
 *
 * It renders NOTHING when `item` is null, so a host mounts it unconditionally
 * and lets its own state decide. Everything domain-shaped — the path line, the
 * extra note, what "exit" restores — arrives through slots and the `exit`
 * event: the frame says *scope item*, never a domain noun (§2b.8).
 *
 * This component does NOT know how to restore what focus displaced; it emits
 * `exit` and the host's own store puts the previous scope back, byte for byte.
 */
import { computed, onBeforeUnmount, onMounted, watch } from 'vue'
import { type ScopeItem } from '../composables/useScopeSelection'
import { useChromeTint } from '../composables/useChromeTint'
import { scopeItemHueStyle } from '../utils/scopeItems'

const props = withDefaults(
  defineProps<{
    /** The focused item, or `null` — the band is absent when there is none. */
    item?: ScopeItem | null
    /** The uppercase tag at the trailing edge. Domain wording lives here. */
    hint?: string
    /** Label on the built-in exit button. */
    exitLabel?: string
    /** Publish the item's hue to the surrounding chrome. */
    tintChrome?: boolean
    /** Leave on `esc`. Off for a host that owns the key itself. */
    exitOnEscape?: boolean
    label?: string
  }>(),
  {
    item: null,
    hint: 'focused',
    exitLabel: 'Exit focus',
    tintChrome: true,
    exitOnEscape: true,
    label: 'Focused scope item',
  },
)

const emit = defineEmits<{ (e: 'exit'): void }>()

const active = computed(() => props.item !== null)
const hueStyle = computed(() => (props.item ? scopeItemHueStyle(props.item) : undefined))

// ── The chrome tint (2).
const tint = useChromeTint()
watch(
  () => (props.tintChrome && props.item ? { hue: props.item.hue } : null),
  (next) => {
    tint.value = next
  },
  { immediate: true, deep: true },
)
// A host that unmounts the band while focused must not leave the shell tinted.
onBeforeUnmount(() => {
  tint.value = null
})

// ── `esc` (3).
//
// A window listener rather than a command registration: focus is a MODE, and
// `esc` while in it must work wherever the pointer is, including over chrome
// that registers no commands. It yields to anything more specific — a handler
// that already called `preventDefault`, an open dialog (the palette, a modal:
// `esc` there closes the dialog, and exiting focus underneath it would be two
// things happening to one keystroke), and text entry.
//
// "Is the user typing?" is `chords.ts`'s question, and it answers it for the
// chord dispatcher already. Two answers to it is one too many.
function onKeydown(event: KeyboardEvent) {
  if (!props.exitOnEscape || !active.value) return
  if (event.key !== 'Escape' || event.defaultPrevented) return
  if (isEditableTarget(event.target)) return
  if (document.querySelector('[role="dialog"], dialog[open]')) return
  event.preventDefault()
  emit('exit')
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div
    v-if="item"
    class="focus-band"
    :style="hueStyle"
    data-scope-focus-band
    :data-scope-item="item.id"
    role="region"
    :aria-label="label"
  >
    <!-- LEAD — the mock's filled ⌖ disc. A host swaps in its own mark. -->
    <slot name="lead" :item="item">
      <span class="focus-band__mark" aria-hidden="true">⌖</span>
    </slot>

    <b class="focus-band__label">{{ item.label }}</b>

    <span v-if="$slots.subtitle" class="focus-band__subtitle">
      <slot name="subtitle" :item="item" />
    </span>
    <span v-if="$slots.extra" class="focus-band__extra">
      <slot name="extra" :item="item" />
    </span>

    <span class="focus-band__spacer" />

    <span class="focus-band__hint">{{ hint }}</span>

    <slot name="actions" :item="item" :exit="() => emit('exit')">
      <button type="button" class="focus-band__exit" data-scope-focus-exit @click="emit('exit')">
        {{ exitLabel }}
        <kbd v-if="exitOnEscape" class="focus-band__kbd">esc</kbd>
      </button>
    </slot>
  </div>
</template>

<style scoped>
/* Geometry from `m9-collapse.html`'s `.focusband`; every colour is a token or
   a mix off the item's own hue, so the band follows theme, mode and density.
   The mock mixes toward `#fff`; here the wash is mixed toward the surface
   token, which is the same thing in light mode and the right thing in dark.

   The two gradient stops and the hairline read `--ds-vault-wash-strength`,
   `--ds-vault-wash-strength-soft` and `--ds-vault-edge-strength` rather than
   restating 13/7/30%. `ShellTitlebar.vue`'s window tint reads the same wash and
   edge tokens, so the two surfaces cannot drift, and the dark values come from
   one declaration in the token layer. */
.focus-band {
  display: flex;
  align-items: center;
  gap: 9px;
  flex: 0 0 auto;
  padding: 5px 12px;
  font-size: 12px;
  color: var(--ds-text-primary);
  background: linear-gradient(
    color-mix(in srgb, var(--ds-vault-color) var(--ds-vault-wash-strength), var(--ds-bg-surface)),
    color-mix(
      in srgb,
      var(--ds-vault-color) var(--ds-vault-wash-strength-soft),
      var(--ds-bg-surface)
    )
  );
  border-bottom: 1px solid
    color-mix(in srgb, var(--ds-vault-color) var(--ds-vault-edge-strength), var(--ds-border));
}

/* `.focusband .fx` — a filled disc in the item's hue. */
.focus-band__mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 17px;
  height: 17px;
  flex: 0 0 auto;
  border-radius: var(--ds-radius-pill);
  background: var(--ds-vault-color);
  color: var(--ds-vault-fg);
  font-size: 11px;
  line-height: 1;
}

.focus-band__label {
  font-weight: 650;
  white-space: nowrap;
}

/* `.focusband .path` — the mock's mono path line, lowest text tier. */
.focus-band__subtitle {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--ds-font-mono);
  font-size: 10.5px;
  color: var(--ds-text-dim);
}
.focus-band__extra {
  font-size: 11px;
  color: var(--ds-text-secondary);
  white-space: nowrap;
}

.focus-band__spacer {
  flex: 1 1 auto;
}

/* `.focusband .hint` — 75% of the hue over ink, so it reads as the hue's own
   voice rather than as body text. */
.focus-band__hint {
  flex: 0 0 auto;
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.9px;
  text-transform: uppercase;
  color: color-mix(in srgb, var(--ds-vault-color) 75%, var(--ds-text-primary));
}

.focus-band__exit {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 0 auto;
  padding: 2px 8px;
  border: 1px solid var(--ds-border-control);
  border-radius: var(--ds-radius-control);
  background: var(--ds-bg-control);
  color: var(--ds-text-secondary);
  font-size: 11px;
  cursor: pointer;
}
.focus-band__exit:hover {
  background: var(--ds-bg-hover);
  color: var(--ds-text-primary);
}
.focus-band__exit:focus-visible {
  outline: var(--ds-focus-ring-width) solid var(--ds-focus-ring-color);
  outline-offset: 1px;
}
.focus-band__kbd {
  font-family: var(--ds-font-mono);
  font-size: 9.5px;
  color: var(--ds-text-dim);
}
</style>
