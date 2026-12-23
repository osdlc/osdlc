<script setup lang="ts">
import { moduleBaseRoute } from '../composables/useContributions'
import { useHomeExperience } from '../composables/useExperienceStrip'
import { useWindowModules } from '../composables/useShellWindow'

const appConfig = useAppConfig()
// This window's roster, not the whole registry: the same modules the strip, nav
// and status-bar count list. A card for a module the window lacks, or the viewer
// may not open, would link to a route the window-scope guard sends back to `/`.
const modules = useWindowModules()
// The registry still decides the empty state's copy: a window whose roster is
// empty while modules ARE installed has nothing of its own, which is not the
// same as a shell with nothing installed.
const platform = usePlatform()

// ── A single-experience product opens INTO its experience.
//
// A launcher grid of one card puts an extra click in front of everything. A
// host declares `appConfig.shell.homeExperience: '<module id>'` and `/` walks to
// that module's base route instead of rendering the grid.
//
// `replace`, so Back leaves the app rather than returning to a page nobody
// asked for — the same reasoning `?fn=` selection follows. Absent ⇒ the grid,
// unchanged.
//
// NOT awaited, deliberately. A top-level `await` in `<script setup>` makes the
// page an async component, which changes how EVERY host's `/` hydrates —
// including the hosts that declare no home experience and would pay for a
// feature they do not use. `ssr: false` means this runs on the client with the
// router already installed, so the un-awaited call redirects just as well.
const home = useHomeExperience()
if (home.value) {
  void navigateTo(moduleBaseRoute(home.value), { replace: true })
}
</script>

<template>
  <DsPage v-if="!home">
    <DsPageHeader :title="appConfig.product.name" :subtitle="appConfig.product.tagline" />

    <section
      v-if="modules.length"
      class="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3"
    >
      <NuxtLink
        v-for="exp in modules"
        :key="exp.id"
        :to="exp.contributes?.nav?.[0]?.to ?? moduleBaseRoute(exp)"
      >
        <DsCard :title="exp.title" :description="exp.description">
          <span class="text-xl text-(--ds-text-secondary)">
            <UIcon v-if="exp.icon" :name="exp.icon" />
          </span>
        </DsCard>
      </NuxtLink>
    </section>

    <DsEmptyState
      v-else-if="platform.experiences.length"
      icon="i-lucide-blocks"
      title="Nothing opens in this window."
      description="The installed modules belong to another kind of window, or need a permission you do not have."
    />

    <DsEmptyState
      v-else
      icon="i-lucide-blocks"
      title="The shell is running — nothing is installed in it."
      description="This product extends only the base shell layer. Add module layers to its extends list and they appear here, in the sidebar, and in the ⌘K palette."
    />
  </DsPage>
</template>
