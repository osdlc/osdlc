/**
 * The devlink spec: how `dev-ports dev` recognises a dev-ports checkout and runs it.
 *
 * A checkout has `src/cli.ts` and a `package.json` named `@osdlc/dev-ports`; the installed package
 * ships no `src/`, so it never counts. A selected checkout runs `src/bin.ts` with Node, which strips the types. The cwd layer
 * stays off: only `DEV_PORTS_HOME` or `dev-ports dev link` hand off to a checkout.
 */

import { envVars } from '@osdlc/cli-tool'
import { type ToolSpec, validateSpec } from '@osdlc/cli-tool/devlink'

export const DEVLINK_SPEC: ToolSpec = validateSpec({
  name: 'dev-ports',
  marker: 'src/cli.ts',
  packageName: '@osdlc/dev-ports',
  entry: 'src/bin.ts',
  launcher: 'bin/dev-ports.js',
  runtime: 'node',
  vendorDirs: { vendor: 'dev-ports', envVars: envVars('DEV_PORTS') },
})
