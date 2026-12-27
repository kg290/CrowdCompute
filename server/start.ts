import { spawn } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { createApp } from './app.ts'

if (!existsSync(new URL('../dist/index.html', import.meta.url))) {
  console.error('Build the site first with npm run build.')
  process.exit(1)
}
const lan = process.argv.includes('--lan')
const port = Number(process.env.PORT || 4173)
const origin = process.env.CROWD_ORIGIN
const { TLS_CERT, TLS_KEY } = process.env
if (!!TLS_CERT !== !!TLS_KEY) throw new Error('Set both TLS_CERT and TLS_KEY.')
const tls = TLS_KEY && TLS_CERT ? { key: readFileSync(TLS_KEY), cert: readFileSync(TLS_CERT) } : undefined
const addr =
  process.env.LAN_ADDRESS ||
  Object.entries(networkInterfaces())
    .sort(([a], [b]) => Number(/virtual|wsl|vethernet/i.test(a)) - Number(/virtual|wsl|vethernet/i.test(b)))
    .flatMap(([, list]) => list ?? [])
    .find(
      (n) =>
        n.family === 'IPv4' && !n.internal && /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(n.address),
    )?.address
if (lan && !addr) throw new Error('Connect to Wi-Fi or set LAN_ADDRESS to the host IPv4 address.')
const scheme = tls ? 'https' : 'http'
const listen = process.env.HOST || (lan ? '0.0.0.0' : '127.0.0.1')
const inviteOrigin = lan ? scheme + '://' + addr + ':' + port : undefined
const wifiAddress =
  listen === '127.0.0.1' && addr && /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(addr) ? addr : undefined
const app = createApp({ publicOrigin: origin, inviteOrigin, tls, wifiAddress })
const desktop = process.argv.includes('--desktop') && listen === '127.0.0.1' && !tls && !origin
const displayHost =
  listen === '0.0.0.0' || listen === '::' ? 'localhost' : listen.includes(':') ? '[' + listen + ']' : listen
const openURL = origin || scheme + '://' + displayHost + ':' + port
function openDesktop() {
  if (!desktop || process.platform !== 'win32' || process.env.CROWD_NO_OPEN === '1') return
  const browser = spawn('explorer.exe', [openURL], { stdio: 'ignore', windowsHide: true, detached: true })
  browser.on('error', () => console.log('Open ' + openURL + ' in a browser.'))
  browser.unref()
}
app.server.on('error', async (err: NodeJS.ErrnoException) => {
  if (desktop && err.code === 'EADDRINUSE') {
    const info = await fetch(openURL + '/api/health', { signal: AbortSignal.timeout(1200), redirect: 'error' })
      .then((res) => res.json() as Promise<{ app?: string; ok?: boolean }>)
      .catch(() => undefined)
    if (info?.app === 'CrowdCompute' && info.ok) {
      console.log('CrowdCompute is already running at ' + openURL)
      app.close()
      openDesktop()
      return
    }
  }
  console.error('Cannot start CrowdCompute.', err.message)
  process.exit(1)
})
app.server.listen(port, listen, () => {
  console.log('CrowdCompute is listening on ' + listen)
  console.log('Open ' + openURL)
  console.log('Keep this terminal open during the show. Press Ctrl+C to stop.')
  openDesktop()
  if (lan) console.log('On the same trusted network, join at ' + inviteOrigin)
  if (!origin && !lan) console.log('Local only. Enable Wi-Fi sharing in the room to invite phones.')
})
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => app.close())
