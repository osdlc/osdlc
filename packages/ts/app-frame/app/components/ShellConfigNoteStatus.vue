<script setup lang="ts">
// @experimental
// Save-outcome strip for a config-note editor (the ShellConfigNoteForm
// sibling): an etag conflict offers a reload, validation errors mean the
// write was rejected and nothing hit disk, a successful save flashes
// "Saved." — plus the advisory line a contract-less path gets on a
// successful write.
//
// `errors` is typed structurally rather than importing a host package:
// the frame stays domain-free, and every transport's validation issue is
// a `{ path, message }` pair.
defineProps<{
  conflict: boolean
  errors: { path: string; message: string }[]
  saved: boolean
  advisory?: string | null
}>()

const emit = defineEmits<{ reload: [] }>()
</script>

<template>
  <div v-if="conflict" class="note-conflict">
    <p>
      The note changed on disk since it was read (someone edited it in Obsidian?). Reload to pick up
      the new version, then re-apply your change.
    </p>
    <UButton size="xs" color="warning" variant="soft" label="Reload note" @click="emit('reload')" />
  </div>
  <ul v-else-if="errors.length" class="note-issues">
    <li v-for="issue in errors" :key="issue.path + issue.message">
      <code v-if="issue.path">{{ issue.path }}</code>
      {{ issue.message }}
    </li>
  </ul>
  <template v-else>
    <p v-if="saved" class="note-saved">Saved.</p>
    <p v-if="advisory" class="note-advisory">{{ advisory }}</p>
  </template>
</template>

<style scoped>
.note-conflict {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  border: 1px solid var(--ds-status-warning);
  border-radius: 8px;
  padding: 10px 12px;
  font-size: 12.5px;
}
.note-conflict p {
  margin: 0;
  color: var(--ds-status-warning-ink);
}
.note-issues {
  margin: 0;
  padding-left: 18px;
  font-size: 12.5px;
  color: var(--ds-status-error-ink);
}
.note-saved {
  margin: 0;
  font-size: 12.5px;
  color: var(--ds-status-success-ink);
}
.note-advisory {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--ds-text-secondary);
}
</style>
