import { watchlist, parseQuotes, position } from './market.mjs'

const $ = selector => document.querySelector(selector)
const tabs = document.querySelectorAll('[data-market]')
const pending = new Map()
let sequence = 0
let market = 'stock'
let settings
let timer
let revision = 0
let sort = null
let quotes = new Map()

// Only responses to this page's own requests may update its state.
window.openidea.onMessage(text => {
  const { id, data, error } = JSON.parse(text)
  const call = pending.get(id)
  if (!call) return
  clearTimeout(call.timeout)
  pending.delete(id)
  if (error) call.reject(new Error(error))
  else call.resolve(data)
})

function request(op, fields = {}) {
  return new Promise((resolve, reject) => {
    const id = Date.now() + '-' + ++sequence
    const timeout = setTimeout(() => {
      pending.delete(id)
      reject(new Error('请求超时，请重试'))
    }, 20000)
    pending.set(id, { resolve, reject, timeout })
    window.openidea.postMessage(JSON.stringify({ id, op, ...fields }))
  })
}

const isStock = () => market === 'stock'
const entries = () => watchlist(market, settings[market].codes)
const formats = [2, 3, 4].map(digits => new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: digits, maximumFractionDigits: digits,
  useGrouping: false, signDisplay: 'exceptZero'
}))
const signed = (n, digits = 2) => formats[digits - 2].format(n)

let savingLayout = false
async function saveLayout(changes) {
  if (savingLayout) return
  const previous = settings
  settings = { ...settings, [market]: { ...settings[market], ...changes } }
  if (changes.hidden?.includes(sort?.key)) sort = null
  savingLayout = true
  for (const button of [$('#choose'), $('#resetOrder'), $('#edit'), $('#add')]) button.disabled = true
  draw()
  try {
    await request('save', { settings })
  } catch (error) {
    settings = previous
    draw()
    $('#status').textContent = '列设置保存失败 · ' + error.message
  } finally {
    savingLayout = false
    for (const button of [$('#choose'), $('#resetOrder'), $('#edit'), $('#add')]) button.disabled = false
  }
}

// Use pointer capture so the drag stays inside the web view, including over other columns.
function enableColumnMove(button, keys, index) {
  let startX, target, scrollFrame, moved = false
  const header = $('thead tr')
  const clearMarker = () => {
    cancelAnimationFrame(scrollFrame)
    header.querySelector('.before, .after')?.classList.remove('before', 'after')
  }
  button.title = '拖动调整列序，单击排序'
  button.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0 || savingLayout) return
    moved = false
    startX = event.clientX
    button.setPointerCapture(event.pointerId)
  }
  button.onpointermove = event => {
    if (!button.hasPointerCapture(event.pointerId)) return
    const x = event.clientX
    if (!moved && Math.abs(x - startX) < 5) return
    moved = true
    button.classList.add('dragging')
    preview(x)
  }
  function preview(x) {
    clearMarker()
    if (!button.isConnected) return
    const main = $('main')
    const bounds = main.getBoundingClientRect()
    const step = x < bounds.left + 24 ? -12 : x > bounds.right - 24 ? 12 : 0
    if (step) {
      const previous = main.scrollLeft
      main.scrollLeft += step
      if (main.scrollLeft !== previous) scrollFrame = requestAnimationFrame(() => preview(x))
    }
    const cells = [...header.cells]
    const next = cells.find(cell => {
      const rect = cell.getBoundingClientRect()
      return x < rect.left + rect.width / 2
    })
    target = next ? next.cellIndex : cells.length
    if (target > index) target--
    if (target !== index) cells[target].classList.add(target < index ? 'before' : 'after')
  }
  button.onlostpointercapture = () => {
    clearMarker()
    button.classList.remove('dragging')
  }
  button.onpointerup = event => {
    clearMarker()
    if (!moved || !button.hasPointerCapture(event.pointerId) || index === target) return
    const visible = [...keys]
    const [key] = visible.splice(index, 1)
    visible.splice(target, 0, key)
    // Reorder only visible slots so hidden columns keep their original positions.
    const order = allColumns().map(([key]) => keys.includes(key) ? visible.shift() : key)
    saveLayout({ order })
  }
  button.addEventListener('click', event => {
    if (moved && event.detail) event.stopImmediatePropagation()
  })
}

