// Check a value against a kind, and read the rules and ids the check is built from.
import { expect, test } from 'vitest'
import {
  checkValue,
  createValidator,
  describeWhere,
  evaluateRule,
  idInner,
  idPattern,
  loadPack,
  mustCompile,
  parseWikilink,
  PROJECT_SOURCE,
  refId,
  refPattern,
  refTarget,
  refValue,
  ruleMessage,
  ruleOf,
  wikilink,
  type Issue,
  type RefPatternOptions,
  type RefTarget,
  type Result,
  type RuleBody,
  type RuleFailure,
  type RuleName,
  type Validate,
  type ValidatorOptions,
} from '@osdlc/pack-schema'
import { writeNotesPack } from './notes.ts'

const ir = mustCompile(loadPack(writeNotesPack()).packs)

test('createValidator checks a value and fills in the defaults', () => {
  const options: ValidatorOptions = { pack: 'notes' }
  const validate: Validate<Record<string, unknown>> = createValidator(ir, options)

  const ok: Result<unknown> = validate('note', { type: 'note', id: 'N-0001' })
  expect(ok).toMatchObject({ ok: true, value: { type: 'note', state: 'open', about: [] } })

  const bad = validate('note', { type: 'note', id: 'nope' })
  expect(bad.ok).toBe(false)
  const issue: Issue = bad.issues[0]!
  expect(issue).toMatchObject({ path: '/id', rule: 'pattern' })
})

test('a rule fails with a message that names its condition', () => {
  const validate = createValidator(ir)
  const result = validate('note', { type: 'note', id: 'N-0001', state: 'closed' })
  expect(result.issues).toEqual([
    { path: '/closed_on', message: 'is required when state is closed', rule: 'requiredWhen' },
  ])
})

test('checkValue checks one value against one spec', () => {
  const issues: Issue[] = checkValue(ir, { type: 'string', pattern: '^N-' }, 'X-1')
  expect(issues).toHaveLength(1)
})

test('evaluateRule tests one rule, and ruleMessage words the failure', () => {
  const rule = ir.kinds['notes.note']!.rules[0]!
  const [name, body]: [RuleName, RuleBody<'requiredWhen'>] = ruleOf(rule) as [
    RuleName,
    RuleBody<'requiredWhen'>,
  ]
  expect(name).toBe('requiredWhen')
  expect(describeWhere(body.where)).toBe('state is closed')

  const failure: RuleFailure<{ message: string }> | undefined = evaluateRule(
    rule,
    { state: 'closed' },
    () => undefined,
  ) as RuleFailure<{ message: string }> | undefined
  expect(failure?.rule).toBe('requiredWhen')
  expect(ruleMessage(failure!)).toBe('is required when state is closed')
  expect(evaluateRule(rule, { state: 'open' }, () => undefined)).toBeUndefined()
})

test('ids and wikilinks: the pattern of a ref and the value inside a link', () => {
  const note = ir.kinds['notes.note']!
  expect(idPattern(ir, note)).toBe('^N-[0-9]{4}$')
  expect(idInner('^N-[0-9]{4}$')).toBe('N-[0-9]{4}')
  expect(idInner('^A$|^B$')).toBeUndefined()

  const options: RefPatternOptions = { capture: false }
  const pattern = new RegExp(refPattern(ir, ['notes.note'], 'wikilink', options), 'u')
  expect(pattern.test('[[N-0001-a-slug]]')).toBe(true)
  expect(pattern.test('N-0001')).toBe(false)

  expect(wikilink('N-0001')).toBe('[[N-0001]]')
  expect(parseWikilink('[[N-0001-a-slug]]')).toBe('N-0001-a-slug')
  expect(parseWikilink('N-0001')).toBeUndefined()
  expect(refId(ir, ['notes.note'], '[[N-0001-a-slug]]', 'wikilink')).toBe('N-0001')
})

test('a ref into another project: read and write its project and id', () => {
  const crossProject = { crossProject: true }
  const target: RefTarget | undefined = refTarget(
    ir,
    ['notes.note'],
    '[[garden:N-0001-a-slug]]',
    'wikilink',
    crossProject,
  )
  expect(target).toEqual({ project: 'garden', id: 'N-0001' })
  expect(refValue(target!, 'wikilink')).toBe('[[garden:N-0001]]')
  expect(new RegExp(`^${PROJECT_SOURCE}$`, 'u').test('garden')).toBe(true)
})
