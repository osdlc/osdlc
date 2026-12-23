import { ref, type Ref } from 'vue'

// Nuxt's `useState` is a free identifier the app's auto-imports supply.
// One ref per key, as Nuxt keeps it.
const nuxtState = new Map<string, Ref<unknown>>()
export const useState = (key: string, init: () => unknown) => {
  if (!nuxtState.has(key)) nuxtState.set(key, ref(init()))
  return nuxtState.get(key)!
}
