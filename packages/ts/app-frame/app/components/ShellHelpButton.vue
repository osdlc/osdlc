<script setup lang="ts">
// @experimental
/**
 * The info button: opens the manual, optionally at a named page.
 *
 * What a feature's author writes beside the feature —
 * `<ShellHelpButton doc="agent-pants/vault-layout" />` — so that "what is this
 * screen for" is answered from the screen rather than from a menu the reader
 * has to think to look in.
 *
 * It pushes `/help` like every other entry point and decides nothing about
 * presentation: the surface middleware turns that into a window on the desktop
 * and a modal in a browser, from one registration. Opening a container directly
 * here would make this the one entry point that behaved differently.
 *
 * A `doc` naming a page that no installed experience contributes still opens
 * the manual, landing on its first page. A product that dropped the
 * documenting experience gets a button that is merely unhelpful, never broken.
 */
const props = withDefaults(
  defineProps<{
    /** Page address, `<module>/<id>`. Absent opens the manual's first page. */
    doc?: string
    /** Accessible label. */
    label?: string
    size?: 'xs' | 'sm' | 'md'
    /**
     * How loud the button is. `ghost` suits a button beside a heading or in a
     * card header, where the default's border competes with the content.
     */
    intent?: 'neutral' | 'ghost'
  }>(),
  { doc: undefined, label: 'Open the manual', size: 'sm', intent: 'neutral' },
)

const router = useRouter()

function open() {
  void router.push({ path: '/help', ...(props.doc ? { query: { doc: props.doc } } : {}) })
}
</script>

<template>
  <DsIconButton
    icon="i-lucide-info"
    :intent="intent"
    :size="size"
    :ariaLabel="label"
    @click="open"
  />
</template>
