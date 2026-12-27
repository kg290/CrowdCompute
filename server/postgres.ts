import { randomBytes } from 'node:crypto'
import pg, { type Client } from 'pg'
import type { Summary, Verdict } from '../src/shared.ts'

export type Published = { stats: Summary; verdict: Verdict; mode: string; image: Buffer }
export type Kind = 'enter' | 'text' | 'binary' | 'close' | 'ping' | 'pong'
export type Packet = { from: string; id: string; kind: Kind; body: Buffer }
const schema = `
BEGIN;
SELECT pg_advisory_xact_lock(59330569);
CREATE UNLOGGED TABLE IF NOT EXISTS cc_rooms (
  code text primary key, owner text not null, origin text not null, expires timestamptz not null
);
CREATE UNLOGGED TABLE IF NOT EXISTS cc_uploads (
  secret text primary key, id text not null unique, origin text not null, expires timestamptz not null
);
CREATE UNLOGGED TABLE IF NOT EXISTS cc_results (
  id text primary key, stats jsonb not null, verdict text not null, mode text not null,
  image bytea not null, expires timestamptz not null
);
COMMIT;`

export const token = () => randomBytes(12).toString('hex')

// One direct LISTEN connection per active process. Connection-pool transaction
// mode cannot preserve LISTEN subscriptions across queries.
export class Postgres {
  readonly owner = token()
  readonly connectionString: string
  private client?: Client
  private serial = Promise.resolve()
  private lastUsed = 0
  private sequence = 0
  private parts = ''
  private queued: { target: string; id: string; payload: string }[] = []
  private pending = new Map<string, number>()
  private searches = new Map<string, Promise<string | undefined>>()
  private checking = false
  private flushing = false
  private stopped = false
  buffered = 0
  onPacket?: (packet: Packet) => void
  onLost?: () => void

