import cors from 'cors'
import express from 'express'
import { getImportJob, startImport } from './importService.ts'
import { parseSourceUrl } from './parseUrl.ts'

const PORT = Number(process.env.PORT || 8787)

const app = express()
app.use(cors())
app.use(express.json({ limit: '100kb' }))

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'sink', phase: 'B' })
})

app.post('/api/import/validate', (req, res) => {
  try {
    const parsed = parseSourceUrl(String(req.body?.url || ''))
    res.json({ ok: true, parsed })
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Некорректная ссылка' })
  }
})

app.post('/api/import/url', async (req, res) => {
  try {
    const url = String(req.body?.url || '')
    const playlistName = req.body?.playlistName ? String(req.body.playlistName) : undefined
    if (!url.trim()) {
      res.status(400).json({ ok: false, error: 'Вставь ссылку Spotify, Яндекс или плейлист YouTube.' })
      return
    }
    const job = await startImport({ url, playlistName })
    res.json({ ok: true, job })
  } catch (err) {
    res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка импорта' })
  }
})

app.get('/api/import/jobs/:id', (req, res) => {
  const job = getImportJob(req.params.id)
  if (!job) {
    res.status(404).json({ ok: false, error: 'Задача не найдена' })
    return
  }
  res.json({ ok: true, job })
})

app.listen(PORT, '127.0.0.1', () => {
  console.log(`[sink-api] http://127.0.0.1:${PORT}`)
})
