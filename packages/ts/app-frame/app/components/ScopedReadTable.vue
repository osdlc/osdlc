<script setup lang="ts">
// @experimental
/**
 * A view built on `useScopedRead` and nothing else.
 *
 * One composable import: no transport import, no client, no domain type, and
 * no per-item loop. The view asks for `useScopedRead(command, scope)` and
 * renders what comes back — merged rows in scope order, each already tagged
 * with the scope item that produced it, plus whatever failed.
 *
 * # What this file proves, and how a host proves it
 *
 * §2b.2 says an app can *replace the transport* and a view must not notice.
 * The seam is `UseScopedReadOptions.transport`: absent, the read resolves the
 * frame's injected transport (`useTransport()` — the real one); present, it
 * uses whatever the host handed over. So a host mounts THIS component twice
 * with identical props except `transport`, and the two render different data
 * through byte-identical view code.
 *
 * The same argument covers the fan-out question. A command without `readAll`
 * fans out client-side, one call per item; one with `readAll` reads
 * platform-side in one call unless a pin or policy says otherwise
 * (`resolveFanOutStrategy`). Switching changes the `strategy` and `callCount`
 * readouts and no markup. Both are surfaced as attributes so a spec can watch
 * the seam move without the view having an opinion about it.
 *
 * # Generic on purpose
 *
 * `Row` is `unknown` here and rendered through a `rowText` strategy or the
 * `#row` slot: the frame cannot name a host's row type any more than it can
 * name its transport. `Item` is the read seam's `ScopeTarget` plus an optional
 * `label`, which is the only presentational thing a tag needs — the host's
 * binding supplies a vault's name there, another host supplies whatever its
 * scope items are called.
 */
import { useScopedRead, type ScopedCommand, type ScopeTarget } from '../composables/useScopedRead'

/**
 * A scope target that can also say what to call itself on a row tag.
 *
 * @experimental
 */
export type LabelledScopeTarget = ScopeTarget & { label?: string }

const props = withDefaults(
  defineProps<{
    /** What to read. Its `read`/`readAll` are the host's; this view never calls them. */
    command: ScopedCommand<unknown, LabelledScopeTarget, unknown>
    /** The scope to read across, in the order the host considers canonical. */
    scope: readonly LabelledScopeTarget[]
    /**
     * THE SEAM. Omit and the read resolves the frame's injected transport;
     * supply one and the same view renders that one's answers instead. This is
     * the only prop that differs between the two proof runs.
     */
    transport?: unknown
    /** STRATEGY — how a row prints. Overridden wholesale by the `#row` slot. */
    rowText?: (row: unknown) => string
    /** Accessible name for the result list. */
    label?: string
  }>(),
  {
    transport: undefined,
    rowText: undefined,
    label: 'Scoped read',
  },
)

/**
 * The transport is read through a getter rather than copied, so a host that
 * swaps it on a live instance is honoured on the next run. `useScopedRead`
 * re-resolves it every run; it does not re-run on a transport change, because
 * the frame cannot know whether a host meant to re-issue N backend calls —
 * `refresh()` is the host's explicit way to say so.
 */
const read = useScopedRead<unknown, LabelledScopeTarget, unknown>(
  props.command,
  () => props.scope,
  {
    get transport() {
      return props.transport
    },
  },
)

// Destructured to top level so the template auto-unwraps them: refs reached
// through an object are NOT unwrapped in a template.
const { rows, failures, pending, settled, partial, failed, strategy, callCount, refresh } = read

defineExpose({ refresh })

/** Last-resort row rendering, for a host that supplies neither strategy nor slot. */
function defaultRowText(row: unknown): string {
  if (typeof row === 'string') return row
  if (row !== null && typeof row === 'object') {
    const record = row as Record<string, unknown>
    for (const key of ['name', 'label', 'title', 'text', 'id']) {
      const value = record[key]
      if (typeof value === 'string') return value
    }
  }
  return JSON.stringify(row)
}

