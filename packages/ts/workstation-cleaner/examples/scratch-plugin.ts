// The plugin the README's Phases section shows, as it shows it.
import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

import { PLUGIN_API, definePlugin, z } from '@osdlc/workstation-cleaner/plugin'

export default definePlugin({
  name: 'scratch',
  api: PLUGIN_API,
  // The core refuses a root that is not absolute.
  settings: z.object({ dir: z.string().refine(isAbsolute, 'dir must be an absolute path') }),
  create: ({ settings, kit }) => ({
    name: 'scratch',
    detect: () => true,
    roots: () => [settings.dir],
    discover: () => {
      const out = join(settings.dir, 'out')
      return existsSync(out) ? [kit.candidate({ kind: 'scratch', path: out, why: 'built' })] : []
    },
    delete: (c, ctx) => kit.remove(c.path!, ctx),
  }),
})
