import app, { isProd } from './app.ts'
import { getAuthConfig } from './config.ts'

const PORT = Number(process.env.PORT || (isProd ? 3000 : 8787))
const host = isProd ? '0.0.0.0' : '127.0.0.1'

app.listen(PORT, host, () => {
  const cfg = getAuthConfig()
  console.log(
    `[sink] http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${PORT} mode=${isProd ? 'prod' : 'api'} telegram=${cfg.configured ? 'on' : 'guest'}`,
  )
})
