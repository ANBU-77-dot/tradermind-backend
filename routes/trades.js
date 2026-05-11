const express = require('express')
const router = express.Router()
const prisma = require('../services/prisma')

// GET /api/trades — list trades for a user
router.get('/', async (req, res) => {
  const { userId, broker, symbol, from, to, page = 1, limit = 50 } = req.query
  if (!userId) return res.status(400).json({ error: 'userId is required' })

  const where = { userId }
  if (broker) where.broker = broker
  if (symbol) where.symbol = { contains: symbol, mode: 'insensitive' }
  if (from || to) {
    where.openTime = {}
    if (from) where.openTime.gte = new Date(from)
    if (to) where.openTime.lte = new Date(to)
  }

  const skip = (parseInt(page) - 1) * parseInt(limit)
  const [trades, total] = await Promise.all([
    prisma.trade.findMany({
      where,
      orderBy: { openTime: 'desc' },
      skip,
      take: parseInt(limit),
    }),
    prisma.trade.count({ where }),
  ])

  res.json({ trades, total, page: parseInt(page), limit: parseInt(limit) })
})

// GET /api/trades/:id
router.get('/:id', async (req, res) => {
  const trade = await prisma.trade.findUnique({ where: { id: req.params.id } })
  if (!trade) return res.status(404).json({ error: 'Trade not found' })
  res.json(trade)
})

// POST /api/trades — create manual trade
router.post('/', async (req, res) => {
  const {
    userId, symbol, side, assetClass, quantity, entryPrice,
    exitPrice, pnl, fees, taxes, currency, openTime, closeTime,
    strategy, notes, broker,
  } = req.body

  if (!userId || !symbol || !side || !quantity || !entryPrice || !openTime) {
    return res.status(400).json({ error: 'Missing required fields: userId, symbol, side, quantity, entryPrice, openTime' })
  }

  const trade = await prisma.trade.create({
    data: {
      userId, symbol: symbol.toUpperCase(), side, assetClass: assetClass || 'Indian Stock',
      quantity: parseFloat(quantity), entryPrice: parseFloat(entryPrice),
      exitPrice: exitPrice ? parseFloat(exitPrice) : null,
      pnl: pnl ? parseFloat(pnl) : null,
      fees: parseFloat(fees || 0), taxes: parseFloat(taxes || 0),
      currency: currency || 'INR',
      openTime: new Date(openTime),
      closeTime: closeTime ? new Date(closeTime) : null,
      strategy: strategy || null, notes: notes || null,
      broker: broker || 'manual',
    },
  })

  res.status(201).json(trade)
})

// PATCH /api/trades/:id
router.patch('/:id', async (req, res) => {
  const allowed = ['exitPrice', 'pnl', 'fees', 'taxes', 'closeTime', 'strategy', 'notes']
  const data = {}
  for (const key of allowed) {
    if (req.body[key] !== undefined) data[key] = req.body[key]
  }
  if (Object.keys(data).length === 0) {
    return res.status(400).json({ error: 'No valid fields to update' })
  }

  const trade = await prisma.trade.update({ where: { id: req.params.id }, data })
  res.json(trade)
})

// DELETE /api/trades/:id
router.delete('/:id', async (req, res) => {
  await prisma.trade.delete({ where: { id: req.params.id } })
  res.json({ success: true })
})

module.exports = router
