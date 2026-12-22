/** The `pack-schema` command line. Everything it does is in `app.ts`. */
import { runMain } from '@osdlc/cli-tool'
import { app } from './app.ts'

await runMain(app.main, { name: 'pack-schema' })
