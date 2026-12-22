<script setup lang="ts">
// @experimental
/**
 * The body of an "Open in…" menu: a list of apps, plus whatever rows the host
 * wants above them, rendered as ONE `DsMenu` card.
 *
 * Menu body only — no trigger, no popover. Each caller keeps its own control
 * (a split Open + chevron, a 9.5px `Open ▾`, a hover-revealed icon button) and
 * drops this inside its `<template #content>`, because the trigger is where
 * those surfaces genuinely differ and the rows are where they do not.
 *
 * # Domain-free (§2b.8)
 *
 * Its data is `apps` and `leadingGroups`: a list of `{ id, name, isDefault }`
 * and some rows. Nothing here knows what is being opened. Its callers sit at
 * different layers, so it lives in the frame, a layer all of them can reach.
 *
 * # One card, two emits
 *
 * A leading row and an app are different events, not one keyspace with
 * prefixes: `@select` carries a leading row's own key, `@open` carries an app
 * id. Callers need not prefix their app keys to keep them apart, and a host
 * row can be called `open` without colliding with anything.
 *
 * Consumes: DsMenu, `--ds-text-muted`.
 */
import type { OpenInApp } from '../composables/useOpenIn'

/**
 * Structural mirror of DsMenu.vue's `DsMenuGroup` — typed locally rather than
 * imported, since app-frame takes no dependency on the ui package (the host
 * composes that layer in) and DsMenu's props accept the shape structurally.
 */
interface MenuGroup {
  label?: string
  items: Array<{ key: string; label: string; disabled?: boolean }>
}

const props = withDefaults(
  defineProps<{
    /** The apps to offer. Empty renders the "no apps" line, or nothing when
     * `leadingGroups` already has rows to draw. */
    apps: OpenInApp[]
    /** Rows above the apps — the caller's own verbs for this target. */
    leadingGroups?: MenuGroup[]
    /** Heading over the app rows. Omit for a bare group. */
    label?: string
    /** Still fetching: the whole card is the loading line. */
    loading?: boolean
    /** What to say when nothing can open this. */
    emptyText?: string
  }>(),
  { leadingGroups: () => [], emptyText: 'No apps available' },
)

const emit = defineEmits<{ select: [key: string]; open: [appId: string] }>()

/**
 * App keys are prefixed only INSIDE the card, so an app id and a leading
 * row's key cannot collide in DsMenu's own keyspace. The prefix never leaves
 * this component — {@link pick} strips it again.
 */
const APP = 'app:'

const groups = (): MenuGroup[] => {
  const apps = props.apps.map((app) => ({
    key: `${APP}${app.id}`,
    label: app.isDefault ? `${app.name} (default)` : app.name,
  }))
  return [
    ...props.leadingGroups,
    // Omitted rather than empty: an empty group renders as a bare divider.
    ...(apps.length > 0 ? [{ label: props.label, items: apps }] : []),
  ]
}

/** The default app's key, so DsMenu marks the row it would use. */
const selectedKey = (): string | undefined => {
  const fallback = props.apps.find((app) => app.isDefault)
  return fallback === undefined ? undefined : `${APP}${fallback.id}`
}

function pick(key: string): void {
  if (key.startsWith(APP)) emit('open', key.slice(APP.length))
  else emit('select', key)
}
</script>

<template>
  <!-- `data-open-in-menu` names which of the three states rendered, so a
       driver can wait for the rows rather than for a fixed pause. -->
  <p v-if="loading" data-open-in-menu="loading" class="px-3 py-2 text-xs text-(--ds-text-muted)">
    Loading…
  </p>
  <DsMenu
    v-else-if="groups().length > 0"
    data-open-in-menu="rows"
    :groups="groups()"
    :selected-key="selectedKey()"
    @select="pick($event)"
  />
  <p v-else data-open-in-menu="empty" class="px-3 py-2 text-xs text-(--ds-text-muted)">
    {{ emptyText }}
  </p>
</template>
