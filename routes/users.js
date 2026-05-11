const express = require('express')
const router = express.Router()
const prisma = require('../services/prisma')

// GET /api/users/:id
router.get('/:id', async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.params.id },
    include: { subscriptions: true },
  })
  if (!user) return res.status(404).json({ error: 'User not found' })
  res.json(user)
})

// POST /api/users — create or upsert user (called from Clerk webhook)
router.post('/', async (req, res) => {
  const { email, name, clerkId } = req.body
  if (!email || !name) return res.status(400).json({ error: 'email and name are required' })

  const user = await prisma.user.upsert({
    where: { email },
    update: { name, clerkId: clerkId || undefined },
    create: { email, name, clerkId: clerkId || undefined },
  })

  res.status(201).json(user)
})

// PATCH /api/users/:id
router.patch('/:id', async (req, res) => {
  const { name } = req.body
  const user = await prisma.user.update({
    where: { id: req.params.id },
    data: { name },
  })
  res.json(user)
})

// GET /api/users/:id/stats — dashboard summary
router.get('/:id/stats', async (req, res) => {
  const { id } = req.params
  const trades = await prisma.trade.findMany({ where: { userId: id } })

  const closed = trades.filter(t => t.pnl !== null)
  const totalPnl = closed.reduce((s, t) => s + (t.pnl || 0), 0)
  const wins = closed.filter(t => (t.pnl || 0) > 0).length
  const losses = closed.filter(t => (t.pnl || 0) < 0).length
  const winRate = closed.length ? ((wins / closed.length) * 100).toFixed(1) : 0

  res.json({
    totalTrades: trades.length,
    closedTrades: closed.length,
    totalPnl: parseFloat(totalPnl.toFixed(2)),
    wins,
    losses,
    winRate: parseFloat(winRate),
  })
})

module.exports = router
