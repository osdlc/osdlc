<script setup lang="ts">
/**
 * The system model's detail for one selected element, for a host's detail panel.
 * A package gets its full view (tools, tasks, capabilities, published identity,
 * mirrors, users in other repos); any level of containment (a repo, a directory, a
 * package) gets rollups of what is at or below it, lines of code included, and a package
 * a treemap of its modules. Both arrive computed from a {@link DetailsClient}, one
 * request each.
 *
 * Plain Vue: a host mounts it inside its inspector panel, and any
 * other host can mount it alone.
 */
import { ref, watch } from 'vue'
import type { DetailsClient, LevelView, PackageView, Ref } from '@osdlc/system-model-views'
import ModuleTreemap from './ModuleTreemap.vue'

const props = defineProps<{
  client: DetailsClient
  /** The element id; for a package, its model id. */
  id: string
  /** Where a referenced element links, when the host has pages or routes for it. */
  hrefOf?: (ref: Ref) => string | undefined
}>()
const emit = defineEmits<{ select: [id: string] }>()

const pkg = ref<PackageView>()
const level = ref<LevelView>()
const loading = ref(false)
const error = ref('')
let seq = 0
watch(
  () => props.id,
  async (id) => {
    const mine = ++seq
    loading.value = true
    error.value = ''
    try {
      const [p, l] = await Promise.all([props.client.entity(id), props.client.level(id)])
      if (mine !== seq) return
      pkg.value = p
      level.value = l
    } catch (e) {
      if (mine === seq) error.value = e instanceof Error ? e.message : String(e)
    } finally {
      if (mine === seq) loading.value = false
    }
  },
  { immediate: true },
)

