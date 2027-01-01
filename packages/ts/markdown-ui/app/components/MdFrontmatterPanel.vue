<script setup lang="ts">
// @experimental
// `MdFrontmatterPanel` — a read-only "Properties (n)" disclosure over a
// note's frontmatter YAML. Kind inference is `mdFrontmatter.ts`.
// No editing, wikilink resolution, or daily-note links — they need a vault;
// a host wanting them replaces the body via the default slot.
import { computed, ref } from 'vue'
import { mdFrontmatterRows, type MdFrontmatterRow } from '../utils/mdFrontmatter'

const props = withDefaults(
  defineProps<{
    /** Raw frontmatter YAML, without the `---` fences. */
    frontmatter?: string
    /** Start expanded. */
    defaultOpen?: boolean
  }>(),
  { frontmatter: '', defaultOpen: false },
)

const open = ref(props.defaultOpen)
const rows = computed(() => mdFrontmatterRows(props.frontmatter))

/** Read-only text for one row — the notes panel's own fallbacks, links dropped. */
function display(row: MdFrontmatterRow): string {
  if (row.kind === 'list') return (row.value as string[]).join(', ')
  if (row.kind === 'json') return JSON.stringify(row.value)
  return String(row.value ?? '—')
}
</script>

<template>
  <section class="text-xs" data-testid="md-frontmatter-panel">
    <button
      type="button"
      class="flex items-center gap-1 text-(--ds-text-secondary) hover:text-(--ds-text-primary) pointer-coarse:min-h-11"
      :aria-expanded="open"
      @click="open = !open"
    >
      <UIcon
        name="i-lucide-chevron-right"
        class="size-3 transition-transform"
        :class="open ? 'rotate-90' : ''"
      />
      Properties
      <span class="text-(--ds-text-muted)">({{ rows.length }})</span>
    </button>

    <div
      v-if="open"
      class="mt-1.5 rounded-(--ds-radius-sm) border border-(--ds-border) bg-(--ds-bg-surface) px-3 py-2"
    >
      <slot :rows="rows">
        <p v-if="rows.length === 0" class="m-0 py-1 text-(--ds-text-muted)">
          This note has no properties.
        </p>
        <div v-else class="flex flex-col gap-1">
          <div
            v-for="row in rows"
            :key="row.key"
            class="grid grid-cols-[minmax(80px,auto)_1fr] items-baseline gap-x-3"
            :data-property="row.key"
            :data-kind="row.kind"
          >
            <span class="truncate font-medium text-(--ds-text-secondary)">{{ row.key }}</span>
            <span
              class="min-w-0 break-words"
              :class="
                row.kind === 'json' ? 'truncate text-(--ds-text-muted)' : 'text-(--ds-text-primary)'
              "
            >
              {{ display(row) }}
            </span>
          </div>
        </div>
      </slot>
    </div>
  </section>
</template>
