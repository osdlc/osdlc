import { describe, expect, test } from 'vitest'
import { transactionsCsv } from '../app/components/_explorations/table-rendering/fixtures'

describe('transactionsCsv', () => {
  test('random columns do not fall into a short repeating cycle', () => {
    const lines = transactionsCsv(50_000).trimEnd().split('\n').slice(1)
    expect(lines).toHaveLength(50_000)
    // Drop id, date, and the memo's row-specific order number; keep whether a memo is present.
    const rows = new Set(
      lines.map((line) => {
        const [, , payee, category, amount, cleared, memo] = line.split(',')
        return `${payee},${category},${amount},${cleared},${memo ? 'memo' : ''}`
      }),
    )
    expect(rows.size).toBeGreaterThan(40_000)
  })
})
