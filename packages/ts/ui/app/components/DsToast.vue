<script setup lang="ts">
// @experimental
// `DsToast` — the floating, shadow-elevated notification stack
// (docs/guide/notifications.md is the design). Mount this ONCE near the app
// root; it renders whatever `useDsToast()` has queued from anywhere else
// in the app and needs no props.
//
// Do NOT mount more than one `DsToast` per app (duplicate stacks would
// double-render the same queue) and do NOT use it for blocking
// confirmations — that's `DsConfirmDialog`.
//
// Consumes: useDsToast, isImeKeydown, surfaceClasses('overlay'), STATUS_LABELS,
// `--ds-status-*` / `--ds-status-*-wash`, `--ds-text-*`, DsStatusDot, DsButton,
// DsIconButton (which supply their own focus-ring treatment).
import { onMounted, onUnmounted } from 'vue'
import {
  STATUS_LABELS,
  STATUS_WASH,
  statusInkVar,
  surfaceClasses,
  type StatusKind,
} from '../utils/dsSemantics'
import { useDsToast, type DsToastAction, type DsToastItem } from '../composables/useDsToast'
import { isImeKeydown } from '../utils/keys'
import DsStatusDot from './DsStatusDot.vue'
import DsButton from './DsButton.vue'
import DsIconButton from './DsIconButton.vue'

const { items, dismiss, dismissNewest, pause, resume } = useDsToast()

// design-system.md §2c: the wash/ink pair a callout or banner paints for a
// status ground. `neutral` has no wash token in the system, so it renders
// as a bare `DsStatusDot` instead of an icon tile (docs/guide/notifications.md §
// Status encoding).
const STATUS_ICON: Partial<Record<StatusKind, string>> = {
  success: 'i-lucide-check-circle',
  warning: 'i-lucide-triangle-alert',
  error: 'i-lucide-x-circle',
  info: 'i-lucide-info',
}

function roleFor(status: StatusKind): 'status' | 'alert' {
  return status === 'error' ? 'alert' : 'status'
}

// docs/guide/notifications.md § Density: a toast with no description and at most
// one action collapses to a single row (icon, title, the action, dismiss)
// instead of the two-row layout a description or a two-action pair needs.
// Automatic, not a prop — it's fully derived from content already on the
// item, so there is nothing for a caller to get out of sync.
function isCompact(item: DsToastItem): boolean {
  return !item.description && !(item.action && item.secondary)
}

/** The one action a compact row renders, whichever slot it came from —
 * `action`'s primary intent if present, else `secondary`'s neutral one. */
function soleAction(item: DsToastItem): (DsToastAction & { intent: 'primary' | 'neutral' }) | null {
  if (item.action) return { ...item.action, intent: 'primary' }
  if (item.secondary) return { ...item.secondary, intent: 'neutral' }
  return null
}

function inkStyle(status: StatusKind) {
  return { color: statusInkVar(status) }
}

function tileStyle(status: StatusKind) {
  const wash = STATUS_WASH[status]
  return wash ? { backgroundColor: `var(${wash})` } : {}
}

// A card-level focusout only means "focus left the card" when the new
// target isn't still inside it — moving focus between the title, an
// action, and the dismiss button must not resume the timer early.
function onFocusOut(event: FocusEvent, id: string) {
  const next = event.relatedTarget as Node | null
  const card = event.currentTarget as HTMLElement
  if (next && card.contains(next)) return
  resume(id, 'focus')
}

function runAction(action: { onSelect: () => void } | null | undefined, id: string) {
  if (!action) return
  action.onSelect()
  dismiss(id)
}

// Esc dismisses the newest toast from anywhere on the page — a toast never
// holds focus, so this can't be a scoped `@keydown` on the stack itself.
// An Esc some control already used (marked with preventDefault, as this
// library's own fields do) or one that ends an IME composition is not for us.
// `defaultPrevented` only reflects handlers that ran first: the target's,
// document's, and window listeners added before this one. A window listener
// added later that prevents Esc still sees the toast dismissed.
function onWindowKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || isImeKeydown(event)) return
  dismissNewest()
}
onMounted(() => window.addEventListener('keydown', onWindowKeydown))
onUnmounted(() => window.removeEventListener('keydown', onWindowKeydown))
</script>

