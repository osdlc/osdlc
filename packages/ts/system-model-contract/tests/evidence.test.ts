// `Evidence` is declared here and in `@osdlc/system-model`, and the two have one shape (see
// decisions/evidence-type.md). A difference is a typecheck error, not a test failure.
import type { Evidence as WireEvidence } from '@osdlc/system-model'
import { expectTypeOf, test } from 'vitest'

import type { Evidence } from '../src/index.ts'

test('Evidence has the same shape as in @osdlc/system-model', () => {
  expectTypeOf<Evidence>().toEqualTypeOf<WireEvidence>()
})
