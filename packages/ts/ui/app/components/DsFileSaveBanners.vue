<script setup lang="ts">
// @experimental
// `DsFileSaveBanners` — the save state of a file a view writes: the last save
// error, "changed on disk" while edits are unsaved, and a lost
// compare-and-swap (someone else saved first). Presentational: the host
// says which apply and answers each button's event.
//
// Announced politely: the stale and conflict banners sit inside one
// persistent `role="status"` region, so a banner that appears is read out
// once. A save error is `role="alert"`. A button that answers its banner
// removes itself, at once or when the host's reload or save lands; focus then
// goes to `focusTarget`, so it is not dropped on the page.
//
// Lays out as `basis-full` rows, so a host drops it into a wrapping header.
// Consumes: `--ds-*` tokens, DsButton.
import { computed, onUnmounted, onUpdated } from 'vue'
import DsButton from './DsButton.vue'

const props = withDefaults(
  defineProps<{
    /** The last save's error, shown until a save lands. */
    saveError?: string | null
    /** The file changed on disk while the view holds unsaved edits. */
    stale?: boolean
    /** A save lost the compare-and-swap: someone else saved first. */
    conflict?: boolean
    /** What the file is called in the sentences: "This canvas changed on disk." */
    noun?: string
    /** The conflict banner's keep-mine button. */
    keepMineLabel?: string
    /** Prefix of every `data-testid`: `<prefix>-save-error`, `-stale-on-disk`, `-conflict`… */
    testidPrefix?: string
    /** Where focus goes when a button removes its own banner, e.g. the view's heading. */
    focusTarget?: () => HTMLElement | null | undefined
  }>(),
  {
    saveError: null,
    stale: false,
    conflict: false,
    noun: 'file',
    keepMineLabel: 'Keep mine',
    testidPrefix: 'file',
    focusTarget: undefined,
  },
)

const emit = defineEmits<{
  /** Discard the unsaved edits and read the file again. */
  reload: []
  /** Keep the unsaved edits; the banner goes. */
  keepEditing: []
  /** Save the local text over the other save. */
  keepMine: []
  /** Discard the local text and take the disk version. */
  takeTheirs: []
}>()

const live = computed(() => props.stale || props.conflict)

const answers = {
  reload: () => emit('reload'),
  keepEditing: () => emit('keepEditing'),
  keepMine: () => emit('keepMine'),
  takeTheirs: () => emit('takeTheirs'),
}

/** The button last clicked, until its banner goes. */
let clicked: HTMLElement | null = null

function act(event: MouseEvent, answer: keyof typeof answers): void {
  clicked = event.currentTarget as HTMLElement | null
  answers[answer]()
}

/** Hand focus on once the clicked button has gone with its banner, unless focus is already elsewhere. */
function handFocusOn(): void {
  if (!clicked || clicked.isConnected) return
  clicked = null
  const active = document.activeElement
  if (!active || active === document.body || !active.isConnected) props.focusTarget?.()?.focus()
}
onUpdated(handFocusOn)
// The host may remove the banners by unmounting this component.
onUnmounted(handFocusOn)
</script>

<template>
  <p
    v-if="saveError"
    role="alert"
    class="ds-fsb__error m-0 basis-full text-xs text-(--ds-status-error-ink)"
    :data-testid="`${testidPrefix}-save-error`"
  >
    {{ saveError }}
  </p>

  <div
    role="status"
    aria-live="polite"
    class="ds-fsb"
    :class="live ? 'basis-full flex flex-col gap-1' : 'ds-fsb--empty'"
    :data-testid="`${testidPrefix}-save-status`"
  >
    <p
      v-if="stale"
      :data-testid="`${testidPrefix}-stale-on-disk`"
      class="m-0 flex flex-wrap items-center gap-2 text-xs text-(--ds-status-warning-ink)"
    >
      <UIcon name="i-lucide-file-warning" class="size-3.5" aria-hidden="true" />
      <span>This {{ noun }} changed on disk. Your unsaved edits are untouched.</span>
      <DsButton
        intent="ghost"
        size="xs"
        :data-testid="`${testidPrefix}-stale-reload`"
        @click="act($event, 'reload')"
      >
        Discard mine and reload
      </DsButton>
      <DsButton
        intent="ghost"
        size="xs"
        :data-testid="`${testidPrefix}-stale-keep`"
        @click="act($event, 'keepEditing')"
      >
        Keep editing
      </DsButton>
    </p>

    <p
      v-if="conflict"
      :data-testid="`${testidPrefix}-conflict`"
      class="m-0 flex flex-wrap items-center gap-2 text-xs text-(--ds-status-warning-ink)"
    >
      <UIcon name="i-lucide-git-merge" class="size-3.5" aria-hidden="true" />
      <span>Someone else saved this {{ noun }} first.</span>
      <DsButton
        intent="ghost"
        size="xs"
        :data-testid="`${testidPrefix}-keep-mine`"
        @click="act($event, 'keepMine')"
      >
        {{ keepMineLabel }}
      </DsButton>
      <DsButton
        intent="ghost"
        size="xs"
        :data-testid="`${testidPrefix}-take-theirs`"
        @click="act($event, 'takeTheirs')"
      >
        Take the disk version
      </DsButton>
    </p>
  </div>
</template>

<style scoped>
.ds-fsb__error {
  overflow-wrap: anywhere;
}
/* Empty, the live region stays in the document (a region added with its
   message is often not announced) but takes no room and no flex gap. */
.ds-fsb--empty {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
</style>
