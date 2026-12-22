#!/usr/bin/env node
// The published entry point: `npx @osdlc/pack-schema …` and a plain
// `node ./bin/pack-schema.js …` both land here. Requires the built dist/
// (`pnpm run build`). See src/cli.ts.
import '../dist/cli.js'
