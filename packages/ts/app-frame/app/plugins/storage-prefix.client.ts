// Client-only boot plugin: reads `appConfig.shell.storagePrefix` once, before any other plugin or
// the layout reads a persisted key. `enforce: 'pre'` runs it first.
import { setStoragePrefix } from '../utils/storagePrefix'

export default defineNuxtPlugin({
  name: 'frame:storage-prefix',
  enforce: 'pre',
  setup() {
    const config = useAppConfig() as { shell?: { storagePrefix?: string } }
    setStoragePrefix(config.shell?.storagePrefix)
  },
})
