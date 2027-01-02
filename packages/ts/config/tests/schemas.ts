/**
 * The checked-in JSON Schemas and what they are generated from.
 * `schemas-write.ts` writes them and `schemas.test.ts` fails when one is
 * stale, so the two share this list.
 */
import { join } from 'node:path'

import { portfolioJsonSchema, projectJsonSchema } from '../src/schemas.ts'

const DIR = join(import.meta.dirname, '../schemas')

/** Each schema file, with the text it must hold. */
export const SCHEMA_FILES: readonly { path: string; text: string }[] = [
  { path: join(DIR, 'project.json'), text: render(projectJsonSchema()) },
  { path: join(DIR, 'portfolio.json'), text: render(portfolioJsonSchema()) },
]

function render(schema: Record<string, unknown>): string {
  return `${JSON.stringify(schema, null, 2)}\n`
}
