<!-- The page `package-checks layer-smoke` builds in a scratch Nuxt app that extends the packed layer.
     It uses a component under its new name and one under its deprecated name, so the build proves
     that both are registered from the tarball. -->
<template>
  <UApp>
    <DsPage>
      <DsPageHeader title="Layer smoke" icon="i-lucide-check" />
      <DsCard>
        <DsButton intent="primary">New name</DsButton>
        <DButton intent="primary">Old name</DButton>
      </DsCard>
    </DsPage>
  </UApp>
</template>
