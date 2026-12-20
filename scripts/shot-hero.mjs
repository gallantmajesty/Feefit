import pw from 'file:///C:/Users/taksh/studyforest/node_modules/playwright/index.js'
const { chromium } = pw

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
await page.goto('http://localhost:5174/', { waitUntil: 'networkidle' })
await page.waitForTimeout(2500)
await page.screenshot({ path: 'hero-before.webp' })

const info = await page.evaluate(() => {
  const t = document.querySelector('.thumb')
  const img = document.querySelector('.thumb-img')
  const grid = document.querySelector('.hero-grid')
  const cs = getComputedStyle(t)
  return {
    thumb: t?.getBoundingClientRect().toJSON(),
    img: img?.getBoundingClientRect().toJSON(),
    grid: grid?.getBoundingClientRect().toJSON(),
    maxWidth: cs.maxWidth,
    gridCols: grid ? getComputedStyle(grid).gridTemplateColumns : null,
  }
})
console.log(JSON.stringify(info, null, 2))
await browser.close()
