/**
 * The sections of `osdlc/project.yaml`, one per top-level key, as
 * `@osdlc/config-layers` sections. The reader checks a file against them and
 * the JSON Schema is generated from them. A tool that keeps its own section in
 * the project file defines it the same way and passes it to the reader.
 *
 * The schemas hold no transform and trim nothing, so the JSON Schema states
 * what a file may hold. Two rules are the reader's alone, since a JSON Schema
 * cannot state them: an address must read as a URL, and the checks between
 * entries. `./project.ts` turns a checked file into one shape.
 */

import { defineConfigSection } from '@osdlc/config-layers'
import { z } from 'zod'

import {
  ADDRESS_PATTERN,
  COMMAND_PATTERN,
  NAME,
  PROJECT_PATH_PATTERN,
  RECORD_KIND,
  TEXT_PATTERN,
  projectPathProblem,
} from './names.ts'
import type { ProblemKind } from './problems.ts'

/** Mark an issue with the spec's problem kind, which `./project.ts` reads back. */
function refuse(ctx: z.RefinementCtx, kind: ProblemKind, message: string): void {
  ctx.addIssue({ code: 'custom', message, params: { kind } })
}

/** One line of text: not empty, no line break, and no whitespace at either end. */
const text = z
  .string()
  .regex(new RegExp(TEXT_PATTERN, 'u'), 'one line, with no space at either end')
  .meta({ pattern: TEXT_PATTERN })

/** A command: any text that holds a character other than whitespace. It may span lines. */
const command = z
  .string()
  .regex(new RegExp(COMMAND_PATTERN, 'u'), 'a command cannot be empty')
  .meta({ pattern: COMMAND_PATTERN })

/**
 * An `http` or `https` address with no whitespace, which reads as a URL. The
 * pattern is the part a JSON Schema can state; whether it reads as a URL is
 * checked only here. One fault is reported, not one for each check.
 */
const ADDRESS = new RegExp(ADDRESS_PATTERN, 'u')
const link = z
  .string()
  .superRefine((value, ctx) => {
    if (!ADDRESS.test(value) || !URL.canParse(value)) {
      refuse(ctx, 'invalid', 'not an `http` or `https` address that parses as a URL')
    }
  })
  .meta({ pattern: ADDRESS_PATTERN })

/** A name: lowercase words joined by `-`. */
const name = z
  .string()
  .superRefine((value, ctx) => {
    if (!NAME.test(value)) refuse(ctx, 'invalid_name', 'a name is lowercase words joined by `-`')
  })
  .meta({ pattern: NAME.source })

/**
 * A path that starts at the project root and stays inside it.
 * @experimental
 */
export const projectPath = z
  .string()
  .superRefine((value, ctx) => {
    const problem = projectPathProblem(value)
    if (problem !== null) refuse(ctx, 'invalid_path', problem)
  })
  .meta({ pattern: PROJECT_PATH_PATTERN })

/** A map whose keys are names. */
function namedMap<V extends z.ZodType>(value: V) {
  return z
    .record(z.string(), value)
    .superRefine((map, ctx) => {
      for (const key of Object.keys(map)) {
        if (!NAME.test(key)) {
          ctx.addIssue({
            code: 'custom',
            message: 'a name is lowercase words joined by `-`',
            path: [key],
            params: { kind: 'invalid_name' },
          })
        }
      }
    })
    .meta({ propertyNames: { pattern: NAME.source } })
}

const PROJECT_ONLY = {
  layers: ['project'],
  applies_via: 'read',
  runs_in: ['cli', 'agent'],
} as const
const PROJECT_AND_LOCAL = {
  layers: ['project', 'local'],
  applies_via: 'read',
  runs_in: ['cli', 'agent'],
} as const

/**
 * `slug`: the project's short name.
 * @experimental
 */
export const slugSection = defineConfigSection({
  key: 'slug',
  schema: name
    .optional()
    .describe(
      "The project's short name: lowercase words joined by `-`. When unset, it is the name of the project root's folder.",
    ),
  meta: {
    category: 'identity',
    consumers: ['src/load.ts#loadProject'],
    enforcement: 'enforced',
    ...PROJECT_ONLY,
    layers: [...PROJECT_ONLY.layers],
    runs_in: [...PROJECT_ONLY.runs_in],
  },
})

/**
 * `description`: one line, for a project with no package manifest.
 * @experimental
 */
export const descriptionSection = defineConfigSection({
  key: 'description',
  schema: text
    .optional()
    .describe(
      'One line that says what the project is. Write it only for a project with no package manifest; otherwise the manifest says it.',
    ),
  meta: {
    category: 'identity',
    consumers: ['src/project.ts#checkProject'],
    enforcement: 'recorded',
    ...PROJECT_ONLY,
    layers: [...PROJECT_ONLY.layers],
    runs_in: [...PROJECT_ONLY.runs_in],
  },
})

/**
 * `links`: where the project's docs, boards and other pages are.
 * @experimental
 */
