import { describe, expect, test } from 'vitest'

import {
  COMMENT_START,
  SOURCE_EXT,
  classifyLine,
  isCommentOrBlank,
  lineClassifier,
} from '@osdlc/code-classify/heuristic'

// The one-line floor is a cheap approximation. These pin the parts the scanners
// deliberately disagree with.
describe('heuristic', () => {
  test('keeps its known trade-offs', () => {
    expect(classifyLine('a.rs', '#[derive(Debug)]')).toBe('comment')
    expect(classifyLine('a.yaml', '# note')).toBe('code')
    expect(classifyLine('a.md', 'text')).toBe('prose')
    expect(isCommentOrBlank('   ')).toBe(true)
    expect(COMMENT_START).toContain(';')
    expect(SOURCE_EXT).toContain('.vue')
  })

  test('lineClassifier is classifyLine with the path bound', () => {
    for (const path of ['a.ts', 'a.md', 'a.yaml']) {
      const c = lineClassifier(path)
      for (const l of ['', '// c', 'x', '# h']) expect(c(l)).toBe(classifyLine(path, l))
    }
  })
})