const open = (r: Ref) => emit('select', r.id)
const fmt = (n: number) => n.toLocaleString()
/** 12,345 → 12.3k, for compact stats. */
const short = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${(n / 1e3).toFixed(1)}k` : fmt(n)
const otherRoles = (by: { role: string; files: number; lines: number }[]) =>
  by.filter((r) => r.role !== 'source' && r.role !== 'tests').sort((a, b) => b.lines - a.lines)
/** Libraries grouped by dependency scope (prod first, then dev, peer, …). */
const SCOPE_ORDER = ['prod', 'dev', 'peer', 'optional', 'build']
const byScope = (deps: PackageView['libraries']) => {
  const m = new Map<string, PackageView['libraries']>()
  for (const d of deps) m.set(d.scope || 'other', [...(m.get(d.scope || 'other') ?? []), d])
  const rank = (s: string) => SCOPE_ORDER.indexOf(s) + 1 || 99
  return [...m]
    .sort((a, b) => rank(a[0]) - rank(b[0]))
    .map(([scope, rows]) => ({
      scope,
      rows: rows.sort((a, b) => a.target.label.localeCompare(b.target.label)),
    }))
}
const share = (code: number, of: number) => `${Math.max(2, Math.round((100 * code) / (of || 1)))}%`
</script>

<template>
  <div class="sm-details" data-testid="system-model-details">
    <p v-if="loading && !pkg && !level" class="sm-muted">Loading model details…</p>
    <p v-else-if="error" class="sm-error">Model details unavailable: {{ error }}</p>

    <section v-if="level" class="sm-sec">
      <h3>At this level</h3>
      <dl class="sm-stats">
        <div>
          <dt>Packages</dt>
          <dd>{{ fmt(level.packages) }}</dd>
        </div>
        <div>
          <dt>Tasks</dt>
          <dd>{{ fmt(level.tasks.total) }}</dd>
        </div>
        <div>
          <dt>Libraries</dt>
          <dd>{{ fmt(level.libraries) }}</dd>
        </div>
        <div>
          <dt>Capabilities</dt>
          <dd>{{ fmt(level.capabilities) }}</dd>
        </div>
      </dl>
      <div v-if="level.loc" class="sm-sub" data-testid="system-model-loc">
        <h4>
          Lines of code
          <span class="sm-muted">
            source and tests{{ level.loc.basis === 'packages' ? ', in packages' : '' }}
          </span>
        </h4>
        <dl class="sm-stats">
          <div title="Code lines that are not boilerplate">
            <dt>Logic</dt>
            <dd :title="fmt(level.loc.logic)">{{ short(level.loc.logic) }}</dd>
          </div>
          <div>
            <dt>Files</dt>
            <dd>{{ fmt(level.loc.files) }}</dd>
          </div>
          <div>
            <dt>Boilerplate</dt>
            <dd>{{ short(level.loc.boilerplate) }}</dd>
          </div>
          <div>
            <dt>Comments</dt>
            <dd :title="`${fmt(level.loc.comment)} comment, ${fmt(level.loc.doc)} doc`">
              {{ short(level.loc.comment + level.loc.doc) }}
            </dd>
          </div>
        </dl>
        <p v-if="pkg?.loc && pkg.loc.own.logic !== pkg.loc.total.logic" class="sm-muted sm-note">
          {{ short(pkg.loc.own.logic) }} of these in the package itself; the rest in packages nested
          inside it.
        </p>
        <ul class="sm-list sm-langs">
          <li v-for="l in level.loc.byLanguage" :key="l.language">
            <span>{{ l.language }}</span>
            <span class="sm-bar"><i :style="{ width: share(l.logic, level.loc.logic) }" /></span>
            <span class="sm-muted">{{ short(l.logic) }}</span>
          </li>
        </ul>
        <ModuleTreemap
          v-if="level.modules"
          :root="level.modules"
          :width="320"
          :height="220"
          @select="(id) => emit('select', id)"
        />
        <p
          v-if="otherRoles(level.loc.byRole).length"
          class="sm-chips"
          title="Files by role, with their lines; not in the counts above"
        >
          <span v-for="r in otherRoles(level.loc.byRole)" :key="r.role" class="sm-chip">
            {{ r.role }}
            <b>{{ fmt(r.files) }} files</b>
            <span class="sm-muted">· {{ short(r.lines) }} lines</span>
          </span>
        </p>
      </div>
      <p v-if="level.aspects.length" class="sm-chips">
        <span v-for="a in level.aspects.slice(0, 10)" :key="a.id" class="sm-chip">
          {{ a.id }}
          <b>{{ a.count }}</b>
        </span>
      </p>
      <div v-if="level.tools.length" class="sm-sub">
        <h4>Tools</h4>
        <ul class="sm-list">
          <li v-for="t in level.tools" :key="t.tool.id">
            <span>{{ t.tool.label }}</span>
            <span class="sm-muted">{{ t.packages }} pkg</span>
          </li>
        </ul>
      </div>
      <div v-if="level.tasks.byRunner.length" class="sm-sub">
        <h4>
          Tasks by runner
          <span v-if="level.tasks.services || level.tasks.ci" class="sm-muted">
            {{ level.tasks.services }} services · {{ level.tasks.ci }} in CI
          </span>
        </h4>
        <ul class="sm-list">
          <li v-for="r in level.tasks.byRunner" :key="r.runner">
            <span>{{ r.runner }}</span>
            <span class="sm-muted">{{ r.count }}</span>
          </li>
        </ul>
        <p v-if="level.tasks.skipped.length" class="sm-muted sm-note">
          Not read without exec: {{ level.tasks.skipped.join(', ') }}
        </p>
      </div>
    </section>

    <template v-if="pkg">
      <section
        v-if="pkg.publishedAs || pkg.mirrors.length || pkg.usedByElsewhere.length"
        class="sm-sec"
      >
        <h3>Across repos</h3>
        <p v-if="pkg.publishedAs" class="sm-kv">
          <span>Published as</span>
          <code>{{ pkg.publishedAs.label }}</code>
        </p>
        <div v-if="pkg.usedByElsewhere.length" class="sm-sub">
          <h4>
            Used in other repos
            <span class="sm-muted">{{ pkg.usedByElsewhere.length }}</span>
          </h4>
          <ul class="sm-list">
            <li v-for="u in pkg.usedByElsewhere" :key="u.source.id">
              <a href="#" @click.prevent="open(u.source)">{{ u.source.label }}</a>
              <code class="sm-muted">{{ u.range }}</code>
            </li>
          </ul>
        </div>
        <div v-if="pkg.mirrors.length" class="sm-sub">
          <h4>Mirrors</h4>
          <ul class="sm-list">
            <li v-for="m in pkg.mirrors" :key="m.id">
              <a href="#" @click.prevent="open(m)">{{ m.label }}</a>
              <span class="sm-muted">{{ m.repo?.replace(/^repo:[^/]+\//, '') }}</span>
            </li>
          </ul>
        </div>
      </section>

      <section v-if="pkg.tools.length" class="sm-sec">
        <h3>Tools</h3>
        <ul class="sm-list">
          <li v-for="t in pkg.tools" :key="t.tool.id">
            <span>{{ t.tool.label }}</span>
            <span class="sm-muted">{{ t.roles.join(', ') }}</span>
          </li>
        </ul>
      </section>

      <section class="sm-sec">
        <h3>
          Tasks
          <span class="sm-muted">{{ pkg.tasks.length }} · on demand</span>
        </h3>
        <ul v-if="pkg.tasks.length" class="sm-list sm-tasks">
          <li v-for="t in pkg.tasks" :key="t.task.id" :title="t.runs">
            <span>
              <b>{{ t.task.label }}</b>
              {{ ' ' }}
              <span class="sm-muted">{{ t.runner }}</span>
              <span v-if="t.service" class="sm-tag" title="Runs until stopped">service</span>
              <span v-if="t.executes === 'remote'" class="sm-tag" title="Runs in CI">CI</span>
              <span v-if="t.executes === 'container'" class="sm-tag" title="Runs in a container">
                container
              </span>
              <span v-if="t.parameters.length" class="sm-muted" :title="t.parameters.join(', ')">
                ({{ t.parameters.length }} args)
              </span>
            </span>
            <code class="sm-muted">{{ t.runs }}</code>
          </li>
        </ul>
        <p v-else class="sm-muted">None found.</p>
      </section>

      <section v-if="pkg.realizes.length" class="sm-sec">
        <h3>Capabilities</h3>
        <ul class="sm-list">
          <li v-for="c in pkg.realizes" :key="c.id">
            <a v-if="hrefOf?.(c)" :href="hrefOf(c)" target="_blank">{{ c.label }}</a>
            <span v-else>{{ c.label }}</span>
          </li>
        </ul>
      </section>

      <section v-if="pkg.libraries.length" class="sm-sec">
        <h3>
          Libraries
          <span class="sm-muted">{{ pkg.libraries.length }}</span>
        </h3>
        <div v-for="g in byScope(pkg.libraries)" :key="g.scope" class="sm-sub">
          <h4>
            {{ g.scope }}
            <span class="sm-muted">{{ g.rows.length }}</span>
          </h4>
          <ul class="sm-list">
            <li v-for="d in g.rows" :key="d.target.id">
              <span>{{ d.target.label }}</span>
              <code class="sm-muted">{{ d.range }}</code>
            </li>
          </ul>
        </div>
      </section>
    </template>
  </div>
</template>

<style>
.sm-details {
  font-size: 12.5px;
  line-height: 1.45;
}
.sm-details h3 {
  font-size: 12px;
  font-weight: 600;
  margin: 0 0 6px;
  text-transform: none;
}
.sm-details h4 {
  font-size: 11.5px;
  font-weight: 600;
  margin: 8px 0 4px;
}
.sm-sec {
  border-top: 1px solid var(--d-border, #e3e5ea);
  padding: 10px 0;
}
.sm-sub {
  margin-top: 6px;
}
.sm-muted {
  opacity: 0.6;
  font-weight: 400;
}
.sm-error {
  color: #b42318;
}
.sm-note {
  margin: 4px 0 0;
}
.sm-stats {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 6px 12px;
  margin: 0;
}
.sm-stats div {
  display: flex;
  justify-content: space-between;
}
.sm-stats dt {
  opacity: 0.7;
}
.sm-stats dd {
  margin: 0;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.sm-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin: 8px 0 0;
}
.sm-chip {
  border: 1px solid var(--d-border, #d5d8de);
  border-radius: 10px;
  padding: 0 6px;
  font-size: 11px;
}
.sm-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.sm-list li {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  padding: 1px 0;
  min-width: 0;
}
.sm-list li > *:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sm-list code {
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 55%;
}
.sm-langs li > span:first-child {
  flex: 0 0 34%;
}
.sm-bar {
  flex: 1;
  align-self: center;
  height: 5px;
  border-radius: 3px;
  background: var(--d-border, #eceef2);
}
.sm-bar i {
  display: block;
  height: 100%;
  border-radius: 3px;
  background: currentColor;
  opacity: 0.45;
}
.sm-tag {
  font-size: 10px;
  border: 1px solid currentColor;
  border-radius: 3px;
  padding: 0 3px;
  margin-left: 4px;
  opacity: 0.75;
}
.sm-kv {
  display: flex;
  justify-content: space-between;
  margin: 0 0 4px;
}
</style>
