<script setup lang="ts">
// @experimental
/**
 * The scope-honesty notice.
 *
 * When the scope holds more than one item and the surface on screen can only
 * read one, the shell says so — naming the item it is actually showing, and
 * why. Otherwise the titlebar reads "3 vaults" while the stage renders one.
 *
 * It shows the *effective* capability, not the declared one. A module claiming
 * `any` over reads that cannot carry a scope is demoted by
 * `useScopeCapability.ts`'s resolution before this component sees it, so a wrong
 * claim produces an honest banner plus an entry in the violations audit.
 *
 * Two gates. `kind: 'independent'` is off the scope axis and `kind: 'manages'`
 * IS the roster — neither drops anything, so neither gets a banner whatever its
 * arity. Then arity: `one-tiled` and `any` cover the scope; `exactly-one` does
 * not, and that is the case this banner confesses to.
 *
 * `scopeNoticeSource` derives which item is named from the probe's own verdict.
 * The item a `narrowed` statement names is the one the STAGE resolved from
 * `?scopeItem=`, read through the same composable the stage reads — never the
 * scope's first item behind the stage's back.
 *
 * The sentence after the statement is the module's own `note` and nothing else.
 * WHICH read ids were blocked is a developer fact and lives in
 * `useScopeCapabilityViolations()`.
 */
import { useActiveScope, useScopeFallbackItem } from '../composables/useActiveScope'
import {
  scopeIsHonoured,
  scopeNoticeSource,
  useStageScopeCapability,
} from '../composables/useScopeCapability'
import { resolveViewScope } from '../composables/useViewScope'
import { useViewScopeItem } from '../composables/useViewScopeItem'

const scope = useActiveScope()
// The shared per-view resolution, not a second copy of it: the stage stamps
// the same capability's `kind` and `arity`, and the two must not disagree.
const capability = useStageScopeCapability()
const fallbackItem = useScopeFallbackItem()
const narrowing = useViewScopeItem()

// The SAME capability object, projected — the shape experiences read through
// `useViewScope`, so the banner and a view branching on the verdict cannot
// describe different things.
const view = computed(() =>
  resolveViewScope(capability.value, scope.value, narrowing.value.requested),
)

const source = computed(() => scopeNoticeSource(capability.value, fallbackItem.value))

/** The item the statement names — the stage's narrowing, or the host's pointer. */
const shown = computed(() =>
  source.value === 'narrowed' ? view.value.narrowed : fallbackItem.value,
)

/**
 * The host's pointer is routinely IN the scope — usually the item that seeded
 * it — so "not one of the N in scope" is stated only where it is true.
 */
const outOfScope = computed(
  () => source.value === 'host' && !scope.value.some((item) => item.id === shown.value?.id),
)

// A product whose scope is fixed to every vault (`appConfig.shell.scopeAllVaults`)
// offers no way to change it, so a page that reads one vault has nothing to
// confess: its own chooser (tabs, a list) picks the vault.
const scopeFixed = Boolean(
  (useAppConfig().shell as { scopeAllVaults?: boolean } | undefined)?.scopeAllVaults,
)

const visible = computed(() => {
  if (scopeFixed) return false
  // An empty `moduleId` means the route is not on an experience, so there is
  // no view here for the banner to speak for.
  const resolved = capability.value
  return (
    resolved.moduleId !== '' &&
    resolved.kind === 'scoped' &&
    scope.value.length > 1 &&
    !scopeIsHonoured(resolved, scope.value.length)
  )
})

/** The reason, in the module's own words. Absent when it wrote none. */
const reason = computed(() => capability.value.note)
</script>

<template>
  <div
    v-if="visible"
    class="shell-scope-notice"
    role="status"
    data-shell-scope-notice
    :data-shell-scope-notice-claimed="capability.claimed"
    :data-shell-scope-notice-arity="capability.arity"
    :data-shell-scope-notice-source="source"
    :data-shell-scope-size="scope.length"
  >
    <UIcon name="i-lucide-info" class="shell-scope-notice__icon" />
    <p v-if="source === 'unknown'" class="shell-scope-notice__text">
      <strong data-shell-scope-notice-showing>One item only</strong>
      , and not one of the {{ scope.length }} in scope — this view is pointed elsewhere, so changing
      the scope does not change what it shows.
      <span v-if="reason" class="shell-scope-notice__reason">{{ reason }}</span>
    </p>
    <p v-else-if="source === 'host'" class="shell-scope-notice__text">
      <strong data-shell-scope-notice-showing>{{ shown?.label ?? 'One item' }}</strong>
      only — this view’s reads take no item handle, so it shows whatever the host is pointed at
      <template v-if="outOfScope">, which is not one of the {{ scope.length }} in scope</template>
      .
      <span v-if="reason" class="shell-scope-notice__reason">{{ reason }}</span>
    </p>
    <p v-else class="shell-scope-notice__text">
      <strong data-shell-scope-notice-showing>{{ shown?.label ?? 'One item' }}</strong>
      only — {{ scope.length - 1 }} other{{ scope.length === 2 ? '' : 's' }} in scope
      {{ scope.length === 2 ? 'is' : 'are' }} not shown here.
      <span v-if="reason" class="shell-scope-notice__reason">{{ reason }}</span>
    </p>
  </div>
</template>

<style scoped>
.shell-scope-notice {
  display: flex;
  flex: 0 0 auto;
  align-items: baseline;
  gap: 7px;
  padding: 6px 16px;
  border-bottom: 1px solid var(--ds-border-subtle);
  background: var(--ds-bg-rail);
  color: var(--ds-text-secondary);
  font-size: 11.5px;
}

.shell-scope-notice__icon {
  width: 13px;
  height: 13px;
  flex: 0 0 auto;
  align-self: center;
  color: var(--ds-text-muted);
}

.shell-scope-notice__text {
  margin: 0;
  min-width: 0;
}

.shell-scope-notice__text strong {
  color: var(--ds-text-primary);
  font-weight: 600;
}

.shell-scope-notice__reason {
  color: var(--ds-text-muted);
}
</style>
