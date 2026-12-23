/** What `mac-vm` runs: `bin/mac-vm.js` loads the built copy of this file. */

import { runMain } from '@osdlc/cli-tool'

import { makeApp } from './cli.ts'

await runMain(makeApp().main, { name: 'mac-vm' })
