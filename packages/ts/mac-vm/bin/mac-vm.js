#!/usr/bin/env node
// The published entry point: `npx @osdlc/mac-vm …` and a plain
// `node ./bin/mac-vm.js …` both land here. Requires the built dist/
// (`pnpm run build`). See src/bin.ts.
import '../dist/bin.js'
