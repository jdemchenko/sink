/**
 * Cursor/Vercel publish entry for /api/*.
 * Vite static hosting alone returns platform NOT_FOUND for API and SPA deep links;
 * this Express app is the serverless (Fluid) function behind /api.
 *
 * Import runs to completion inside the request (see startImport) and jobs are
 * persisted in Postgres so polling works across isolates.
 */
import app from '../server/app.ts'

export default app
