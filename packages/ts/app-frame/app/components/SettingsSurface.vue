<script setup lang="ts">
// @experimental
/**
 * The Settings surface: a 170px nav of section rows beside a scrolling pane
 * holding one section (`m7`'s `.setbody` = `.setnav` + `.setpane`).
 *
 * One implementation, two containers: `pages/settings.vue` mounts it in a
 * settings window and `ShellSurfaceModal` in a browser modal. Nothing here
 * knows which, so the nav exists once and the two containers cannot drift.
 *
 * This component holds no list of sections. Every section, the frame's own
 * included (`plugins/settings.client.ts`), arrives through the public
 * `registerSettings` and is ordered by `order`. A section is either a
 * `component` or a `namespace` + `schema` pair that `SettingsZodSection`
 * renders against the settings transport.
 *
 * `?section=` lives in the address bar for a settings window and nowhere
 * visible for a modal, so it is the `query` prop plus an `update:query` event
 * and each container binds it to what it has.
 */
const props = defineProps<{
  /** The surface's requested query. `section` selects a pane. */
  query?: Record<string, string>
}>()

const emit = defineEmits<{ 'update:query': [Record<string, string>] }>()

const sections = useSettingsSections(useHiddenSettings())
const access = useAccess()

/**
 * The active section id: the query's `section` when it is registered, else the
 * first section, so a deep link naming a retired section does not render an
 * empty pane. The query itself is not rewritten, so it still shows what was
 * asked for.
 */
const activeId = computed(() => {
  const requested = String(props.query?.section ?? '')
  const list = sections.value
  if (requested && list.some((section) => section.id === requested)) return requested
  return list[0]?.id ?? ''
})

const active = computed(() => sections.value.find((section) => section.id === activeId.value))

function open(id: string) {
  emit('update:query', { ...props.query, section: id })
}
</script>

<template>
  <div class="settings-window" data-settings-window>
    <div v-if="sections.length" class="settings-window__body">
      <!-- `.setnav{width:170px;background:#ebebef;border-right:1px solid #dedee3;
           padding:10px 8px}` -->
      <nav class="settings-window__nav" data-settings-nav aria-label="Settings sections">
        <button
          v-for="section in sections"
          :key="section.id"
          type="button"
          class="settings-window__nav-row"
          :class="{ 'settings-window__nav-row--on': section.id === activeId }"
          :data-settings-nav-row="section.id"
          :data-settings-nav-on="section.id === activeId ? 'true' : 'false'"
          :aria-current="section.id === activeId ? 'page' : undefined"
          @click="open(section.id)"
        >
          <UIcon
            :name="section.icon ?? 'i-lucide-sliders-horizontal'"
            class="settings-window__nav-icon"
          />
          {{ section.title }}
        </button>
      </nav>

      <!-- `.setpane{flex:1;overflow:auto;padding:18px 22px 26px}` -->
      <div class="settings-window__pane" data-settings-pane :data-settings-active="activeId">
        <!-- A disabled fieldset turns off every native control inside it, the
             Save button included, whatever component drew them. -->
        <fieldset
          v-if="active"
          class="settings-window__fieldset"
          :disabled="access.readOnly.value"
          :data-settings-read-only="access.readOnly.value ? '' : undefined"
        >
          <p
            v-if="access.ready.value && access.readOnly.value"
            class="settings-window__hint"
            data-settings-view-only
          >
            View only: these settings cannot be changed from this link.
          </p>
          <component :is="active.component as any" v-if="active.component" />
          <template v-else-if="active.namespace && active.schema">
            <h4 class="settings-window__title">{{ active.title }}</h4>
            <p v-if="active.description" class="settings-window__hint">
              {{ active.description }}
            </p>
            <SettingsZodSection
              :namespace="active.namespace"
              :schema="active.schema"
              :field-requires="active.fieldRequires"
              :field-labels="active.fieldLabels"
            />
          </template>
        </fieldset>
      </div>
    </div>

    <DsEmptyState
      v-else
      icon="i-lucide-settings"
      title="No settings yet."
      description="No experiences or shell modules have registered a settings section."
    />
  </div>
</template>

<style scoped>
.settings-window {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

/* `.setbody{flex:1;display:flex;min-height:0}` */
.settings-window__body {
  display: flex;
  flex: 1;
  min-height: 0;
}

.settings-window__nav {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  gap: 2px;
  width: 170px;
  padding: 10px 8px;
  border-right: 1px solid var(--ds-border);
  background: var(--ds-bg-rail);
}

/* `.setnav button{display:flex;align-items:center;gap:9px;padding:7px 10px;
   border-radius:8px;font-size:13px;color:var(--fg2);text-align:left}` */
.settings-window__nav-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 10px;
  border: 0;
  border-radius: var(--ds-radius-control);
  background: transparent;
  color: var(--ds-text-secondary);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.settings-window__nav-row:hover {
  background: var(--ds-bg-hover);
  color: var(--ds-text-primary);
}

/* `.setnav button.on{background:var(--accent);color:#fff}` — the solid
   selection pair, which is what `--ds-menu-selected-*` exists for. */
.settings-window__nav-row--on,
.settings-window__nav-row--on:hover {
  background: var(--ds-menu-selected-bg);
  color: var(--ds-menu-selected-fg);
}

.settings-window__nav-icon {
  width: 15px;
  height: 15px;
  flex: 0 0 auto;
}

.settings-window__pane {
  flex: 1;
  min-width: 0;
  overflow: auto;
  padding: 18px 22px 26px;
  background: var(--ds-bg-stage);
}

.settings-window__fieldset {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.settings-window__title {
  margin: 0 0 4px;
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.1px;
  color: var(--ds-text-primary);
}

.settings-window__hint {
  margin: 0 0 14px;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--ds-text-label);
}
</style>
