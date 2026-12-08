// Use the same sandbox as OpenIDEA's WebView, with the IDE message bridge stubbed.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { chromium } = require('playwright-core')

async function sandbox(t, initialSettings = null) {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(3000)
  page.on('console', msg => { if (msg.type() === 'error') t.diagnostic(msg.text()) })
  await page.route('https://plugin.test/**', route => {
    const file = path.basename(route.request().url())
    const mime = { '.mjs': 'text/javascript', '.html': 'text/html', '.css': 'text/css' }
    return route.fulfill({
      path: path.join(__dirname, '../web', file), contentType: mime[path.extname(file)],
      headers: { 'Access-Control-Allow-Origin': '*' }
    })
  })
  let saved = initialSettings
  let refreshes = 0
  await page.exposeFunction('host', ({ op, settings, codes }) => {
    if (op === 'load') return saved
    if (op === 'save') { saved = settings; return null }
    if (op === 'fund') return 'var hq_str_fu_006250="示例基金,10:00:00,2.21,2.20,2.20,0,0.45,2026-12-15";'
    if (op !== 'stock') throw Error(op)
    const price = ++refreshes
    return codes.map(code => {
      const f = ['1', '示例', code.slice(2), price, '1']
      f.length = 30
      f.push('20261215100000', '0', '0', '1', '1')
      return 'v_' + code + '="' + f.join('~') + '";'
    }).join('\n')
  })
  await page.addInitScript(() => {
    let receive
    window.openidea = {
      onMessage: callback => { receive = callback },
      postMessage: async text => {
        const request = JSON.parse(text)
        receive(JSON.stringify({ id: request.id, data: await window.host(request) }))
      }
    }
  })
  const open = () => page.setContent('<iframe sandbox="allow-scripts" src="https://plugin.test/index.html" width="960" height="400"></iframe>')
  await open()
  return { page, view: page.frameLocator('iframe'), open }
}

test('save, refresh and reopen a watchlist in a scripts-only iframe', async t => {
  const { view, open } = await sandbox(t)
  const codes = process.env.TEST_CODES || 'sh000001;sz000001'
  await view.locator('#add').click()
  await view.locator('#codes').fill(codes)
  await view.locator('#interval').selectOption('0')
  await view.locator('#save').click()
  const price = view.locator('tbody tr:first-child td:nth-child(3)')
  await price.getByText('1', { exact: true }).waitFor()
  assert.deepEqual(await view.locator('tbody tr td:first-child').allTextContents(), codes.split(';'))
  await view.locator('#refresh').click()
  await price.getByText('2', { exact: true }).waitFor()
  await open()
  await price.getByText('3', { exact: true }).waitFor()
  await view.locator('#edit').click()
  assert.equal(await view.locator('#codes').inputValue(), codes)
})

test('dragging moves the whole column without sorting, and each market keeps its order', async t => {
  const { view, open } = await sandbox(t, {
    stock: { codes: 'sz000001;sh000001', interval: 0, color: false },
    fund: { codes: '006250', interval: 0, color: false }
  })
  const headers = view.locator('th button')
  const first = view.locator('tbody tr:first-child td:first-child')
  const checkHeaders = async (...labels) =>
    assert.deepEqual((await headers.allTextContents()).slice(0, labels.length), labels)

  await view.getByText('sz000001', { exact: true }).waitFor()
  await headers.nth(2).dragTo(headers.first(), { targetPosition: { x: 6, y: 10 } })
  await checkHeaders('现价', '代码', '名称')
  assert.equal(await first.textContent(), '1')
  await headers.nth(1).click()
  await checkHeaders('现价', '代码 ↑', '名称')
  assert.equal(await view.locator('tbody tr:first-child td:nth-child(2)').textContent(), 'sh000001')
  await view.locator('#refresh').click()
  await first.getByText('2', { exact: true }).waitFor()
  await view.locator('#edit').click()
  await view.locator('#save').click()
  await first.getByText('3', { exact: true }).waitFor()
  await view.locator('[data-market=fund]').click()
  await view.getByText('示例基金', { exact: true }).waitFor()
  await checkHeaders('代码', '名称', '估算净值')
  await headers.first().dragTo(headers.nth(2), { targetPosition: { x: 64, y: 10 } })
  await checkHeaders('名称', '估算净值', '代码')
  await open()
  await first.getByText('4', { exact: true }).waitFor()
  await checkHeaders('现价', '代码', '名称')
  await view.locator('[data-market=fund]').click()
  await first.getByText('示例基金', { exact: true }).waitFor()
  await checkHeaders('名称', '估算净值', '代码')
  await view.getByRole('button', { name: '恢复列序' }).click()
  await first.getByText('006250', { exact: true }).waitFor()
  await checkHeaders('代码', '名称', '估算净值')
})

test('dragging at the left edge scrolls to the first column in a narrow window', async t => {
  const { page, view } = await sandbox(t, {
    stock: { codes: 'sz000001', interval: 0, color: false },
    fund: { codes: '', interval: 0, color: false }
  })
  await page.locator('iframe').evaluate(frame => { frame.width = '410' })
  const last = view.getByRole('button', { name: '行情时间' })
  await last.scrollIntoViewIfNeeded()
  const main = await view.locator('main').boundingBox()
  const button = await last.boundingBox()
  const y = button.y + button.height / 2
  await page.mouse.move(button.x + button.width / 2, y)
  await page.mouse.down()
  await page.mouse.move(main.x + 3, y, { steps: 8 })
  await view.locator('th:first-child.before').waitFor()
  await page.mouse.up()
  assert.equal(await view.locator('th').first().textContent(), '行情时间')
})

test('choose columns per market, keep at least one, and restore hidden columns after dragging', async t => {
  const { view, open } = await sandbox(t, {
    stock: { codes: 'sz000001', interval: 0, color: false },
    fund: { codes: '006250', interval: 0, color: false }
  })
  const button = name => view.getByRole('button', { name, exact: true })
  const headers = view.locator('th button')
  await button('显示列').click()
  await button('清空').click()
  assert.equal(await button('应用').isDisabled(), true)
  await view.getByLabel('代码', { exact: true }).check()
  await view.getByLabel('现价', { exact: true }).check()
  await button('应用').click()
  assert.deepEqual(await headers.allTextContents(), ['代码', '现价'])
  await headers.last().dragTo(headers.first(), { targetPosition: { x: 6, y: 10 } })
  assert.deepEqual(await headers.allTextContents(), ['现价', '代码'])
  await view.locator('#edit').click()
  await view.locator('#save').click()
  await view.getByText('sz000001', { exact: true }).waitFor()
  await open()
  await view.getByText('sz000001', { exact: true }).waitFor()
  assert.deepEqual(await headers.allTextContents(), ['现价', '代码'])
  assert.deepEqual(await view.locator('tbody td').allTextContents(), ['3', 'sz000001'])
  await button('基金').click()
  assert.equal(await headers.count(), 12)
  await button('股票').click()
  await button('显示列').click()
  await button('全选').click()
  await button('取消').click()
  assert.equal(await headers.count(), 2)
  await button('显示列').click()
  await button('全选').click()
  await button('应用').click()
  assert.deepEqual((await headers.allTextContents()).slice(0, 3), ['现价', '名称', '代码'])
  assert.equal(await headers.count(), 14)
})
