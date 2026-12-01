import puppeteer from 'puppeteer-core'
import { mkdir } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'

const OUT = '/cursor/stores/self/media/ui-phase-c'
const BASE = 'http://127.0.0.1:5173'

await mkdir(OUT, { recursive: true })

async function toWebp(pngPath, name) {
  try {
    execFileSync('cwebp', ['-q', '82', pngPath, '-o', `${OUT}/${name}.webp`], { stdio: 'ignore' })
    await fs.unlink(pngPath)
    console.log('saved', `${OUT}/${name}.webp`)
  } catch {
    // pillow fallback via python
    execFileSync(
      'python3',
      [
        '-c',
        `from PIL import Image; Image.open('${pngPath}').convert('RGB').save('${OUT}/${name}.webp','WEBP',quality=82); import os; os.remove('${pngPath}')`,
      ],
      { stdio: 'ignore' },
    )
    console.log('saved', `${OUT}/${name}.webp`)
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
  args: ['--no-sandbox', '--disable-gpu', '--window-size=1280,800'],
  defaultViewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
})

const page = await browser.newPage()
await page.goto(`${BASE}/login`, { waitUntil: 'networkidle0' })
await page.waitForFunction(() => document.body.innerText.includes('Telegram') || document.body.innerText.includes('Профиль'), {
  timeout: 15000,
})
await new Promise((r) => setTimeout(r, 500))
await shot(page, 'desktop-login-logged-out')

await page.goto(`${BASE}/privacy`, { waitUntil: 'networkidle0' })
await page.waitForFunction(() => document.body.innerText.includes('конфиденциальности'), { timeout: 15000 })
await new Promise((r) => setTimeout(r, 400))
await shot(page, 'desktop-privacy')

await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 })
await page.goto(`${BASE}/login`, { waitUntil: 'networkidle0' })
await new Promise((r) => setTimeout(r, 500))
await shot(page, 'mobile-login-logged-out')

await page.goto(`${BASE}/privacy`, { waitUntil: 'networkidle0' })
await new Promise((r) => setTimeout(r, 400))
await shot(page, 'mobile-privacy')

await browser.close()
console.log('done')
