<script setup lang="ts">
// @experimental
// `DsMediaFrame` — a fixed-ratio hairline box for one piece of media: a
// video thumbnail, an embedded player, a diagram. It supplies the shape
// (ratio, border, radius, clipping) and the stage behind it; the default
// slot supplies the `<img>`, `<video>` or `<iframe>`, and `#overlay` sits
// on top for a play badge or a caption strip.
//
// It fetches nothing, plays nothing and knows no provider. A component
// that picks between an embed and a thumbnail (a video component)
// composes this and keeps that decision.
//
// Do NOT use as a general card (`DsCard`) or to frame text — the ratio is
// the point, and text in a fixed-ratio box either clips or leaves a hole.
//
// Direct children of the media slot are stretched to fill the frame
// (`*:size-full`), so an `<img>` needs no sizing class of its own.
//
// Consumes: `--ds-bg-stage`, `--ds-border`, `--ds-radius-surface`.
withDefaults(
  defineProps<{
    /** Any CSS `aspect-ratio` value. */
    ratio?: string | number
    /** Nothing to show: the `#empty` slot renders centred instead. */
    empty?: boolean
  }>(),
  { ratio: '16 / 9', empty: false },
)
</script>

<template>
  <div
    class="relative w-full overflow-hidden rounded-(--ds-radius-surface) border border-(--ds-border) bg-(--ds-bg-stage)"
    :style="{ aspectRatio: ratio }"
  >
    <div v-if="empty" class="absolute inset-0 flex items-center justify-center">
      <slot name="empty" />
    </div>
    <template v-else>
      <div class="absolute inset-0 *:size-full *:border-0 *:object-cover">
        <slot />
      </div>
      <div v-if="$slots.overlay" class="absolute inset-0">
        <slot name="overlay" />
      </div>
    </template>
  </div>
</template>
