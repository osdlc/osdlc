<script setup lang="ts">
/**
 * The system model's view of one element, laid out for a full page rather than a side
 * panel: its code (logic lines, languages, a treemap of its modules sized to the page,
 * the largest modules), then its tasks, libraries by scope, what its code imports set
 * against what it declares, its calls into and from other packages, tools and capabilities.
 * Works for any level of containment (a repo, a directory, a package); the package
 * sections appear when the element is one. Reads the same {@link DetailsClient} as
 * {@link EntityDetails}, so a host that registered one for its panel gets this too.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { DetailsClient, ModuleCell, PackageView, Ref } from '@osdlc/system-model-views'
import {
  blockNouns,
  blocksIn,
  fmt,
  librariesByScope as groupLibraries,
  short,
  useEntityLoad,
} from '../composables/useEntityLoad.ts'
import { safeHref } from '../render/safe-href.ts'
import ModuleTreemap from './ModuleTreemap.vue'

const props = withDefaults(
  defineProps<{
    client: DetailsClient
    id: string
    /** Where a capability links, when the host has a page or route: relative or `http(s)`. */
    hrefOf?: (ref: Ref) => string | undefined
    /** The colours of the treemap. */
    theme?: 'light' | 'dark'
  }>(),
  { theme: 'light' },
)
const emit = defineEmits<{ select: [id: string] }>()

const { pkg, level, loading, error } = useEntityLoad(
  () => props.client,
  () => props.id,
)

// The treemap takes the section's width, so it is redrawn to fit rather than scaled.
const box = ref<HTMLElement | null>(null)
const width = ref(960)
let observer: ResizeObserver | undefined
onMounted(() => {
  observer = new ResizeObserver(([e]) => {
    if (e) width.value = Math.max(320, Math.floor(e.contentRect.width))
  })
  if (box.value) observer.observe(box.value)
})
onBeforeUnmount(() => observer?.disconnect())
watch(box, (el) => el && observer?.observe(el))
const height = computed(() => Math.round(Math.min(560, Math.max(260, width.value * 0.45))))

const loc = computed(() => level.value?.loc)
const pct = (n: number, of: number) => `${Math.round((100 * n) / (of || 1))}%`
const bar = (n: number, of: number) => `${Math.max(1, Math.round((100 * n) / (of || 1)))}%`
const otherRoles = computed(() =>
  (loc.value?.byRole ?? [])
    .filter((r) => r.role !== 'source' && r.role !== 'tests')
    .sort((a, b) => b.lines - a.lines),
)

/** The largest modules in the treemap's tree, the ones folded in the drawing too. */
const largest = computed(() => {
  const out: ModuleCell[] = []
  const walk = (c: ModuleCell) => (c.kind === 'module' ? out.push(c) : c.children?.forEach(walk))
  if (level.value?.modules) walk(level.value.modules)
  return out.sort((a, b) => b.logic - a.logic).slice(0, 12)
})
const blocks = computed(() => blocksIn(level.value?.modules))
const largestPackages = computed(() =>
  [...blocks.value].sort((a, b) => b.logic - a.logic).slice(0, 12),
)

const librariesByScope = computed(() => groupLibraries(pkg.value?.libraries ?? []))
const undeclared = computed(() =>
  (pkg.value?.imports ?? []).filter((i) => i.declared === 'undeclared'),
)
const kindOf = (t: PackageView['tasks'][number]) =>
  [
    t.service ? 'service' : '',
    t.executes === 'remote' ? 'CI' : t.executes === 'container' ? 'container' : '',
  ].filter(Boolean)
const open = (r: Ref) => emit('select', r.id)
const linkOf = (r: Ref) => safeHref(props.hrefOf?.(r))
</script>

