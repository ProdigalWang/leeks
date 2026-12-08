import test from 'node:test'
import assert from 'node:assert/strict'
import { watchlist, parseQuotes, position } from '../web/market.mjs'

test('IDEA lists retain sequence, optional fields and legacy stock lots', () => {
  assert.deepEqual(watchlist('stock', ' sh000001;SZ000001,500；hk00700,100,;\nusaapl,-2.1,3;'), [
    { code: 'sh000001', cost: '', units: '' },
    { code: 'sz000001', cost: '', units: '500' },
    { code: 'hk00700', cost: '100', units: '' },
    { code: 'usAAPL', cost: '-2.1', units: '3' }
  ])
  assert.deepEqual(watchlist('fund', '006250,,1.25'), [{ code: '006250', cost: '', units: '1.25' }])
  assert.deepEqual(watchlist('stock', ''), [])
})

test('invalid lists cannot overwrite valid settings', () => {
  for (const text of ['600519', 'hk1', 'usAAPL;usaapl', 'sz000001,abc', 'sh600519,20,-1', 'usBILI,,,']) {
    assert.throws(() => watchlist('stock', text))
  }
  assert.throws(() => watchlist('fund', '00625'))
  assert.throws(() => watchlist('fund', Array.from({ length: 101 }, (_, i) => 100000 + i).join(';')))
})

test('Tencent fields and timestamps are matched by code, not row number', () => {
  const fields = ['1','上证指数','000001','3629.74','3632.59']
  fields.length = 30
  fields.push('20261215112448','-2.85','-0.08','3635.13','3615.52')
  const quotes = parseQuotes('stock', 'v_bad="";\nv_sh000001="' + fields.join('~') + '";')
  assert.equal(quotes.size, 1)
  assert.deepEqual(quotes.get('sh000001'), {
    name: '上证指数', price: '3629.74', time: '2026-12-15 11:24:48',
    percent: -0.08, change: -2.85, previous: '3632.59', high: '3635.13', low: '3615.52'
  })
})

test('Sina estimated NAV, previous NAV and percentage stay distinct', () => {
  const data = 'var hq_str_fu_006250="示例基金,10:00:00,2.2196,2.2155,2.2155,0,0.1845,2026-12-15";'
  const quote = parseQuotes('fund', data).get('006250')
  assert.equal(quote.percent, 0.1845)
  assert.equal(quote.price, '2.2196')
  assert.equal(quote.previous, '2.2155')
  const result = position({ cost: '3.66', units: '1000' }, quote)
  assert.equal(result.profit.toFixed(2), '-1440.40')
  assert.equal(result.daily.toFixed(2), '4.10')
  assert.equal(parseQuotes('fund', 'var hq_str_fu_006250="";').size, 0)
})

test('missing prices or costs do not become zero-cost holdings', () => {
  const q = { price: '12', change: -1 }
  assert.deepEqual(position({ cost: '', units: '20' }, q), { daily: -20, profit: null, rate: null })
  assert.deepEqual(position({ cost: '-2', units: '20' }, q), { daily: -20, profit: 280, rate: 0 })
  assert.deepEqual(position({ cost: '10', units: '' }, q), { daily: null, profit: null, rate: 20 })
  assert.deepEqual(position({ cost: '10', units: '20' }, undefined), {})
})
