<script setup lang="ts">
// `DsPropertyProblem` — why a property did not save, under the open edit or
// the row whose at-rest widget committed.
// A conflict carries Reload. The icon differs by kind, so the kind never
// rests on colour alone. Styles (`.dpe-problem`) live in `DsPropertyEditor`.
defineProps<{ problem: { kind: 'conflict' | 'error'; text: string } }>()
const emit = defineEmits<{ reload: [] }>()
</script>

<template>
  <p
    role="alert"
    class="dpe-problem"
    :class="`dpe-problem--${problem.kind}`"
    :data-property-problem="problem.kind"
  >
    <UIcon
      :name="problem.kind === 'conflict' ? 'i-lucide-git-compare' : 'i-lucide-circle-alert'"
      class="dpe-problem__icon"
    />
    <span>{{ problem.text }}</span>
    <button
      v-if="problem.kind === 'conflict'"
      type="button"
      class="dpe-btn"
      data-property-reload
      @click="emit('reload')"
    >
      Reload
    </button>
  </p>
</template>
