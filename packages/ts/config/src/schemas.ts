/**
 * The JSON Schemas of the two files, built from the same schemas the reader
 * checks with. `schemas/project.json` and `schemas/portfolio.json` are these,
 * checked in; a test fails when they are stale.
 */

import { z } from 'zod'

import { PortfolioSchema } from './portfolio.ts'
import { SPEC_VERSION } from './project.ts'
import { PROJECT_SECTIONS } from './sections.ts'

/** The section meta that `.meta()` carries and a JSON Schema does not hold. */
const SECTION_META = ['category', 'consumers', 'layers', 'applies_via', 'enforcement', 'runs_in']

/**
 * The JSON Schema of what a file may hold: the input side, with descriptions
 * and defaults. `jsonSchemaOf` in `@osdlc/config-layers` drops the
 * descriptions, which an editor shows, so this calls zod itself and removes
 * only the section meta.
 */
function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  const raw = z.toJSONSchema(schema, { unrepresentable: 'any', io: 'input' })
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(strip)
    if (value === null || typeof value !== 'object') return value
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !SECTION_META.includes(key))
        .map(([key, inner]) => [key, strip(inner)]),
    )
  }
  const { $schema: _draft, ...rest } = strip(raw) as Record<string, unknown>
  return rest
}

const BASE = 'https://raw.githubusercontent.com/osdlc/osdlc/main/packages/ts/config/schemas'

const version = {
  type: 'integer',
  minimum: 1,
  maximum: SPEC_VERSION,
  description:
    'The version of the osdlc config spec this file follows. A file with none is version 1.',
}

/** Notes and reusable values: never read and never reported. */
const extensions = { '^x-': {} }

/**
 * The JSON Schema of `osdlc/project.yaml`. Other top-level keys are allowed,
 * since a tool may keep its own section in the file.
 * @experimental
 */
export function projectJsonSchema(): Record<string, unknown> {
  const body = jsonSchemaOf(
    z.object(Object.fromEntries(PROJECT_SECTIONS.map((s) => [s.key, s.schema]))),
  )
  const { properties, ...rest } = body as { properties?: Record<string, unknown> }
  return {
    ...rest,
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: `${BASE}/project.json`,
    title: 'osdlc project file',
    description:
      'osdlc/project.yaml: what a project is and how work is done in it. Every key is optional.',
    type: 'object',
    properties: { version, ...properties },
    patternProperties: extensions,
    additionalProperties: true,
  }
}

/**
 * The JSON Schema of `osdlc/portfolio.yaml`.
 * @experimental
 */
export function portfolioJsonSchema(): Record<string, unknown> {
  const body = jsonSchemaOf(PortfolioSchema)
  const { properties, ...rest } = body as { properties?: Record<string, unknown> }
  return {
    ...rest,
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: `${BASE}/portfolio.json`,
    title: 'osdlc portfolio file',
    description: 'osdlc/portfolio.yaml: the repositories managed together.',
    type: 'object',
    properties: { version, ...properties },
    patternProperties: extensions,
    additionalProperties: false,
  }
}
