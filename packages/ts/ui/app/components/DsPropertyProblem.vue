<script setup lang="ts">
// @experimental
// `DsPropertyProblem` — why a property did not save, under the open edit or
// the row whose at-rest widget committed.
// A conflict carries Reload. The icon differs by kind, so the kind never
// rests on colour alone. Styles (`.ds-pe-problem`) live in `DsPropertyEditor`.
defineProps<{ problem: { kind: 'conflict' | 'error'; text: string } }>()
const emit = defineEmits<{ reload: [] }>()
</script>

<template>
  <p
    role="alert"
    class="ds-pe-problem"
    :class="`ds-pe-problem--${problem.kind}`"
    :data-property-problem="problem.kind"
  >
    <UIcon
      :name="problem.kind === 'conflict' ? 'i-lucide-git-compare' : 'i-lucide-circle-alert'"
      class="ds-pe-problem__icon"
    />
    <span>{{ problem.text }}</span>
    <button
      v-if="problem.kind === 'conflict'"
      type="button"
      class="ds-pe-btn"
      data-property-reload
      @click="emit('reload')"
    >
      Reload
    </button>
  </p>
</template>