function allColumns() {
  const defaults = [
    ['code', '代码'], ['name', '名称'], ['price', isStock() ? '现价' : '估算净值'],
    ['percent', isStock() ? '涨跌幅' : '估算涨幅', n => signed(n) + '%'],
    ['change', '涨跌额', n => signed(n, isStock() ? 3 : 4)],
    ['daily', '今日收益', signed], ['profit', '持仓收益', signed],
    ['rate', '收益率', n => signed(n, 3) + '%'], ['cost', '成本价'], ['units', '份额'],
    ['previous', isStock() ? '昨收' : '单位净值'],
    ...(isStock() ? [['high', '最高'], ['low', '最低']] : []),
    ['time', '行情时间']
  ]
  // Keep only known keys and append any columns added in later releases.
  const byKey = new Map(defaults.map(column => [column[0], column]))
  const keys = [...new Set([...(settings[market].order ?? []), ...byKey.keys()])].filter(key => byKey.has(key))
  return keys.map(key => byKey.get(key))
}

const choices = $('#choices')
function updateCount() {
  const total = choices.children.length
  const count = choices.querySelectorAll(':checked').length
  $('#apply').disabled = count === 0
  $('#count').textContent = count ? '已选 ' + count + ' / ' + total + ' 列' : '至少选择一列'
}

$('#choose').onclick = () => {
  $('#columnTitle').textContent = isStock() ? '股票显示列' : '基金显示列'
  choices.replaceChildren()
  for (const [key, title] of allColumns()) {
    const label = document.createElement('label')
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.value = key
    input.checked = !settings[market].hidden?.includes(key)
    label.append(input, title)
    choices.append(label)
  }
  updateCount()
  $('#columns').showModal()
}
choices.onchange = updateCount
$('#all').onclick = $('#none').onclick = event => {
  for (const input of choices.querySelectorAll('input')) input.checked = event.currentTarget.id === 'all'
  updateCount()
}
$('#dismiss').onclick = () => $('#columns').close()
$('#apply').onclick = () => {
  const hidden = [...choices.querySelectorAll('input:not(:checked)')].map(input => input.value)
  $('#columns').close()
  saveLayout({ hidden })
}

function draw(updateHeader = true) {
  const rows = entries().map(entry => {
    const quote = quotes.get(entry.code)
    return { ...entry, ...quote, ...position(entry, quote) }
  })
  $('section').hidden = !!rows.length
  $('table').hidden = !rows.length
  $('#empty').textContent = isStock() ? '还没有自选股票' : '还没有自选基金'
  $('#resetOrder').hidden = !rows.length || !settings[market].order?.length
  if (!rows.length) return

  const columns = allColumns().filter(([key]) => !settings[market].hidden?.includes(key))
  const keys = columns.map(([key]) => key)
  if (sort) {
    const { key, direction } = sort
    const numeric = !['code', 'name', 'time'].includes(key)
    rows.sort((a, b) => {
      const x = a[key] ?? '', y = b[key] ?? ''
      if (x === '' || y === '') return Number(x === '') - Number(y === '')
      return direction * (numeric ? x - y : x.localeCompare(y))
    })
  }
  // A quote refresh must not replace the button holding the pointer.
  if (updateHeader) {
    const header = $('thead tr')
    header.replaceChildren()
    for (const [key, label] of columns) {
      const th = document.createElement('th')
      if (key === 'code' || key === 'name') th.className = 'text-column'
      const button = document.createElement('button')
      const direction = sort?.key === key ? sort.direction : 0
      button.textContent = label + (direction ? direction > 0 ? ' ↑' : ' ↓' : '')
      enableColumnMove(button, keys, header.cells.length)
      button.onclick = () => {
        sort = direction === -1 ? null : { key, direction: direction ? -1 : 1 }
        draw()
      }
      th.append(button)
      header.append(th)
    }
  }
  const body = $('tbody')
  body.replaceChildren()
  for (const row of rows) {
    const tr = body.insertRow()
    for (const [key, , format] of columns) {
      const td = tr.insertCell()
      if (key === 'code' || key === 'name') td.className = 'text-column'
      const value = row[key]
      td.textContent = value == null || value === '' ? '—' : format ? format(value) : value
      if (format && settings[market].color && value) td.className = value > 0 ? 'up' : 'down'
    }
  }
}

