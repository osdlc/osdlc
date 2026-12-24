import { DEV_SERVER_ENV, buildDevServer } from './devServer.ts'

/** Build the dev server once before the workers start; they inherit the path. */
export default function globalSetup(): void {
  process.env[DEV_SERVER_ENV] = buildDevServer()
}
