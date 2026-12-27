import { createApp } from '../server/app.ts'
import { Cloud } from '../server/cloud.ts'

const url = process.env.DATABASE_URL_UNPOOLED || process.env.POSTGRES_URL_NON_POOLING
if (!url) throw new Error('CrowdCompute needs a direct PostgreSQL connection.')
const app = createApp({ cloud: new Cloud(url) })
export default app.server
