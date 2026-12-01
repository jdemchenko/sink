/**
 * Netlify Functions entry for /api/* (Express via serverless-http).
 * Mirrors Vercel `api/index.ts`: same app, progressive import jobs in Postgres.
 */
import serverless from 'serverless-http'
import { createApp } from '../../server/app.ts'

const app = createApp({ serveStatic: false })

export const handler = serverless(app)
