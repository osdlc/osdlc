/**
 * The public surface: every export of each entry point says what it is in
 * TSDoc, which the shipped `.d.ts` files carry to an editor, and the main
 * entry and `./testing` export exactly these names, as tests/outside.test.ts
 * pins `./plugin`.
 * A name added here is a minor release; one removed is a breaking one.
 */
import { readFileSync } from 'node:fs'

import { expect, test } from 'vitest'

import * as main from '../src/index.ts'
import { apiOf } from './api.ts'

test.each(['index', 'plugin', 'testing'] as const)('every export of %s has TSDoc', (entry) => {
  expect(
    apiOf(entry)
      .filter((item) => item.docs.trim() === '')
      .map((item) => item.name),
  ).toEqual([])
})

test('the main entry exports these values', () => {
  expect(Object.keys(main).sort()).toEqual([
    'AGENT_HISTORY_PLUGIN',
    'AGENT_WORKTREE',
    'BUILT_IN_PLUGINS',
    'BUILT_IN_VARS',
    'CARGO_PLUGIN',
    'CLOSE_TERMINALS',
    'CORE_LEGEND',
    'COST_DESCRIPTIONS',
    'CURSOR_IN_USE',
    'CURSOR_PLUGIN',
    'CURSOR_STATE_UNREADABLE',
    'CURSOR_UNKNOWN_WORKSPACE',
    'CURSOR_WORKTREES',
    'CommandFailed',
    'DEFAULT_AGENT_FOLDERS',
    'DEFAULT_IDLE_HOURS',
    'DEFAULT_MAX_ENTRIES',
    'DEFAULT_SELECTION',
    'DELETE_LIMIT_MS',
    'DELETE_OUTCOMES',
    'DESCRIPTOR_SCHEMA_URL',
    'DESCRIPTOR_VERSION',
    'DISCARD_USER_DATA',
    'DOCKER_BUILD_CACHE',
    'DOCKER_IMAGE',
    'DOCKER_PLUGIN',
    'DOCKER_VOLUME',
    'DROP_REASONS',
    'DUPLICATE_ENTRY',
    'DescriptorCandidateSchema',
    'DescriptorError',
    'DescriptorLoadError',
    'DescriptorRecordSchema',
    'DescriptorSchema',
    'ExplainedError',
    'FOLDER_UNREADABLE',
    'FatalRun',
    'HOOKS',
    'HOOK_LIMIT_MS',
    'HookTimeout',
    'IN_USE',
    'JETBRAINS_PLUGIN',
    'LEVELS',
    'MEASURE_BUDGET_MS',
    'NODE_PLUGIN',
    'NO_PRUNE_TOOL',
    'OLLAMA_IN_USE',
    'OLLAMA_MODEL',
    'OLLAMA_PLUGIN',
    'OLLAMA_PS_FAILED',
    'OLLAMA_UNREACHABLE',
    'OLLAMA_USE_UNKNOWN',
    'ORCA_BUNDLE_CLI',
    'ORCA_PLUGIN',
    'OSES',
    'OUTSIDE_ROOTS',
    'PERSONAL_FOLDERS',
    'PLAN_VERSION',
    'PLUGIN_API',
    'PackageError',
    'PackageLoadError',
    'PlanSchema',
    'ProjectEntrySchema',
    'RECEIPT_VERSION',
    'RUN_LIMIT_MS',
    'RUN_OUTCOMES',
    'ReceiptSchema',
    'SHIPPED_DESCRIPTORS',
    'SelectionError',
    'StalePlan',
    'TOOLCHAINS_PLUGIN',
    'UNMEASURED',
    'VAR_COMMAND_LIMIT_MS',
    'VAR_FILE_LIMIT_BYTES',
    'VERSION',
    'VSCODE_IN_USE',
    'VSCODE_PLUGIN',
    'VSCODE_STATE_UNREADABLE',
    'VSCODE_UNKNOWN_WORKSPACE',
    'agentFoldersOf',
    'agentHistoryDefinition',
    'cargoPlugin',
    'checkSelection',
    'clean',
    'commandHasName',
    'containedIn',
    'coveredBy',
    'cursorPlugin',
    'cursorUserDir',
    'decide',
    'decidePlan',
    'definePlugin',
    'descriptorIssues',
    'descriptorJsonSchema',
    'descriptorPlugin',
    'dockerPlugin',
    'fillTemplate',
    'findDescriptors',
    'findPlugins',
    'fromLegend',
    'gitDefinitionWith',
    'gitPlugin',
    'globMatches',
    'idleHoursOr',
    'idleHoursSetting',
    'inspect',
    'jetbrainsPlugin',
    'legendEntry',
    'loadDescriptors',
    'loadPackages',
    'loadPlugins',
    'nodePlugin',
    'ollamaPlugin',
    'orcaPlugin',
    'osOf',
    'outcomeOf',
    'outsideHomeNote',
    'packageEntries',
    'packageRoots',
    'parseDescriptor',
    'parsePlan',
    'pathProblem',
    'plan',
    'pluginKit',
    'present',
    'readDescriptor',
    'readPlan',
    'recheck',
    'resolveVars',
    'runOutcome',
    'shellQuote',
    'skipReason',
    'spares',
    'summarize',
    'summaryText',
    'survey',
    'toolchainsDefinition',
    'toolchainsPlugin',
    'vscodePlugin',
    'vscodeUserDir',
    'withTodo',
    'writePlan',
    'writeReceipt',
    'z',
  ])
})

