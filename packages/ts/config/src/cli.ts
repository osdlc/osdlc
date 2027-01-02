// The process entry: run the command and exit with its code.
import { main } from './bin.ts'

process.exitCode = main(process.argv.slice(2))
