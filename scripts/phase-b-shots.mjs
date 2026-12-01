import puppeteer from 'puppeteer-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

const OUT = '/cursor/stores/self/media/ui-phase-b'
const BASE = 'http://127.0.0.1:5173'
const TRACK = 'https://open.spotify.com/track/11dFghVXANMlKmJXsNCbNl'

await mkdir(OUT, { recursive: true })

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome-stable',
  headless: 'new',
  args: ['--no-sandbox', '--disable-gpu', '--window-size=1280,800'],
  defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
})

async function shot(page, name) {
  // prefer webp via screenshot png then convert if cwebp exists; else png→webp via sharp? use png and chrome quality
  const pngPath = `${OUT}/${name}.png`
  await page.screenshot({ path: pngPath, type: 'png', fullPage: false })
  // try cwebp
  try {
    const { execFileSync } = await import('node:child_process')
    execFileSync('cwebp', ['-q', '82', pngPath, '-o', `${OUT}/${name}.webp`], { stdio: 'ignore' })
    await import('node:fs').then((fs) => fs.promises.unlink(pngPath))
    console.log('saved', `${OUT}/${name}.webp`)
  } catch {
    console.log('saved', pngPath)
  }
}

const page = await browser.newPage()
await page.goto(`${BASE}/app/import`, { waitUntil: 'networkidle0' })
await page.waitForSelector('input[type="url"]')
await page.click('input[type="url"]', { clickCount: 3 })
await page.type('input[type="url"]', TRACK)
const nameInput = await page.$('input[type="text"]')
if (nameInput) {
  await nameInput.click({ clickCount: 3 })
  await nameInput.type('Тест Phase B')
}
await page.click('button[type="submit"]')

// wait for success
await page.waitForFunction(
  () => {
    const t = document.body.innerText
    return t.includes('Готово') || t.includes('Открыть плейлист')
  },
  { timeout: 60000 },
)
await new Promise((r) => setTimeout(r, 800))
await shot(page, 'desktop-import-progress')

// open playlist
const opened = await page.evaluate(() => {
  const btn = [...document.querySelectorAll('button')].find((b) =>
    b.textContent?.includes('Открыть плейлист'),
  )
  if (btn) {
    btn.click()
    return true
  }
  return false
})
if (opened) {
  await page.waitForSelector('.track-row, .track-row-wrap', { timeout: 15000 })
  await new Promise((r) => setTimeout(r, 600))
  await shot(page, 'desktop-library-matched')
} else {
  await page.goto(`${BASE}/app/library`, { waitUntil: 'networkidle0' })
  await shot(page, 'desktop-library-matched')
}

// mobile
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 })
await page.goto(`${BASE}/app/import`, { waitUntil: 'networkidle0' })
await new Promise((r) => setTimeout(r, 500))
await shot(page, 'mobile-import')

// find playlist link
await page.goto(`${BASE}/app/library`, { waitUntil: 'networkidle0' })
const link = await page.$('a.playlist-row')
if (link) {
  await link.click()
  await page.waitForSelector('.track-row, .track-row-wrap', { timeout: 15000 })
  await new Promise((r) => setTimeout(r, 500))
  await shot(page, 'mobile-playlist')
}

await browser.close()
console.log('done')