<template>
  <Teleport to="body">
    <!-- `aria-live` keeps the stack readable while a modal is open: the modal hides the rest of the
         page from assistive tech except elements with this attribute. `off`, because each card is its
         own live region. A modal also turns off pointer events on the body, so the cards turn them
         back on, and `data-ds-toast` tells the dialogs a press on a card is not a press outside. -->
    <div
      aria-live="off"
      class="fixed bottom-safe-4 right-safe-4 z-[60] flex flex-col items-end gap-2"
    >
      <TransitionGroup name="ds-toast" tag="div" class="flex flex-col items-end gap-2">
        <div
          v-for="item in items"
          :key="item.id"
          :role="roleFor(item.status)"
          data-ds-toast
          class="pointer-events-auto w-full max-w-sm p-3"
          :class="surfaceClasses('overlay')"
          @mouseenter="pause(item.id, 'hover')"
          @mouseleave="resume(item.id, 'hover')"
          @focusin="pause(item.id, 'focus')"
          @focusout="onFocusOut($event, item.id)"
        >
          <div class="flex gap-2.5" :class="isCompact(item) ? 'items-center' : 'items-start'">
            <span
              v-if="STATUS_ICON[item.status]"
              class="flex size-6 shrink-0 items-center justify-center rounded-full"
              :style="tileStyle(item.status)"
            >
              <UIcon
                :name="STATUS_ICON[item.status]!"
                class="size-3.5"
                :style="inkStyle(item.status)"
              />
            </span>
            <DsStatusDot v-else :status="item.status" :class="isCompact(item) ? '' : 'mt-1.5'" />

            <div class="min-w-0 flex-1">
              <p
                class="text-xs font-medium text-(--ds-text-primary)"
                :class="isCompact(item) ? 'truncate' : ''"
              >
                {{ item.title ?? STATUS_LABELS[item.status] }}
              </p>
              <p v-if="item.description" class="mt-0.5 text-xs text-(--ds-text-secondary)">
                {{ item.description }}
              </p>
              <div
                v-if="!isCompact(item) && (item.action || item.secondary)"
                class="mt-2 flex justify-end gap-2"
              >
                <DsButton
                  v-if="item.secondary"
                  intent="neutral"
                  size="xs"
                  @click="runAction(item.secondary, item.id)"
                >
                  {{ item.secondary.label }}
                </DsButton>
                <DsButton
                  v-if="item.action"
                  intent="primary"
                  size="xs"
                  @click="runAction(item.action, item.id)"
                >
                  {{ item.action.label }}
                </DsButton>
              </div>
            </div>

            <DsButton
              v-if="isCompact(item) && soleAction(item)"
              :intent="soleAction(item)!.intent"
              size="xs"
              @click="runAction(soleAction(item), item.id)"
            >
              {{ soleAction(item)!.label }}
            </DsButton>

            <DsIconButton
              icon="i-lucide-x"
              ariaLabel="Dismiss"
              intent="ghost"
              size="xs"
              @click="dismiss(item.id)"
            />
          </div>
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>

<style scoped>
.ds-toast-enter-active {
  transition:
    opacity var(--ds-motion-fade),
    transform var(--ds-motion-fade);
}
.ds-toast-leave-active {
  transition:
    opacity var(--ds-motion-fade-out),
    transform var(--ds-motion-fade-out);
}
.ds-toast-enter-from,
.ds-toast-leave-to {
  opacity: 0;
  transform: translateY(4px);
}

@media (prefers-reduced-motion: reduce) {
  .ds-toast-enter-active,
  .ds-toast-leave-active {
    transition: opacity 0.01s linear;
  }
  .ds-toast-enter-from,
  .ds-toast-leave-to {
    transform: none;
  }
}
</style>