async function refresh() {
  clearTimeout(timer)
  const current = ++revision
  const list = entries()
  const seconds = settings[market].interval
  $('#refresh').disabled = !list.length
  if (!list.length) {
    $('#status').textContent = ''
    draw()
    return
  }
  $('#status').textContent = '刷新中…'
  $('#refresh').disabled = true
  try {
    const text = await request(market, { codes: list.map(item => item.code) })
    if (current !== revision) return
    quotes = parseQuotes(market, text)
    const missing = list.filter(item => !quotes.has(item.code)).length
    const source = isStock() ? '腾讯' : '新浪'
    $('#status').textContent = source + ' · ' + new Date().toLocaleTimeString('zh-CN') +
      (missing ? ' · ' + missing + ' 项无行情，请检查代码' : seconds ? ' · ' + seconds + 's' : ' · 手动')
  } catch (e) {
    if (current !== revision) return
    quotes.clear()
    $('#status').textContent = e.message
  }
  draw(false)
  $('#refresh').disabled = false
  if (seconds && !document.hidden) timer = setTimeout(refresh, seconds * 1000)
}

function select(next) {
  market = next
  tabs.forEach(tab => tab.setAttribute('aria-pressed', tab.dataset.market === market))
  quotes.clear()
  sort = null
  draw()
  refresh()
}

function editing(active) {
  $('form').hidden = !active
  $('main').hidden = active
  $('#resetOrder').hidden = active || !settings[market].order?.length || !entries().length
  $('#edit').disabled = active
  $('#choose').disabled = active
  $('#refresh').disabled = active || !entries().length
  tabs.forEach(tab => tab.disabled = active)
  if (!active) return
  clearTimeout(timer)
  ++revision
  $('#status').textContent = ''
  $('#error').textContent = ''
  $('#label').textContent = isStock() ? '自选股票' : '自选基金'
  $('#codes').placeholder = isStock() ? 'sh000001;sz000001;hk00700;usAAPL,200,10' : '006250,3.66,1000;110013'
  const { codes, color, interval } = settings[market]
  $('#codes').value = codes
  $('#color').checked = color
  $('#interval').value = interval
  $('#codes').focus()
}

// OpenIDEA allows scripts but blocks form submissions before the submit event.
$('#save').onclick = async () => {
  $('#save').disabled = $('#cancel').disabled = true
  try {
    const codes = $('#codes').value.trim()
    watchlist(market, codes)
    const next = { ...settings, [market]: { ...settings[market], codes, interval: +$('#interval').value, color: $('#color').checked } }
    await request('save', { settings: next })
    settings = next
    editing(false)
    select(market)
  } catch (e) {
    $('#error').textContent = e.message
  } finally {
    $('#save').disabled = $('#cancel').disabled = false
  }
}

async function load() {
  $('#refresh').disabled = true
  tabs.forEach(tab => tab.disabled = true)
  try {
    settings = await request('load') ?? {
      stock: { codes: '', interval: 10, color: false },
      fund: { codes: '', interval: 60, color: false }
    }
    editing(false)
    select(settings.stock.codes || !settings.fund.codes ? 'stock' : 'fund')
  } catch (e) {
    $('#status').textContent = '读取自选失败 · ' + e.message
    $('#refresh').disabled = false
  }
}

tabs.forEach(tab => tab.onclick = () => select(tab.dataset.market))
$('#edit').onclick = $('#add').onclick = () => editing(true)
$('#cancel').onclick = () => { editing(false); refresh() }
$('#resetOrder').onclick = () => saveLayout({ order: [] })
$('#refresh').onclick = () => settings ? refresh() : load()
document.addEventListener('visibilitychange', () => {
  clearTimeout(timer)
  if (!document.hidden && settings && $('form').hidden && settings[market].interval) refresh()
})
load()
