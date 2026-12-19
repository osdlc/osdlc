/**
 * List a repository's labels, create one, and recolor it. `createLabel` is
 * safe to repeat. When the label exists, its color and description are set.
 */

import { expect, test } from 'vitest'

import { Gh, type CreateLabelOptions, type Label, type ListResult } from '@osdlc/typed-gh'
import { fakeGitHub, labelRow } from '@osdlc/typed-gh/testing'

test('list, create and edit labels', () => {
  const github = fakeGitHub({
    labels: [labelRow({ name: 'bug', color: 'd73a4a', description: 'Something is wrong' })],
  })
  const gh = new Gh('/repo', { runner: github.runner })

  const labels: ListResult<Label> | null = gh.labelList({ limit: 100 })
  const triage: CreateLabelOptions = {
    name: 'status:triage',
    color: '#1f6feb',
    description: 'Triage stage',
  }
  gh.createLabel(triage)
  // Again: the label exists now, so this sets its color and description.
  gh.createLabel(triage)
  gh.editLabel('status:triage', { description: 'Waiting for triage' })

  expect(labels?.rows.map((l) => l.name)).toEqual(['bug'])
  expect(labels?.truncated).toBe(false)
  expect(github.labels()).toEqual([
    { name: 'bug', color: 'd73a4a', description: 'Something is wrong' },
    // gh drops the leading `#` of a color, and so does createLabel.
    { name: 'status:triage', color: '1f6feb', description: 'Waiting for triage' },
  ])
  expect(github.writes().map((c) => c.operation)).toEqual([
    'POST repos/octo-org/hello-world/labels',
    'POST repos/octo-org/hello-world/labels',
    'PATCH repos/octo-org/hello-world/labels/status%3Atriage',
    'PATCH repos/octo-org/hello-world/labels/status%3Atriage',
  ])
})
