const express = require('express')
const multer = require('multer')
const csv = require('csv-parser')
const fs = require('fs')
const path = require('path')
const { createHash } = require('crypto')
const router = express.Router()
const prisma = require('../services/prisma')

const uploadDir = path.join(__dirname, '../uploads')
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true })

const storage = multer.diskStorage({
  destination: uploadDir,
  filename: (_req, file, cb) => cb(null, `${Date.now()}-${file.originalname}`),
})

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
  fileFilter: (_req, file, cb) => {
    const allowed = ['.csv', '.xlsx', '.html', '.htm']
    const ext = path.extname(file.originalname).toLowerCase()
    if (allowed.includes(ext)) cb(null, true)
    else cb(new Error(`Unsupported file type: ${ext}`))
  },
})

// ─── Header alias maps ────────────────────────────────────────────────────────

const HEADER_MAP = {
  // trade id
  trade_id: 'tradeId', id: 'tradeId', ticket: 'tradeId', order_id: 'tradeId',
  // symbol
  symbol: 'symbol', tradingsymbol: 'symbol', trading_symbol: 'symbol', instrument: 'symbol', scrip: 'symbol',
  // side
  side: 'side', type: 'side', direction: 'side', transaction_type: 'side', trade_type: 'side',
  // quantity
  quantity: 'quantity', qty: 'quantity', volume: 'quantity', lots: 'quantity', traded_quantity: 'quantity', filled_quantity: 'quantity',
  // entry
  entry: 'entryPrice', entry_price: 'entryPrice', price: 'entryPrice', average_price: 'entryPrice', buy_price: 'entryPrice', open_price: 'entryPrice', trade_price: 'entryPrice',
  // exit
  exit: 'exitPrice', exit_price: 'exitPrice', sell_price: 'exitPrice', close_price: 'exitPrice',
  // pnl
  pnl: 'pnl', profit: 'pnl', net_pnl: 'pnl', realized_pnl: 'pnl',
  // fees
  fees: 'fees', commission: 'fees', brokerage: 'fees',
  // taxes
  taxes: 'taxes', stt: 'taxes',
  // dates
  date: 'openTime', open_time: 'openTime', entry_time: 'openTime', trade_date: 'openTime',
  order_execution_time: 'openTime', exchange_timestamp: 'openTime', fill_time: 'openTime', exchange_time: 'openTime',
  close_time: 'closeTime', exit_time: 'closeTime',
  // misc
  strategy: 'strategy', setup: 'strategy', notes: 'notes', remarks: 'notes', currency: 'currency',
}

function normalizeKey(k) {
  return k.toLowerCase().trim().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '')
}

function normalizeSide(raw = '') {
  const s = raw.toUpperCase().trim()
  if (['BUY', 'LONG', 'B'].includes(s)) return 'BUY'
  return 'SELL'
}

function detectAssetClass(symbol = '') {
  const s = symbol.toUpperCase()
  if (/NIFTY|BANKNIFTY|SENSEX|FINNIFTY/.test(s)) return 'Indian Index'
  if (/USDT|BTC|ETH|SOL|BNB|XRP/.test(s)) return 'Crypto'
  if (/USD|EUR|GBP|JPY|AUD|CAD|CHF|NZD/.test(s)) return 'Forex'
  if (/XAUUSD|XAGUSD|GOLD|SILVER|OIL|CRUDE/.test(s)) return 'Metals/Commodities'
  return 'Indian Stock'
}

