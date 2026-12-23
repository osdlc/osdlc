<script setup lang="ts">
// @experimental
// Recursive row renderer for one tree of `DsPathChangeNode`s. It is the
// renderer `DsPathChange` uses for its before and after columns, and it is
// supported on its own for any list of changed paths. `side` picks the changed
// treatment: an added wash on `after`, a removed (struck-through) wash on `before`. On
// `after`, a node with `modified: true` reads as changed in place (warning wash,
// "modified" for assistive tech) rather than added. Roots are rendered as `<li>`,
// so the caller wraps them in a `<ul>`.
import type { DsPathChangeNode } from './DsPathChange.vue'

defineProps<{
  node: DsPathChangeNode
  side: 'before' | 'after'
}>()
</script>

<template>
  <li>
    <div
      class="flex items-center gap-1.5 rounded-(--ds-radius-xs) px-1 py-0.5"
      :class="
        node.changed
          ? side === 'before'
            ? 'bg-(--ds-status-error-wash) text-(--ds-status-error-ink) line-through decoration-1'
            : node.modified
              ? 'bg-(--ds-status-warning-wash) text-(--ds-status-warning-ink)'
              : 'bg-(--ds-status-success-wash) text-(--ds-status-success-ink)'
          : 'text-(--ds-text-secondary)'
      "
    >
      <UIcon
        :name="node.isFile ? 'i-lucide-file-text' : 'i-lucide-folder'"
        class="size-3.5 shrink-0"
        :class="node.changed ? '' : 'text-(--ds-text-muted)'"
      />
      <span class="min-w-0 flex-1 truncate">{{ node.label }}</span>
      <span v-if="node.changed" class="sr-only">
        {{ side === 'before' ? 'removed' : node.modified ? 'modified' : 'added' }}
      </span>
    </div>
    <ul
      v-if="node.children && node.children.length > 0"
      class="m-0 mt-0.5 ml-2.5 flex list-none flex-col gap-0.5 border-l border-(--ds-border-subtle) p-0 pl-2.5"
    >
      <DsPathChangeTree
        v-for="child in node.children"
        :key="child.key"
        :node="child"
        :side="side"
      />
    </ul>
  </li>
</template>
