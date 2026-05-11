require('dotenv').config()
const express = require('express')
const cors = require('cors')

const app = express()
const PORT = process.env.PORT || 5000

app.use(cors({ origin: process.env.FRONTEND_URL || '*' }))
app.use(express.json())

app.get('/', (req, res) => {
  res.send('TraderMind API running')
})

app.listen(PORT, '0.0.0.0', () => {
  console.log(`TraderMind API running on port ${PORT}`)
})
