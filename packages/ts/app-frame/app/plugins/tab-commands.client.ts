// Client-only boot plugin: registers the peer-tab commands (`useTabSources.ts`)
// once per app session, like `command-palette.client.ts`.
import { TAB_COMMANDS } from '../composables/useTabSources'

export default defineNuxtPlugin(() => {
  const platform = usePlatform()
  for (const command of TAB_COMMANDS) {
    if (!platform.commands.some((c) => c.id === command.id)) platform.commands.push(command)
  }
})
