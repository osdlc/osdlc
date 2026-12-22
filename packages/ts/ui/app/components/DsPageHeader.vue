<script setup lang="ts">
// `DsPageHeader` — the page-title header for experience pages. Replaces
// the `shell.css` bridge's `.page-head` block (emoji `<h1>` + `.muted`
// tagline): optional `UIcon` +
// `<h1>` title on one row, right-aligned `#actions` slot, optional
// subtitle line below. Callers pass literal `i-lucide-*` names for
// `icon` — matching the experience's registered icon. Exactly one per
// page, at the top of `DsPage`. Do NOT use for panel/section headings —
// those are plain token `<h2>` sections (design-system.md §9).
// Three affordances beyond plain text: the `#title` slot replaces the `<h1>`'s
// own text content in place of the `title` prop, which stays the fallback —
// for the rare page whose identity is itself a control (a switcher between
// several of something, opened from the title rather than a second element
// beside it); the `#subtitle` slot renders rich markup (inline
// `<code>`/`<strong>`) in place of the `subtitle` prop, which stays the
// fallback; `mono` renders the `<h1>` in the mono face for machine-identifier
// titles (slugs, filenames — e.g. the sites detail page). Consumes:
// tokens.css `--ds-*` (text hierarchy) only.
withDefaults(
  defineProps<{
    icon?: string
    title: string
    subtitle?: string
    /** Renders the title in the mono face — for machine identifiers (slugs, filenames). */
    mono?: boolean
  }>(),
  { icon: undefined, subtitle: undefined, mono: false },
)
</script>

<template>
  <header class="flex flex-col gap-1">
    <div class="flex items-center gap-2.5">
      <UIcon v-if="icon" :name="icon" class="size-5 text-(--ds-text-secondary)" />
      <h1 class="m-0 text-xl font-semibold text-(--ds-text-primary)" :class="{ 'font-mono': mono }">
        <slot name="title">{{ title }}</slot>
      </h1>
      <div v-if="$slots.actions" class="ml-auto flex items-center gap-2">
        <slot name="actions" />
      </div>
    </div>
    <p v-if="subtitle || $slots.subtitle" class="m-0 text-sm text-(--ds-text-secondary)">
      <slot name="subtitle">{{ subtitle }}</slot>
    </p>
  </header>
</template>
