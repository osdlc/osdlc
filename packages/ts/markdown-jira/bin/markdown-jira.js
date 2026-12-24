#!/usr/bin/env node
// The `markdown-jira` entry point. It needs the built dist/ (`pnpm run build`).
// The bundle `pnpm run bundle` writes is the same CLI as one file.
import { main } from '../dist/cli.js'

process.exitCode = main(process.argv.slice(2))