export const linksSection = defineConfigSection({
  key: 'links',
  schema: namedMap(link)
    .default({})
    .describe(
      "Where the project's pages are: each entry is a name and an `http` or `https` address, such as `docs`.",
    ),
  meta: {
    category: 'identity',
    consumers: ['src/project.ts#checkProject'],
    enforcement: 'recorded',
    ...PROJECT_ONLY,
    layers: [...PROJECT_ONLY.layers],
    runs_in: [...PROJECT_ONLY.runs_in],
  },
})

const corpus = z
  .object({
    path: projectPath
      .default('osdlc/corpus')
      .describe(
        "The folder that holds the project's written records as files. It is a corpus: its root file says which kinds of record it holds.",
      ),
    elsewhere: z
      .record(z.string(), text)
      .superRefine((map, ctx) => {
        for (const key of Object.keys(map)) {
          if (!RECORD_KIND.test(key)) {
            ctx.addIssue({
              code: 'custom',
              message:
                'a record kind is spelled as its pack spells it: lowercase words joined by `_`',
              path: [key],
              params: { kind: 'invalid_name' },
            })
          }
        }
      })
      .meta({ propertyNames: { pattern: RECORD_KIND.source } })
      .default({})
      .describe(
        'Each kind of record that is not kept as files, by the name its pack gives it, and the system that holds it: `work_item: github`.',
      ),
  })
  .strict()
  .prefault({})
  .describe("The project's written records: its plans, decisions, standards and tasks.")

/**
 * `data`: what the project keeps, starting with its corpus of records.
 * @experimental
 */
export const dataSection = defineConfigSection({
  key: 'data',
  schema: z
    .object({ corpus })
    .strict()
    .prefault({})
    .describe('What the project keeps. Version 1 has one entry, `corpus`.'),
  meta: {
    category: 'data',
    consumers: ['src/load.ts#loadProject'],
    enforcement: 'enforced',
    ...PROJECT_ONLY,
    layers: [...PROJECT_ONLY.layers],
    runs_in: [...PROJECT_ONLY.runs_in],
  },
})

const step = z.union([
  command.describe('A command, run with the project root as its working folder.'),
  z
    .object({ run: name.describe('The workflow to run at this step.') })
    .strict()
    .describe('Runs another workflow of this file.'),
])

const workflow = z.union([
  z.array(step).describe('The steps, in order.'),
  z
    .object({
      task: text.describe("The task's name, as the project's task runner spells it."),
    })
    .strict()
    .describe('Points to a task in the task runner, so the command is written once.'),
])

/**
 * `workflows`: named lists of commands.
 * @experimental
 */
export const workflowsSection = defineConfigSection({
  key: 'workflows',
  schema: namedMap(workflow)
    .default({})
    .describe(
      'Named lists of commands. `setup`, `check`, `test`, `build` and `deploy` are roles that a tool or an agent runs without knowing the project. Any other name is the project’s own.',
    ),
  meta: {
    category: 'work',
    consumers: ['src/project.ts#workflowPlan'],
    enforcement: 'read',
    ...PROJECT_AND_LOCAL,
    layers: [...PROJECT_AND_LOCAL.layers],
    runs_in: [...PROJECT_AND_LOCAL.runs_in],
  },
})

/**
 * `profiles`: named agent setups.
 * @experimental
 */
export const profilesSection = defineConfigSection({
  key: 'profiles',
  schema: namedMap(z.array(text).min(1))
    .default({})
    .describe(
      'Named agent setups. Each is a list of agent references such as `claude/sonnet`, tried in order. Workflows and tools refer to a profile by its name.',
    ),
  meta: {
    category: 'work',
    consumers: ['src/project.ts#checkProject'],
    enforcement: 'read',
    ...PROJECT_AND_LOCAL,
    layers: [...PROJECT_AND_LOCAL.layers],
    runs_in: [...PROJECT_AND_LOCAL.runs_in],
  },
})

const toolNames = z.union([text, z.array(text).min(1)])

const tool = z.union([
  toolNames.describe('The tool, or a list of tools in order of preference.'),
  z
    .object({
      use: toolNames.describe('The tool, or a list of tools in order of preference.'),
      docs: link.optional().describe('Where its documentation is.'),
      skill: text.optional().describe('The skill that teaches an agent to use it.'),
      command: text.optional().describe('How to start it, when that is not its name.'),
    })
    .strict(),
])

/**
 * `tools`: which tool does each job.
 * @experimental
 */
export const toolsSection = defineConfigSection({
  key: 'tools',
  schema: namedMap(tool)
    .default({})
    .describe(
      'Which tool does each job. The spec publishes the standard job names, such as `code-search`, and a project may add its own.',
    ),
  meta: {
    category: 'work',
    consumers: ['src/project.ts#toolFor'],
    enforcement: 'read',
    ...PROJECT_AND_LOCAL,
    layers: [...PROJECT_AND_LOCAL.layers],
    runs_in: [...PROJECT_AND_LOCAL.runs_in],
  },
})

/**
 * The sections of the project file, in key order.
 * @experimental
 */
export const PROJECT_SECTIONS = [
  slugSection,
  descriptionSection,
  linksSection,
  dataSection,
  workflowsSection,
  profilesSection,
  toolsSection,
] as const
