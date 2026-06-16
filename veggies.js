import { MongoClient } from 'mongodb'
import { setDefaultResultOrder } from 'dns'
setDefaultResultOrder('ipv4first') // Fix: Windows Node.js 18+ 預設 IPv6 導致 MongoDB SRV 查詢失敗

// 連線快取：Vercel serverless 同一容器內可重用連線
let cachedClient = null

async function getDb() {
  if (cachedClient) return cachedClient.db('veggie_db')
  const client = new MongoClient(process.env.MONGODB_URI)
  await client.connect()
  cachedClient = client
  return client.db('veggie_db')
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS')
  if (req.method === 'OPTIONS') return res.status(200).end()

  const { action, name, city } = req.query

  try {
    const db = await getDb()
    const col = db.collection('vegetable_prices')

    // --- 取得所有蔬果品項名稱（用於自動完成搜尋）---
    if (action === 'names') {
      const names = await col.distinct('name')
      const filtered = names
        .filter(n => n && n !== '未知作物' && n.trim() !== '')
        .sort((a, b) => a.localeCompare(b, 'zh-TW'))
      return res.json({ names: filtered, total: filtered.length })
    }

    // --- 查詢特定蔬果的歷史價格 ---
    if (name) {
      const searchName = name.split('-')[0].trim()
      
      // 共用的 Pipeline 建立函數
      const buildPipeline = (matchConditions) => [
        { $match: matchConditions },
        {
          $group: {
            _id: '$date',
            avgPrice: { $avg: '$avgPrice' },
            totalVolume: { $sum: '$tradeVolume' },
          },
        },
        { $sort: { _id: 1 } },
      ]

      let matchConditions = {
        name: { $regex: searchName, $options: 'i' },
        avgPrice: { $gt: 0 }
      }

      // 如果有指定縣市，先加上縣市過濾
      let isFallback = false
      let records = []
      
      if (city && city !== '全台平均') {
        const cityMatch = { ...matchConditions, city }
        records = await col.aggregate(buildPipeline(cityMatch)).toArray()
        
        // 若該縣市完全無資料，觸發 Fallback 退回全台平均
        if (records.length === 0) {
          isFallback = true
          records = await col.aggregate(buildPipeline(matchConditions)).toArray()
        }
      } else {
        // 選擇全台平均
        records = await col.aggregate(buildPipeline(matchConditions)).toArray()
      }

      if (records.length === 0) {
        return res.status(404).json({ error: '查無資料，請確認名稱是否正確或執行資料同步。' })
      }

      const history = records.map(r => ({
        date: String(r._id),
        price: Math.round(r.avgPrice * 10) / 10,
        volume: Math.round(r.totalVolume),
      }))

      // 最新一筆不一定是今天，而是資料庫中該蔬果最新的日期（也就是滿足「從最近歷史找」的需求）
      const latest = history[history.length - 1]
      const prev = history.length > 1 ? history[history.length - 2] : latest
      const priceChange =
        prev.price > 0
          ? Math.round(((latest.price - prev.price) / prev.price) * 1000) / 10
          : 0

      return res.json({
        name: searchName,
        currentPrice: latest.price,
        priceChange,
        lastDate: latest.date,
        lastVolume: latest.volume,
        history,
        isFallback,
        usedCity: isFallback ? '全台平均' : (city || '全台平均')
      })
    }

    return res.status(400).json({ error: '請提供 action=names 或 name=蔬果名稱 參數' })
  } catch (err) {
    console.error('[api/veggies] Error:', err.message)
    return res.status(500).json({ error: '資料庫連線失敗，請稍後再試。' })
  }
}