test('the main entry exports these types', () => {
  expect(
    apiOf('index')
      .filter((item) => !item.value)
      .map((item) => item.name),
  ).toEqual([
    'ArtifactOptions',
    'Candidate',
    'CandidateFields',
    'CleanEvent',
    'CleanOptions',
    'CostDescription',
    'Ctx',
    'CursorOptions',
    'Decision',
    'DeleteOutcome',
    'DeleteResult',
    'Descriptor',
    'DescriptorCandidate',
    'DescriptorOptions',
    'DescriptorProblem',
    'DescriptorRecord',
    'DescriptorSettings',
    'DescriptorSource',
    'DescriptorSources',
    'Detection',
    'DockerOptions',
    'DropReason',
    'Dropped',
    'Explanation',
    'FoundDescriptors',
    'GitPluginOptions',
    'GrantedFor',
    'Hook',
    'Idle',
    'Inspection',
    'JetbrainsOptions',
    'Kit',
    'KitOptions',
    'KitRunOptions',
    'KitRunResult',
    'Legend',
    'Level',
    'Loaded',
    'LoadedDescriptor',
    'LoadedModel',
    'LoadedPackage',
    'MaybePromise',
    'MountOptions',
    'NotifyResult',
    'Objection',
    'OllamaModel',
    'OllamaOptions',
    'OrcaOptions',
    'OrcaRecord',
    'Os',
    'PackageEntry',
    'PackageFailure',
    'Packages',
    'PartIdleHours',
    'PathCandidate',
    'Plan',
    'Plugin',
    'PluginDefinition',
    'PluginInit',
    'PluginState',
    'ProjectEntry',
    'Receipt',
    'RefCandidate',
    'ResultCard',
    'ResultOutcome',
    'ResultRow',
    'ResultSection',
    'ResultSummary',
    'Root',
    'RunCtx',
    'RunOutcome',
    'Running',
    'Selection',
    'SettingSource',
    'Step',
    'SummaryOptions',
    'Survey',
    'SurveyEvent',
    'SurveyOptions',
    'Tally',
    'Tilde',
    'TodoItem',
    'ToolchainsOptions',
    'VarSource',
    'VarValue',
    'Vars',
    'VarsAt',
    'VscodeOptions',
  ])
})

test('./testing exports these values and types', () => {
  expect(apiOf('testing').map((item) => item.name)).toEqual([
    'FakeAnswers',
    'FakeKitCall',
    'FakeKitRunner',
    'FakeProcesses',
    'SUITE_DELETE_LIMIT_MS',
    'TempHome',
    'ageTree',
    'contractSuite',
    'fakeContext',
    'fakeProcesses',
    'fakeRunner',
    'tempHome',
  ])
})

test('./plugin and ./testing are stable: nothing in them is experimental', () => {
  for (const entry of ['plugin', 'testing'] as const) {
    expect(
      apiOf(entry)
        .filter((item) => item.tags.includes('experimental'))
        .map((item) => item.name),
    ).toEqual([])
  }
})

test("the README's experimental list is the main entry's @experimental items", () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
  const section = /^### Experimental items\n([\s\S]*?)\n## /m.exec(readme)?.[1]
  expect(section).toBeDefined()
  const listed = section!
    .split(/\n(?=- )/)
    .filter((item) => item.startsWith('- '))
    .flatMap((item) => [...item.matchAll(/`([A-Za-z_]\w*)`/g)].map((m) => m[1]!))
  // The list names a few stable exports, and an option, beside the experimental ones.
  const mentioned = new Set([
    'Plan',
    'Receipt',
    'plan',
    'clean',
    'grantedFor',
    'readDescriptor',
    'parseDescriptor',
    'descriptorPlugin',
  ])
  const api = apiOf('index')
  for (const name of mentioned)
    expect(api.find((item) => item.name === name)?.tags ?? []).not.toContain('experimental')
  expect([...new Set(listed.filter((name) => !mentioned.has(name)))].sort()).toEqual(
    api.filter((item) => item.tags.includes('experimental')).map((item) => item.name),
  )
})
