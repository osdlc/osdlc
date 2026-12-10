/**
 * Runs the fake GitHub API as a process of its own, so a gh run that blocks
 * its caller (the synchronous `Gh` client, the Rust crate's tests) still gets
 * an answer.
 *
 *   node serve.ts <dir>
 *
 * It makes a certificate for 127.0.0.1 and {@link CLONE_HOST} in `<dir>` with
 * `openssl`, starts the fake on a free port, and an HTTP proxy on another,
 * and then writes `<dir>/ready.json`:
 * `{ "host": "127.0.0.1:<port>", "proxy": "127.0.0.1:<port>", "certFile": "<dir>/cert.pem" }`.
 * Give gh the certificate through `SSL_CERT_FILE`. It runs until it is
 * stopped.
 *
 * The proxy is for a clone. gh reads a clone's host from its git remote and
 * drops the port, so a remote can never name `127.0.0.1:<port>`. A remote on
 * {@link CLONE_HOST} can: gh sends its requests for that host (port 443)
 * through the proxy (`HTTPS_PROXY`), which takes them to the fake. It
 * connects nothing else.
 *
 * Node runs it from source (its type stripping), so it uses erasable syntax
 * only.
 */

import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { join } from 'node:path'

import { spawnRunner } from '@osdlc/command-seam'

import { CLONE_HOST, startFakeGithub } from './fake-github.ts'

const dir = process.argv[2]
if (dir === undefined) {
  process.stderr.write('usage: node serve.ts <dir>\n')
  process.exit(2)
}

const certFile = join(dir, 'cert.pem')
const keyFile = join(dir, 'key.pem')
const openssl = spawnRunner('openssl', { absolutePathOnly: true })
const made = openssl.run(
  [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    keyFile,
    '-out',
    certFile,
    '-days',
    '2',
    '-subj',
    '/CN=127.0.0.1',
    '-addext',
    `subjectAltName=IP:127.0.0.1,DNS:localhost,DNS:${CLONE_HOST}`,
  ],
  { cwd: dir, timeoutMs: 60_000 },
)
if (made.exitCode !== 0) {
  process.stderr.write(`openssl could not make a certificate: ${made.stderr || made.error || ''}\n`)
  process.exit(1)
}

const fake = await startFakeGithub({
  key: readFileSync(keyFile, 'utf8'),
  cert: readFileSync(certFile, 'utf8'),
})
const fakePort = Number(fake.host.split(':')[1])
const proxy = createServer((_req, res) => {
  res.writeHead(405).end()
})
proxy.on('connect', (req, client) => {
  if (req.url !== `${CLONE_HOST}:443`) {
    client.end('HTTP/1.1 403 Forbidden\r\n\r\n')
    return
  }
  const upstream = connect(fakePort, '127.0.0.1', () => {
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    upstream.pipe(client)
    client.pipe(upstream)
  })
  upstream.on('error', () => client.destroy())
  client.on('error', () => upstream.destroy())
})
await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
const proxyAddress = proxy.address()
const proxyPort = typeof proxyAddress === 'object' && proxyAddress !== null ? proxyAddress.port : 0

// Written whole and then renamed, so a reader never sees half of it.
const ready = join(dir, 'ready.json')
writeFileSync(
  `${ready}.tmp`,
  JSON.stringify({ host: fake.host, proxy: `127.0.0.1:${proxyPort}`, certFile }),
)
renameSync(`${ready}.tmp`, ready)

const stop = () => {
  proxy.closeAllConnections()
  proxy.close()
  void fake.close().then(() => process.exit(0))
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
