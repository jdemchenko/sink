import puppeteer from 'puppeteer-core'
import { mkdir } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'

const OUT = '/cursor/stores/self/media/ui-phase-d'
const BASE = 'http://127.0.0.1:5173'
const TRACK = 'https://open.spotify.com/track/11dFghVXANMlKmJXsNCbNl'

await mkdir(OUT, { recursive: true })

async function toWebp(pngPath, name) {
  try {
    execFileSync(
      'python3',
      [
        '-c',
        `from PIL import Image; Image.open('${pngPath}').convert('RGB').save('${OUT}/${name}.webp','WEBP',quality=82); import os; os.remove('${pngPath}')`,
      ],
      { stdio: 'ignore' },
    )
    console.log('saved', `${OUT}/${name}.webp`)
  } catch (e) {
    console.log('kept png', pngPath, e.message)
  }
}

async function shot(page, name) {
  const pngPath = `${OUT}/${name}.png`
  await page.screenshot({ path: pngPath, type: 'png' })
  await toWebp(pngPath, name)
}

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome-stable',
  headless: 'new',
  args: ['--no-sandbox', '--disable-gpu', '--window-size=1280,900'],
  defaultViewport: { width: 1280, height: 900, deviceScaleFactor: 1 },
})

const page = await browser.newPage()

// Hero
await page.goto(`${BASE}/`, { waitUntil: 'networkidle0' })
await new Promise((r) => setTimeout(r, 700))
await shot(page, 'desktop-hero')

// Import + success
await page.goto(`${BASE}/app/import`, { waitUntil: 'networkidle0' })
await page.waitForSelector('input[type="url"]')
await page.click('input[type="url"]', { clickCount: 3 })
await page.type('input[type="url"]', TRACK)
await page.click('button[type="submit"]')
await page.waitForFunction(() => document.body.innerText.includes('Готово') || document.body.innerText.includes('Открыть плейлист'), {
  timeout: 60000,
})
await new Promise((r) => setTimeout(r, 600))
await shot(page, 'desktop-import-success')

await page.evaluate(() => {
  const btn = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Открыть плейлист'))
  btn?.click()
})
await page.waitForSelector('.track-row, .track-row-wrap', { timeout: 15000 })
await new Promise((r) => setTimeout(r, 500))
await shot(page, 'desktop-library-play')

// 404 branded
await page.goto(`${BASE}/bridge`, { waitUntil: 'networkidle0' })
await page.waitForFunction(() => document.body.innerText.includes('не найдена'), { timeout: 10000 })
await shot(page, 'desktop-404-bridge')

await page.goto(`${BASE}/login`, { waitUntil: 'networkidle0' })
await new Promise((r) => setTimeout(r, 400))
await shot(page, 'desktop-login')

await page.goto(`${BASE}/privacy`, { waitUntil: 'networkidle0' })
await new Promise((r) => setTimeout(r, 400))
await shot(page, 'desktop-privacy')

// Mobile
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 })
await page.goto(`${BASE}/`, { waitUntil: 'networkidle0' })
await new Promise((r) => setTimeout(r, 500))
await shot(page, 'mobile-hero')

await page.goto(`${BASE}/app/import`, { waitUntil: 'networkidle0' })
await new Promise((r) => setTimeout(r, 500))
await shot(page, 'mobile-import-player-chrome')

await page.goto(`${BASE}/app/library`, { waitUntil: 'networkidle0' })
const link = await page.$('a.playlist-row')
if (link) {
  await link.click()
  await page.waitForSelector('.track-row, .track-row-wrap', { timeout: 10000 })
  // start play to show player with track
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Слушать'))
    btn?.click()
  })
  await new Promise((r) => setTimeout(r, 1200))
  await shot(page, 'mobile-playing-controls-safe')
}

await page.goto(`${BASE}/this-page-does-not-exist`, { waitUntil: 'networkidle0' })
await shot(page, 'mobile-404')

await browser.close()
console.log('done')
