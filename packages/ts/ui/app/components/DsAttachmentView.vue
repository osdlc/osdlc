<script setup lang="ts">
// @experimental
// `DsAttachmentView` — one attachment drawn by its kind: an `<img>`, the
// browser's own PDF viewer in an `<iframe>`, a `<video>` or an `<audio>`.
// Show a PDF, video or audio file with it; for an image that needs zoom or
// pan, use `DsImageViewer` instead.
//
// It fetches nothing: the host hands it a loadable URL, usually a `blob:`
// URL it made from the file's bytes. Safe to frame a PDF only when the
// blob's type is the PDF mime type for the file, so the browser renders it
// as a PDF and never as markup.
//
// One root element, so a host's `class` and `data-*` land on the media
// itself. `error` fires when the browser cannot decode an image, video or
// audio file, so the host can show something else. The PDF `<iframe>` never
// emits it.
//
// Consumes: `--ds-border`, `--ds-radius-sm`.
defineProps<{
  kind: 'image' | 'pdf' | 'video' | 'audio'
  /** A loadable URL for the bytes, usually `blob:`. */
  src: string
  /** The file's name: the image's alt text and the frame's title. */
  name: string
}>()
const emit = defineEmits<{ error: [] }>()
</script>

<template>
  <img
    v-if="kind === 'image'"
    :src="src"
    :alt="name"
    data-ds-attachment="image"
    class="max-w-full self-start rounded-(--ds-radius-sm) border border-(--ds-border)"
    @error="emit('error')"
  />
  <iframe
    v-else-if="kind === 'pdf'"
    :src="src"
    :title="name"
    data-ds-attachment="pdf"
    class="min-h-0 w-full flex-1 rounded-(--ds-radius-sm) border border-(--ds-border)"
  />
  <video
    v-else-if="kind === 'video'"
    :src="src"
    controls
    :aria-label="name"
    data-ds-attachment="video"
    class="max-h-full max-w-full self-start rounded-(--ds-radius-sm) border border-(--ds-border)"
    @error="emit('error')"
  />
  <audio
    v-else
    :src="src"
    controls
    :aria-label="name"
    data-ds-attachment="audio"
    class="w-full max-w-xl self-start"
    @error="emit('error')"
  />
</template>