<template>
  <div class="sm-overview" data-testid="system-model-overview">
    <p v-if="loading && !level" class="sm-muted">Loading the system model…</p>
    <p v-else-if="error" class="sm-error">System model unavailable: {{ error }}</p>

    <section v-if="loc" class="sm-ov-sec" data-testid="system-model-code">
      <h2>
        Code
        <span class="sm-muted">
          source and tests{{ loc.basis === 'packages' ? ', in packages' : '' }}
        </span>
      </h2>
      <div class="sm-ov-stats">
        <div title="Code lines that are not boilerplate">
          <b>{{ short(loc.logic) }}</b>
          <span>logic lines</span>
        </div>
        <div>
          <b>{{ fmt(loc.files) }}</b>
          <span>files</span>
        </div>
        <div>
          <b>{{ short(loc.boilerplate) }}</b>
          <span>boilerplate</span>
        </div>
        <div :title="`${fmt(loc.comment)} comment, ${fmt(loc.doc)} doc`">
          <b>{{ short(loc.comment + loc.doc) }}</b>
          <span>comment lines</span>
        </div>
        <div v-if="level">
          <b>{{ fmt(level.packages) }}</b>
          <span>packages</span>
        </div>
        <div v-if="level">
          <b>{{ fmt(level.tasks.total) }}</b>
          <span>tasks</span>
        </div>
        <div v-if="level">
          <b>{{ fmt(level.libraries) }}</b>
          <span>libraries</span>
        </div>
      </div>
      <p v-if="pkg?.loc && pkg.loc.own.logic !== pkg.loc.total.logic" class="sm-muted">
        {{ fmt(pkg.loc.own.logic) }} of the logic lines are in the package itself; the rest are in
        packages nested inside it.
      </p>
      <div class="sm-ov-cols">
        <table class="sm-ov-table">
          <thead>
            <tr>
              <th>Language</th>
              <th class="n">Logic lines</th>
              <th class="n">Share</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <tr v-for="l in loc.byLanguage" :key="l.language">
              <td>{{ l.language }}</td>
              <td class="n">{{ fmt(l.logic) }}</td>
              <td class="n">{{ pct(l.logic, loc.logic) }}</td>
              <td class="sm-ov-barcell">
                <span class="sm-bar"><i :style="{ width: bar(l.logic, loc.logic) }" /></span>
              </td>
            </tr>
          </tbody>
        </table>
        <table v-if="otherRoles.length" class="sm-ov-table">
          <thead>
            <tr>
              <th title="Files outside the counts on the left">Not counted</th>
              <th class="n">Files</th>
              <th class="n">Lines</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in otherRoles" :key="r.role">
              <td>{{ r.role }}</td>
              <td class="n">{{ fmt(r.files) }}</td>
              <td class="n">{{ fmt(r.lines) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div ref="box" class="sm-ov-map">
        <ModuleTreemap
          v-if="level?.modules"
          :root="level.modules"
          :width="width"
          :height="height"
          :theme="theme"
          @select="(id) => emit('select', id)"
        />
      </div>
      <div class="sm-ov-cols">
        <table v-if="largest.length" class="sm-ov-table">
          <thead>
            <tr>
              <th>Largest modules</th>
              <th>Language</th>
              <th class="n">Logic lines</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="m in largest" :key="m.path">
              <td>
                <code>{{ m.path }}</code>
                <span v-if="m.role === 'tests'" class="sm-tag">tests</span>
              </td>
              <td>{{ m.language }}</td>
              <td class="n">{{ fmt(m.logic) }}</td>
            </tr>
          </tbody>
        </table>
        <table v-if="largestPackages.length" class="sm-ov-table">
          <thead>
            <tr>
              <th>Largest {{ blockNouns(blocks).many }} inside</th>
              <th class="n">Files</th>
              <th class="n">Logic lines</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in largestPackages" :key="p.ref?.id ?? p.path">
              <td>
                <a v-if="p.ref" href="#" @click.prevent="open(p.ref)">{{ p.name }}</a>
                <span class="sm-muted">{{ p.path }}</span>
              </td>
              <td class="n">{{ fmt(p.files) }}</td>
              <td class="n">{{ fmt(p.logic) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section v-if="pkg" class="sm-ov-sec" data-testid="system-model-tasks">
      <h2>
        Tasks
        <span class="sm-muted">
          {{ pkg.tasks.length }} · read from the runners' files when asked
        </span>
      </h2>
      <table v-if="pkg.tasks.length" class="sm-ov-table sm-ov-wide">
        <thead>
          <tr>
            <th>Task</th>
            <th>Runner</th>
            <th>Kind</th>
            <th>Runs</th>
            <th>Requires</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="t in pkg.tasks" :key="t.task.id">
            <td>
              <b>{{ t.task.label }}</b>
              <span v-if="t.parameters.length" class="sm-muted" :title="t.parameters.join(', ')">
                ({{ t.parameters.join(', ') }})
              </span>
            </td>
            <td>{{ t.runner }}</td>
            <td>
              <span v-for="k in kindOf(t)" :key="k" class="sm-tag">{{ k }}</span>
            </td>
            <td>
              <code>{{ t.runs }}</code>
            </td>
            <td class="sm-muted">{{ t.requires.map((r) => r.label).join(', ') }}</td>
          </tr>
        </tbody>
      </table>
      <p v-else class="sm-muted">None found.</p>
    </section>
    <section v-else-if="level?.tasks.total" class="sm-ov-sec">
      <h2>
        Tasks
        <span class="sm-muted">
          {{ level.tasks.total }} in packages here · {{ level.tasks.services }} services ·
          {{ level.tasks.ci }} in CI
        </span>
      </h2>
      <p class="sm-chips">
        <span v-for="r in level.tasks.byRunner" :key="r.runner" class="sm-chip">
          {{ r.runner }}
          <b>{{ r.count }}</b>
        </span>
      </p>
      <p v-if="level.tasks.skipped.length" class="sm-muted">
        Not read without running them: {{ level.tasks.skipped.join(', ') }}
      </p>
    </section>

    <section v-if="librariesByScope.length" class="sm-ov-sec" data-testid="system-model-libraries">
      <h2>
        Libraries
        <span class="sm-muted">{{ pkg!.libraries.length }} declared</span>
      </h2>
      <div class="sm-ov-cols">
        <div v-for="g in librariesByScope" :key="g.scope">
          <h3>
            {{ g.scope }}
            <span class="sm-muted">{{ g.rows.length }}</span>
          </h3>
          <ul class="sm-list">
            <li v-for="(d, i) in g.rows" :key="i">
              <span>{{ d.target.label }}</span>
              <code class="sm-muted">{{ d.range }}</code>
            </li>
          </ul>
        </div>
      </div>
    </section>
    <section v-if="pkg?.imports" class="sm-ov-sec" data-testid="system-model-imports">
      <h2>
        What the code imports
        <span class="sm-muted">
          {{ pkg.imports.length }} packages and libraries · {{ undeclared.length }} undeclared ·
          {{ pkg.unusedDeps?.length ?? 0 }} declared, not imported
        </span>
      </h2>
      <table v-if="pkg.imports.length" class="sm-ov-table sm-ov-wide">
        <thead>
          <tr>
            <th>Imports</th>
            <th class="n">Modules</th>
            <th class="n">Sites</th>
            <th>Declared</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="i in pkg.imports" :key="i.target.id">
            <td>
              <a v-if="i.target.kind === 'package'" href="#" @click.prevent="open(i.target)">
                {{ i.target.label }}
              </a>
              <span v-else>{{ i.target.label }}</span>
              <span v-if="i.typeOnly" class="sm-tag">types only</span>
            </td>
            <td class="n">{{ fmt(i.modules) }}</td>
            <td class="n">{{ fmt(i.sites) }}</td>
            <td>
              <span v-if="i.declared === 'self'" class="sm-muted">{{ i.scope }}</span>
              <span v-else-if="i.declared === 'ancestor'" class="sm-muted">
                by an enclosing package
              </span>
              <b v-else>undeclared</b>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-else class="sm-muted">No imports found.</p>
      <div v-if="pkg.unusedDeps?.length || pkg.importedBy?.length" class="sm-ov-cols">
        <div v-if="pkg.unusedDeps?.length">
          <h3>
            Declared, not imported
            <span class="sm-muted">
              {{ pkg.unusedDeps.length }} · unused, or used by tooling and config
            </span>
          </h3>
          <ul class="sm-list">
            <li v-for="(d, i) in pkg.unusedDeps" :key="i">
              <span>{{ d.target.label }}</span>
              <code class="sm-muted">{{ d.scope }}</code>
            </li>
          </ul>
        </div>
        <div v-if="pkg.importedBy?.length">
          <h3>
            Imported by
            <span class="sm-muted">{{ pkg.importedBy.length }} packages</span>
          </h3>
          <ul class="sm-list">
            <li v-for="d in pkg.importedBy" :key="d.source.id">
              <a href="#" @click.prevent="open(d.source)">{{ d.source.label }}</a>
              <span class="sm-muted">{{ d.modules }} modules</span>
            </li>
          </ul>
        </div>
      </div>
    </section>
    <section v-if="pkg?.calls" class="sm-ov-sec" data-testid="system-model-calls">
      <h2>
        Calls
        <span class="sm-muted">
          from SCIP · into {{ pkg.calls.length }} packages and libraries · from
          {{ pkg.calledBy?.length ?? 0 }} packages
        </span>
      </h2>
      <div class="sm-ov-cols">
        <div>
          <h3>Calls into</h3>
          <table v-if="pkg.calls.length" class="sm-ov-table">
            <thead>
              <tr>
                <th>Package</th>
                <th class="n">Call sites</th>
                <th class="n">Modules</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(c, i) in pkg.calls.slice(0, 25)" :key="i">
                <td>
                  <a v-if="c.target.kind === 'package'" href="#" @click.prevent="open(c.target)">
                    {{ c.target.label }}
                  </a>
                  <span v-else>{{ c.target.label }}</span>
                  <code v-if="c.version" class="sm-muted">{{ c.version }}</code>
                </td>
                <td class="n">{{ fmt(c.calls) }}</td>
                <td class="n">{{ fmt(c.modules) }}</td>
              </tr>
            </tbody>
          </table>
          <p v-else class="sm-muted">No calls out of the package.</p>
        </div>
        <div>
          <h3>Called from</h3>
          <table v-if="pkg.calledBy?.length" class="sm-ov-table">
            <thead>
              <tr>
                <th>Package</th>
                <th class="n">Call sites</th>
                <th class="n">Modules</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(c, i) in pkg.calledBy.slice(0, 25)" :key="i">
                <td>
                  <a href="#" @click.prevent="open(c.source)">{{ c.source.label }}</a>
                </td>
                <td class="n">{{ fmt(c.calls) }}</td>
                <td class="n">{{ fmt(c.modules) }}</td>
              </tr>
            </tbody>
          </table>
          <p v-else class="sm-muted">No package calls into this one.</p>
        </div>
      </div>
    </section>
    <section v-else-if="!pkg && level?.tools.length" class="sm-ov-sec">
      <h2>Tools</h2>
      <p class="sm-chips">
        <span v-for="t in level.tools" :key="t.tool.id" class="sm-chip">
          {{ t.tool.label }}
          <b>{{ t.packages }} pkg</b>
        </span>
      </p>
    </section>

    <section v-if="pkg && (pkg.tools.length || pkg.realizes.length)" class="sm-ov-sec sm-ov-cols">
      <div v-if="pkg.tools.length">
        <h2>Tools</h2>
        <ul class="sm-list">
          <li v-for="t in pkg.tools" :key="t.tool.id">
            <span>{{ t.tool.label }}</span>
            <span class="sm-muted">{{ t.roles.join(', ') }}</span>
          </li>
        </ul>
      </div>
      <div v-if="pkg.realizes.length">
        <h2>Capabilities</h2>
        <ul class="sm-list">
          <li v-for="c in pkg.realizes" :key="c.id">
            <a v-if="linkOf(c)" :href="linkOf(c)" target="_blank">{{ c.label }}</a>
            <span v-else>{{ c.label }}</span>
          </li>
        </ul>
      </div>
    </section>
  </div>
</template>

<style>
.sm-overview {
  font-size: 13px;
  line-height: 1.45;
}
.sm-overview h2 {
  font-size: 15px;
  font-weight: 600;
  margin: 0 0 10px;
}
.sm-overview h3 {
  font-size: 12px;
  font-weight: 600;
  margin: 0 0 4px;
  text-transform: capitalize;
}
.sm-ov-sec {
  padding: 16px 0;
  border-top: 1px solid var(--d-border, #e3e5ea);
}
.sm-ov-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 28px;
  margin-bottom: 10px;
}
.sm-ov-stats div {
  display: flex;
  flex-direction: column;
}
.sm-ov-stats b {
  font-size: 20px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.sm-ov-stats span {
  opacity: 0.65;
  font-size: 11.5px;
}
.sm-ov-cols {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 12px 32px;
  align-items: start;
}
.sm-ov-map {
  margin: 12px 0;
}
.sm-ov-table {
  border-collapse: collapse;
  width: 100%;
}
.sm-ov-table th {
  text-align: left;
  font-weight: 600;
  font-size: 11.5px;
  opacity: 0.7;
  padding: 3px 8px 3px 0;
  border-bottom: 1px solid var(--d-border, #e3e5ea);
}
.sm-ov-table td {
  padding: 3px 8px 3px 0;
  vertical-align: top;
}
.sm-ov-table .n {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.sm-ov-table code {
  font-size: 11.5px;
  word-break: break-all;
}
.sm-ov-barcell {
  width: 35%;
}
.sm-ov-barcell .sm-bar {
  display: block;
  margin-top: 6px;
}
.sm-overview .sm-tag {
  font-size: 10px;
  border: 1px solid currentColor;
  border-radius: 3px;
  padding: 0 3px;
  margin-left: 4px;
  opacity: 0.75;
}
.sm-overview .sm-muted {
  opacity: 0.6;
  font-weight: 400;
}
.sm-overview .sm-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin: 0;
}
.sm-overview .sm-chip {
  border: 1px solid var(--d-border, #d5d8de);
  border-radius: 10px;
  padding: 0 6px;
  font-size: 11.5px;
}
.sm-overview .sm-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.sm-overview .sm-list li {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}
.sm-overview .sm-bar {
  height: 5px;
  border-radius: 3px;
  background: var(--d-border, #eceef2);
}
.sm-overview .sm-bar i {
  display: block;
  height: 100%;
  border-radius: 3px;
  background: currentColor;
  opacity: 0.45;
}
.sm-overview .sm-error {
  color: #b42318;
}
</style>
