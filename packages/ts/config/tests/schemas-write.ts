/**
 * Writes `schemas/project.json` and `schemas/portfolio.json` from the source.
 *
 *   pnpm --filter @osdlc/config schemas:write
 */
import { writeFileSync } from 'node:fs'

import { SCHEMA_FILES } from './schemas.ts'

for (const { path, text } of SCHEMA_FILES) writeFileSync(path, text)
