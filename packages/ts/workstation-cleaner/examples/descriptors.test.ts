/**
 * The README's descriptor examples, on the descriptors the package ships:
 * read and check one, turn it into a plugin, resolve its variables, and
 * build the plugin list as the command line does.
 */
import { fileURLToPath } from 'node:url'

import { afterAll, beforeAll, expect, test, vi } from 'vitest'

import {
  BUILT_IN_PLUGINS,
  descriptorIssues,
  descriptorJsonSchema,
  descriptorPlugin,
  findPlugins,
  parseDescriptor,
} from '@osdlc/workstation-cleaner'
import { DescriptorError, readDescriptor } from '@osdlc/workstation-cleaner'
import { fillTemplate, resolveVars } from '@osdlc/workstation-cleaner'
import { pluginKit } from '@osdlc/workstation-cleaner/plugin'
import { fakeRunner, tempHome } from '@osdlc/workstation-cleaner/testing'

import { homedir } from 'node:os'
import { join } from 'node:path'
import { loadPackages, loadPlugins, packageEntries, packageRoots } from '@osdlc/workstation-cleaner'

// The README names its files as a person would, from the folder they sit in.
const shipped = fileURLToPath(new URL('../descriptors/', import.meta.url))
const before = process.cwd()
beforeAll(() => process.chdir(shipped))
afterAll(() => process.chdir(before))

test('a descriptor reads back checked; a bad one lists its problems', () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    try {
      const descriptor = readDescriptor('uv.yaml')
      console.log(Object.keys(descriptor.paths)) // [ 'cache' ]
    } catch (err) {
      // One line per problem, such as `line 8: candidates.0.path: no folder named "models" in paths`.
      if (err instanceof DescriptorError) console.error(err.issues)
    }
    expect(log).toHaveBeenCalledWith(['cache'])
    expect(error).not.toHaveBeenCalled()

    expect(() => parseDescriptor('descriptor: 1\npaths: {}\ncandidates: []\n', 'x.yaml')).toThrow(
      DescriptorError,
    )
    expect(descriptorIssues({ descriptor: 2 }).length).toBeGreaterThan(0)
    expect(descriptorJsonSchema()).toMatchObject({ title: 'workstation-cleaner descriptor' })
  } finally {
    log.mockRestore()
    error.mockRestore()
  }
})

test('a descriptor becomes a plugin definition', () => {
  const d = readDescriptor('pip.yaml')
  const plugin = descriptorPlugin('pip', d)

  expect(plugin.name).toBe('pip')
  expect(plugin.settings.parse({})).toEqual({})
})

test("a descriptor's variables resolve to its folders", async () => {
  const made = tempHome()
  const home = made.home
  try {
    const d = readDescriptor('pnpm.yaml')
    // No program is on PATH, so the `command` sources give no value.
    const kit = pluginKit('pnpm', { ...fakeRunner({}) })
    const signal = new AbortController().signal

    // prettier-ignore
    const vars = await resolveVars(d.vars ?? {}, { home, os: 'linux', env: process.env, kit, signal })
    const store = fillTemplate('${STORE}', vars, home) // { path, trusted }, or { missing }

    expect(vars.STORE?.tried.length).toBeGreaterThan(0)
    expect('path' in store || 'missing' in store).toBe(true)
  } finally {
    made.cleanup()
  }
})

test('the plugin list is built as the command line builds it', async () => {
  // The list reads the user's own descriptors: an empty home, so this machine's do not count.
  const made = tempHome()
  vi.stubEnv('HOME', made.home)
  try {
    const config = { plugins: {} }

    const entries = packageEntries(config.plugins)
    const { loaded, failed } = await loadPackages(entries, packageRoots(process.env))
    const user = join(homedir(), '.config', 'workstation-cleaner', 'descriptors')
    const { definitions } = loadPlugins({ user }, {}, { loaded, entries })

    expect(failed).toEqual([])
    const names = definitions.map((d) => d.name)
    expect(names.slice(0, BUILT_IN_PLUGINS.length)).toEqual(BUILT_IN_PLUGINS.map((d) => d.name))
    // Then the shipped descriptors.
    expect(names).toContain('uv')
    expect(findPlugins({ user }).problems).toEqual([])
  } finally {
    vi.unstubAllEnvs()
    made.cleanup()
  }
})