  constructor(url: string) {
    const connection = new URL(url)
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(connection.hostname))
      connection.searchParams.set('sslmode', 'verify-full')
    this.connectionString = connection.href
  }

  private async connect() {
    if (this.stopped) throw new Error('Relay closed')
    const current = this.client
    if (current) {
      // Vercel may resume a frozen instance after Postgres closed its idle socket.
      if (Date.now() - this.lastUsed < 15_000) return current
      try {
        await current.query('SELECT 1')
        return current
      } catch {
        this.lost(current)
      }
    }
    const client = new pg.Client({
      connectionString: this.connectionString,
      connectionTimeoutMillis: 8000,
      query_timeout: 10000,
      keepAlive: true,
    })
    client.on('error', () => this.lost(client))
    client.on('end', () => this.lost(client))
    client.on('notification', (event) => {
      if (client !== this.client || !event.payload) return
      // All fragments of an envelope are sent in order in a single transaction.
      const [from, , id, kind, more, piece] = JSON.parse(event.payload)
      this.parts += piece
      if (more) return
      const body = Buffer.from(this.parts, 'base64')
      this.parts = ''
      this.onPacket?.({ from, id, kind, body })
    })
    try {
      await client.connect()
      await client.query(schema)
      // Only server-generated hexadecimal tokens are used as channel identifiers.
      await client.query('LISTEN cc_' + this.owner)
      this.client = client
      return client
    } catch (err) {
      await client.end().catch(() => {})
      throw err
    }
  }

  private lost(client: Client) {
    if (this.client !== client) return
    this.client = undefined
    this.parts = ''
    void client.end().catch(() => {})
    if (!this.stopped) this.onLost?.()
  }

  private query(sql: string, args: unknown[] = []) {
    const task = this.serial.then(async () => {
      const client = await this.connect()
      this.lastUsed = Date.now()
      return client.query(sql, args)
    })
    this.serial = task.then(
      () => {},
      () => {},
    )
    return task
  }

  // A dropped listener cannot see incoming joins. Re-establish it proactively
  // while we own a live room, even if no other query is running here.
  async maintain() {
    if (this.checking || this.stopped || (this.client && Date.now() - this.lastUsed < 12_000)) return
    this.checking = true
    try {
      await this.query('SELECT 1')
    } catch {
      /* The next room heartbeat will try again. */
    } finally {
      this.checking = false
    }
  }

  bufferedFor(id: string) {
    return this.pending.get(id) ?? 0
  }

  private async sweep() {
    await this.query(
      'DELETE FROM cc_rooms WHERE expires<=now(); DELETE FROM cc_uploads WHERE expires<=now(); DELETE FROM cc_results WHERE expires<=now()',
    )
  }

  async claim(code: string, origin: string, slot: { id: string; key: string }) {
    await this.sweep()
    const res = await this.query(
      `WITH created AS (
        INSERT INTO cc_rooms(code,owner,origin,expires)
        SELECT $1,$2,$3,now()+interval '305 seconds'
        WHERE (SELECT count(*) FROM cc_rooms)<12 ON CONFLICT DO NOTHING RETURNING origin
      )
      INSERT INTO cc_uploads(secret,id,origin,expires)
      SELECT $4,$5,origin,now()+interval '6 minutes' FROM created`,
      [code, this.owner, origin, slot.key, slot.id],
    )
    return res.rowCount === 1
  }

  async find(code: string, origin: string): Promise<string | undefined> {
    const key = origin + '/' + code
    const current = this.searches.get(key)
    if (current) return current
    const lookup = this.query('SELECT owner FROM cc_rooms WHERE code=$1 AND origin=$2 AND expires>now()', [
      code,
      origin,
    ])
      .then((res) => res.rows[0]?.owner)
      .finally(() => this.searches.delete(key))
    this.searches.set(key, lookup)
    return lookup
  }

  async release(code: string) {
    await this.query('DELETE FROM cc_rooms WHERE code=$1 AND owner=$2', [code, this.owner])
  }

  // This short-lived capability survives release of the room code. It only
  // authorizes publishing to the same reserved result, never resuming a room.
  async reserved(key: string, origin: string): Promise<string | undefined> {
    const res = await this.query('SELECT id FROM cc_uploads WHERE secret=$1 AND origin=$2 AND expires>now()', [
      key,
      origin,
    ])
    return res.rows[0]?.id
  }

  async publish(id: string, item: Published, ttl: number) {
    await this.sweep()
    const res = await this.query(
      `INSERT INTO cc_results(id,stats,verdict,mode,image,expires)
      SELECT $1,$2::jsonb,$3,$4,$5::bytea,now()+$6::int * interval '1 millisecond'
      WHERE (SELECT count(*)<64 AND coalesce(sum(octet_length(image)),0)+octet_length($5::bytea)<=100663296 FROM cc_results)
      ON CONFLICT(id) DO NOTHING`,
      [id, item.stats, item.verdict, item.mode, item.image, ttl],
    )
    if (!res.rowCount) {
      // A lost acknowledgement may cause the same upload twice. Preserve the
      // original bytes, result URL and expiry, including across relay instances.
      if (!(await this.read(id, false))) throw new Error('Result store full')
      if (item.verdict !== 'provisional') await this.verdict(id, item.verdict)
    }
  }

  async read(id: string, image: boolean): Promise<(Published & { remaining: number }) | undefined> {
    const columns = image ? 'image' : 'stats,verdict,mode'
    const res = await this.query(
      `SELECT ${columns}, (1000*extract(epoch FROM expires-now()))::integer AS remaining
      FROM cc_results WHERE id=$1 AND expires>now()`,
      [id],
    )
    if (!res.rowCount) await this.query('DELETE FROM cc_results WHERE id=$1 AND expires<=now()', [id])
    return res.rows[0]
  }

  async verdict(id: string, verdict: Verdict) {
    await this.query(
      "UPDATE cc_results SET verdict=$1 WHERE id=$2 AND verdict='provisional' AND expires>now()",
      [verdict, id],
    )
  }

  // NOTIFY payloads must stay below 8000 bytes. Base64 makes each character
  // exactly one byte. A sequence number prevents PostgreSQL coalescing repeats.
  send(target: string, id: string, kind: Kind, data: string | Uint8Array = '') {
    const value = Buffer.from(data).toString('base64')
    for (let pos = 0; pos === 0 || pos < value.length; pos += 7400) {
      const payload = JSON.stringify([
        this.owner,
        this.sequence++,
        id,
        kind,
        pos + 7400 < value.length,
        value.slice(pos, pos + 7400),
      ])
      this.buffered += payload.length
      this.pending.set(id, this.bufferedFor(id) + payload.length)
      this.queued.push({ target: 'cc_' + target, id, payload })
    }
    if (!this.flushing) {
      this.flushing = true
      setImmediate(() => void this.flush())
    }
  }
  private async flush() {
    try {
      while (this.queued.length && !this.stopped) {
        const batch = this.queued
        this.queued = []
        await this.query(
          `SELECT pg_notify(channel,payload) FROM unnest($1::text[],$2::text[])
          WITH ORDINALITY AS n(channel,payload,position) ORDER BY position`,
          [batch.map((p) => p.target), batch.map((p) => p.payload)],
        )
        for (const p of batch) {
          this.buffered -= p.payload.length
          const remaining = this.bufferedFor(p.id) - p.payload.length
          if (remaining > 0) this.pending.set(p.id, remaining)
          else this.pending.delete(p.id)
        }
      }
    } catch {
      this.buffered = 0
      this.pending.clear()
      this.queued = []
      if (!this.stopped) this.onLost?.()
    } finally {
      this.flushing = false
    }
  }

  async close() {
    this.stopped = true
    await this.serial
    await this.client?.end()
  }
}