const textOf = (row: unknown) => (props.rowText ?? defaultRowText)(row)
const tagOf = (item: LabelledScopeTarget) => item.label ?? item.id
</script>

<template>
  <div
    class="scoped-read"
    data-scoped-read
    :aria-label="label"
    :data-scoped-read-strategy="strategy"
    :data-scoped-read-calls="callCount"
    :data-scoped-read-rows="rows.length"
    :data-scoped-read-failures="failures.length"
    :data-scoped-read-settled="settled ? '' : undefined"
    :data-scoped-read-pending="pending ? '' : undefined"
    :data-scoped-read-partial="partial ? '' : undefined"
    :data-scoped-read-failed="failed ? '' : undefined"
  >
    <div class="scoped-read__head">
      <span class="scoped-read__label">{{ label }}</span>
      <span class="scoped-read__stat">
        {{ strategy }} fan-out · {{ callCount }} call{{ callCount === 1 ? '' : 's' }} ·
        {{ rows.length }} row{{ rows.length === 1 ? '' : 's' }}
      </span>
    </div>

    <!-- Rows arrive merged and in scope order. The view does not sort, group
         or de-duplicate: doing any of those here would be the view knowing
         something about the fan-out, which is the thing the seam removes. -->
    <ol class="scoped-read__rows" role="list">
      <li
        v-for="(tagged, index) in rows"
        :key="`${tagged.scopeId}#${index}`"
        class="scoped-read__row"
        data-scoped-read-row
        :data-scope-id="tagged.scopeId"
      >
        <span class="scoped-read__tag" data-scoped-read-tag>{{ tagOf(tagged.item) }}</span>
        <span class="scoped-read__cell" data-scoped-read-cell>
          <slot name="row" :row="tagged.row" :item="tagged.item">{{ textOf(tagged.row) }}</slot>
        </span>
      </li>
    </ol>

    <!-- Partial failure is PARTIAL: the rows above are still on screen. -->
    <ul v-if="failures.length" class="scoped-read__failures" role="list">
      <li
        v-for="failure in failures"
        :key="failure.scopeId"
        class="scoped-read__failure"
        data-scoped-read-failure
        :data-scope-id="failure.scopeId"
      >
        <span class="scoped-read__tag" data-scoped-read-tag>{{ tagOf(failure.item) }}</span>
        <span class="scoped-read__cell" data-scoped-read-error>{{ failure.error.message }}</span>
      </li>
    </ul>

    <p
      v-if="settled && !rows.length && !failures.length"
      class="scoped-read__empty"
      data-scoped-read-empty
    >
      no rows in scope
    </p>
  </div>
</template>

<style scoped>
.scoped-read {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--ds-border);
  border-radius: var(--ds-radius-surface);
  background: var(--ds-bg-surface);
}

.scoped-read__head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.scoped-read__label {
  font-size: 12px;
  font-weight: 650;
  color: var(--ds-text-primary);
}
.scoped-read__stat {
  font-family: var(--ds-font-mono);
  font-size: 10px;
  color: var(--ds-text-muted);
}

.scoped-read__rows,
.scoped-read__failures {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.scoped-read__row,
.scoped-read__failure {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  font-size: 11px;
  color: var(--ds-text-secondary);
}

/* The tag is the whole point of a tagged row, so it is the loud half. */
.scoped-read__tag {
  flex: 0 0 auto;
  max-width: 40%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: 1px solid var(--ds-border-subtle);
  border-radius: var(--ds-radius-xs);
  background: var(--ds-bg-chip);
  padding: 1px 5px;
  font-size: 9.5px;
  color: var(--ds-text-secondary);
}

.scoped-read__cell {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scoped-read__failure .scoped-read__cell {
  color: var(--ds-status-error-ink);
}

.scoped-read__empty {
  font-size: 11px;
  color: var(--ds-text-muted);
}
</style>
