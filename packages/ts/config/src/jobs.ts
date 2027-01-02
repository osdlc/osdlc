/**
 * The names the spec publishes, so every project spells a job and a role the
 * same way: the workflow roles and the standard jobs under `tools`.
 */

/**
 * The workflow names that are roles: a tool or an agent runs one without
 * knowing the project. Any other workflow name is the project's own.
 * @experimental
 */
export const WORKFLOW_ROLES = ['setup', 'check', 'test', 'build', 'deploy'] as const

/**
 * One standard job: its name, what the tool does, and how the tool is known.
 * `detected` means the tool is found in the repository, and the project
 * declares it only to choose between two. `chosen` means the team decides.
 * @experimental
 */
export interface StandardJob {
  name: string
  does: string
  source: 'detected' | 'chosen'
}

/**
 * The jobs version 1 of the spec publishes. A project may add its own.
 * @experimental
 */
export const STANDARD_JOBS: readonly StandardJob[] = [
  { name: 'package-manager', does: 'Installs dependencies', source: 'detected' },
  { name: 'task-runner', does: "Runs the project's tasks", source: 'detected' },
  { name: 'tool-manager', does: 'Installs pinned tool versions', source: 'detected' },
  { name: 'hook-manager', does: 'Wires git hooks', source: 'detected' },
  { name: 'code-graph', does: 'Answers who imports or calls what', source: 'chosen' },
  { name: 'code-search', does: 'Finds text and symbols', source: 'chosen' },
  { name: 'code-review', does: 'Reviews a pull request', source: 'chosen' },
  { name: 'checks', does: 'Runs checks and gates', source: 'chosen' },
  { name: 'pr-update', does: 'Keeps a pull request current', source: 'chosen' },
  { name: 'code-host', does: 'Hosts the repository and pull requests', source: 'chosen' },
  { name: 'tracker', does: 'Holds work items', source: 'chosen' },
  { name: 'agent', does: 'The coding agent', source: 'chosen' },
]
