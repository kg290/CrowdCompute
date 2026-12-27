import { socket } from './ui.ts'
import type { Summary, Verdict } from './shared.ts'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// Only the presenter has the upload capability. A new connection may reach
// a different process. It can acknowledge this image but cannot revive the room.
export async function restoreUpload(id: string, packet: Uint8Array<ArrayBuffer>) {
  for (const delay of [0, 1000, 3000]) {
    if (delay) await wait(delay)
    const ok = await new Promise<boolean>((resolve) => {
      const ws = socket('host')
      const close = (saved = false) => {
        clearTimeout(timeout)
        resolve(saved)
        ws.close()
      }
      const timeout = setTimeout(() => close(), 14_000)
      ws.onopen = () => ws.send(packet)
      ws.onmessage = ({ data }) => {
        const reply = JSON.parse(data)
        close(reply.t === 'restored' && reply.id === id)
      }
      ws.onerror = ws.onclose = () => close()
    })
    if (ok) return true
  }
  return false
}

// Guests can discover a delayed publication using only its reserved read ID.
// Stagger their checks so a whole audience does not all retry simultaneously.
export async function waitForResult(id: string) {
  const start = Date.now()
  for (const delay of [700, 1500, 3000, 5000, 7000, 9000, 11000, 12000]) {
    await wait(delay + Math.random() * 500)
    if (Date.now() - start > 60_000) break
    try {
      const res = await fetch('/api/result/' + id, { cache: 'no-store', signal: AbortSignal.timeout(4500) })
      if (res.ok) return (await res.json()) as { stats: Summary; verdict: Verdict }
    } catch {
      // Reaching the API can take longer than detecting a broken socket.
    }
  }
}
