const stockCode = /^(?:(?:sh|sz|bj)\d{6}|hk\d{5}|us[A-Z0-9][A-Z0-9.-]{0,15})$/
const decimal = /^-?(?:\d+\.?\d*|\.\d+)$/

export function watchlist(market, text) {
  const entries = new Map()
  for (const item of text.split(/[;；\n]/).map(s => s.trim()).filter(Boolean)) {
    const fields = item.split(/[,，]/).map(s => s.trim())
    let [code, cost = '', units = ''] = fields
    if (market === 'stock') code = code.slice(0, 2).toLowerCase() + code.slice(2).toUpperCase()
    if (!(market === 'stock' ? stockCode : /^\d{6}$/).test(code)) {
      throw new Error('代码格式有误 · ' + code)
    }
    if (entries.has(code)) throw new Error('代码重复 · ' + code)
    if (fields.length > 3 || [cost, units].some(s => s && (!decimal.test(s) || s.length > 20)) || +units < 0) {
      throw new Error('请检查成本和份额 · ' + code)
    }
    // Old StockBean configs use a whole lot in the second field for quantity.
    if (market === 'stock' && fields.length === 2 && /^\d+$/.test(cost) && +cost % 100 === 0) {
      units = cost
      cost = ''
    }
    entries.set(code, { code, cost, units })
  }
  if (entries.size > 100) throw new Error('每组最多支持 100 个代码')
  return [...entries.values()]
}

export function parseQuotes(market, text) {
  const quotes = new Map()
  const stock = market === 'stock'
  const pattern = stock ? /v_(\w[\w.-]*)="([^"]*)"/g : /var hq_str_fu_(\d{6})="([^"]*)"/g
  for (const [, code, value] of text.matchAll(pattern)) {
    const f = value.split(stock ? '~' : ',')
    const [name, price, percent, time] = stock
      ? [f[1], f[3], f[32], f[30]?.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/, '$1-$2-$3 $4:$5:$6')]
      : [f[0], f[2], f[6], f[7] && f[7] + ' ' + f[1]]
    if (!name || !time || !decimal.test(price) || +price <= 0 || !decimal.test(percent)) continue
    if (!stock && (!decimal.test(f[3]) || +f[3] <= 0)) continue
    const change = stock ? (decimal.test(f[31]) ? +f[31] : null) : +price - +f[3]
    quotes.set(code, {
      name, price, percent: +percent, time, change,
      previous: stock ? f[4] : f[3], high: f[33], low: f[34]
    })
  }
  return quotes
}

export function position({ cost, units }, quote) {
  if (!quote) return {}
  const difference = quote.price - cost
  return {
    daily: units && quote.change != null ? quote.change * units : null,
    profit: cost && units ? difference * units : null,
    rate: cost ? (+cost > 0 ? difference / cost * 100 : 0) : null
  }
}
