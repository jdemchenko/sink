/**
 * Cursor/Vercel publish entry for /api/*.
 * Vite static hosting alone returns platform NOT_FOUND for API and SPA deep links;
 * this Express app is the serverless (Fluid) function behind /api.
 *
 * Progressive import: start returns after reading the source list; the client
 * calls /step per batch. Jobs persist in Postgres across isolates.
 */
import app from '../server/app.ts'

export default app
