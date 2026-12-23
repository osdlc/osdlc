// Entry for the single-file bundle: runs the CLI under plain node.
import { main } from '../src/cli.ts'

process.exitCode = main(process.argv.slice(2))