function parseCSVFile(filePath) {
  return new Promise((resolve, reject) => {
    const trades = []
    const errors = []
    const seen = new Set()
    let rowNum = 1

    fs.createReadStream(filePath)
      .pipe(csv())
      .on('data', (rawRow) => {
        rowNum++
        // Normalize headers
        const row = {}
        for (const [k, v] of Object.entries(rawRow)) {
          const mapped = HEADER_MAP[normalizeKey(k)]
          if (mapped) row[mapped] = String(v).trim()
          else row[normalizeKey(k)] = String(v).trim()
        }

        const symbol = (row.symbol || '').toUpperCase().replace(/\s+/g, '')
        if (!symbol) { errors.push({ row: rowNum, message: 'Missing symbol' }); return }

        const openTime = row.openTime ? new Date(row.openTime) : null
        if (!openTime || isNaN(openTime.getTime())) {
          errors.push({ row: rowNum, message: `Invalid date: ${row.openTime}` }); return
        }

        const tradeId = row.tradeId || `${symbol}-${openTime.getTime()}`
        if (seen.has(tradeId)) return // skip duplicate
        seen.add(tradeId)

        trades.push({
          symbol,
          side: normalizeSide(row.side),
          assetClass: detectAssetClass(symbol),
          quantity: parseFloat(row.quantity || '0'),
          entryPrice: parseFloat(row.entryPrice || '0'),
          exitPrice: row.exitPrice ? parseFloat(row.exitPrice) : null,
          pnl: row.pnl ? parseFloat(row.pnl) : null,
          fees: parseFloat(row.fees || '0'),
          taxes: parseFloat(row.taxes || '0'),
          currency: row.currency || 'INR',
          openTime,
          closeTime: row.closeTime ? new Date(row.closeTime) : null,
          strategy: row.strategy || null,
          notes: row.notes || null,
        })
      })
      .on('end', () => resolve({ trades, errors, duplicates: rowNum - 1 - trades.length - errors.length }))
      .on('error', reject)
  })
}

// POST /api/import/upload
router.post('/upload', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' })
  if (!req.body.userId) return res.status(400).json({ error: 'userId is required' })

  const { userId, broker = 'generic' } = req.body
  const fileBuffer = fs.readFileSync(req.file.path)
  const fileHash = createHash('sha256').update(fileBuffer).digest('hex')

  // Duplicate upload check
  const existing = await prisma.importJob.findFirst({
    where: { userId, fileHash, status: 'completed' },
  })
  if (existing) {
    fs.unlinkSync(req.file.path)
    return res.status(422).json({ error: 'Duplicate statement: this file has already been imported' })
  }

  const job = await prisma.importJob.create({
    data: { userId, broker, source: 'file', status: 'processing', fileName: req.file.originalname, fileHash },
  })

  // Parse and import
  try {
    const ext = path.extname(req.file.originalname).toLowerCase()
    if (ext !== '.csv') {
      fs.unlinkSync(req.file.path)
      await prisma.importJob.update({ where: { id: job.id }, data: { status: 'failed', errorMessage: `${ext} parsing coming soon. Use CSV for now.` } })
      return res.status(422).json({ error: `${ext} parsing coming soon. Use CSV for now.` })
    }

    const { trades, errors } = await parseCSVFile(req.file.path)
    fs.unlinkSync(req.file.path)

    let imported = 0
    for (const t of trades) {
      try {
        await prisma.trade.create({ data: { ...t, userId, broker, importJobId: job.id } })
        imported++
      } catch { /* skip duplicate DB constraint */ }
    }

    await prisma.importJob.update({
      where: { id: job.id },
      data: {
        status: 'completed', totalTrades: trades.length,
        importedTrades: imported, failedTrades: errors.length,
        completedAt: new Date(),
      },
    })

    res.status(201).json({ jobId: job.id, status: 'completed', imported, errors: errors.length })
  } catch (err) {
    if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path)
    await prisma.importJob.update({ where: { id: job.id }, data: { status: 'failed', errorMessage: err.message } })
    res.status(500).json({ error: err.message })
  }
})

// GET /api/import/history
router.get('/history', async (req, res) => {
  const { userId, page = 1, limit = 20 } = req.query
  if (!userId) return res.status(400).json({ error: 'userId is required' })

  const skip = (parseInt(page) - 1) * parseInt(limit)
  const [jobs, total] = await Promise.all([
    prisma.importJob.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      skip, take: parseInt(limit),
    }),
    prisma.importJob.count({ where: { userId } }),
  ])

  res.json({ jobs, total, page: parseInt(page) })
})

// GET /api/import/status/:jobId
router.get('/status/:jobId', async (req, res) => {
  const job = await prisma.importJob.findUnique({ where: { id: req.params.jobId } })
  if (!job) return res.status(404).json({ error: 'Job not found' })
  res.json(job)
})

// DELETE /api/import/:jobId
router.delete('/:jobId', async (req, res) => {
  await prisma.importJob.delete({ where: { id: req.params.jobId } })
  res.json({ success: true })
})

module.exports = router
