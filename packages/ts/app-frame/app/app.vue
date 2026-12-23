<script setup lang="ts">
const appConfig = useAppConfig()
useHead({ title: appConfig.product.name })
</script>

<template>
  <UApp>
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
    <DsToast />
    <DsConfirmDialog />
  </UApp>
</template>
