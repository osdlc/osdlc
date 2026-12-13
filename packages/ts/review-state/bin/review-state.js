#!/usr/bin/env node
// The published entry point: `npx @osdlc/review-state …` and a plain
// `node ./bin/review-state.js …` both land here. Requires the built dist/
// (`pnpm run build`). See src/bin.ts.
import '../dist/bin.js'
