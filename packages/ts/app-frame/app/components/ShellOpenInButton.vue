<script setup lang="ts">
// @experimental
/**
 * An icon button that opens an "Open in" menu for one address: a path inside
 * a scope item. Renders nothing when the host registered no provider
 * (`useOpenIn`'s "absence is the default").
 *
 * The popover content is raised to `z-30`: Nuxt UI's popover sets no z-index,
 * so without one it renders behind a `sticky z-10` toolbar (the notes
 * editor's) even though the portal comes later in the DOM.
 *
 * Consumes: UPopover, DsIconButton, ShellOpenInMenu, useDsToast.
 */
import { useOpenInAvailable, useOpenInMenu } from '../composables/useOpenIn'

const props = withDefaults(
  defineProps<{
    scopeItem: string | null
    path: string | null
    /** Accessible label and tooltip. */
    label: string
    size?: 'xs' | 'sm'
    testId?: string
  }>(),
  { size: 'xs', testId: undefined },
)

const available = useOpenInAvailable()
const menu = useOpenInMenu()
const { isOpen, apps, loading } = menu

function toggle(open: boolean): void {
  const target =
    props.scopeItem && props.path ? { scopeItem: props.scopeItem, path: props.path } : null
  void menu.toggle(open, target)
}

async function choose(appId: string): Promise<void> {
  const failure = await menu.choose(appId)
  if (failure !== null) {
    useDsToast().show({ status: 'error', title: 'Could not open', description: failure })
  }
}
</script>

<template>
  <UPopover
    v-if="available && scopeItem && path"
    :open="isOpen"
    :content="{ align: 'end' }"
    :ui="{ content: 'z-30' }"
    @update:open="toggle"
  >
    <DsIconButton
      icon="i-lucide-external-link"
      :ariaLabel="label"
      :title="label"
      intent="ghost"
      :size="size"
      class="shrink-0"
      :data-testid="testId"
    />
    <template #content>
      <ShellOpenInMenu :apps="apps" label="Open in" :loading="loading" @open="choose" />
    </template>
  </UPopover>
</template>
