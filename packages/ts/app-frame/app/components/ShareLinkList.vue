<script setup lang="ts">
// @experimental
/** Share URLs, each with its QR code and a Copy button. Copying is the parent's. */
defineProps<{
  /** Which list this is (`read`, `full`, `admin`), so test ids differ across lists. */
  group: string
  urls: readonly string[]
  /** Pre-rendered QR SVG by URL; a URL with no entry shows no code. */
  qr: Record<string, string>
  /** The URL just copied, for the button's confirmation. */
  copied: string | null
}>()

defineEmits<{ copy: [url: string] }>()
</script>

<template>
  <div class="flex flex-col gap-3 px-4 py-3">
    <div v-for="(url, index) in urls" :key="url" class="flex items-start gap-3" data-wa-share>
      <!-- Library-generated SVG, never user input. -->
      <div v-if="qr[url]" class="size-24 shrink-0 bg-white p-1" data-wa-qr v-html="qr[url]" />
      <div class="min-w-0 flex-1">
        <code class="block break-all text-xs text-(--ds-text-primary)" data-wa-url>
          {{ url }}
        </code>
        <DsButton
          size="xs"
          class="mt-1"
          :data-testid="`wa-copy-${group}-${index}`"
          @click="$emit('copy', url)"
        >
          {{ copied === url ? 'Copied' : 'Copy' }}
        </DsButton>
      </div>
    </div>
  </div>
</template>
