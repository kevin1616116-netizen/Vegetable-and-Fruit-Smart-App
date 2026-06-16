import { MongoClient } from 'mongodb'
import https from 'https'
import { setDefaultResultOrder } from 'dns'
setDefaultResultOrder('ipv4first') // Fix: Windows Node.js 18+ IPv6 DNS 問題

let cachedClient = null

async function getDb() {
  if (cachedClient) return cachedClient.db('veggie_db')
  const client = new MongoClient(process.env.MONGODB_URI)
  await client.connect()
  cachedClient = client
  return client.db('veggie_db')
}

// 農業部「市場名稱」對應到「台灣縣市」的對照表
function getCityFromMarket(marketName) {
  if (!marketName) return '全台平均'
  if (marketName.includes('台北') || marketName.includes('臺北')) return '臺北市'
  if (marketName.includes('板橋') || marketName.includes('三重')) return '新北市'
  if (marketName.includes('桃園')) return '桃園市'
  if (marketName.includes('台中') || marketName.includes('臺中') || marketName.includes('豐原') || marketName.includes('東勢')) return '臺中市'
  if (marketName.includes('彰化') || marketName.includes('溪湖')) return '彰化縣'
  if (marketName.includes('南投')) return '南投縣'
  if (marketName.includes('雲林') || marketName.includes('西螺')) return '雲林縣'
  if (marketName.includes('嘉義')) return '嘉義市'
  if (marketName.includes('台南') || marketName.includes('臺南')) return '臺南市'
  if (marketName.includes('高雄') || marketName.includes('鳳山')) return '高雄市'
  if (marketName.includes('屏東')) return '屏東縣'
  if (marketName.includes('宜蘭')) return '宜蘭縣'
  if (marketName.includes('花蓮')) return '花蓮縣'
  if (marketName.includes('台東') || marketName.includes('臺東')) return '臺東縣'
  return '全台平均' // 若無法辨識，視為全台通用或未知
}

// 從農業部開放資料 API 抓取資料 ($top=25000 擴大抓取範圍，以取得更多歷史天數的資料)
function fetchMOAData() {
  return new Promise((resolve, reject) => {
    const url = 'https://data.moa.gov.tw/Service/OpenData/FromM/FarmTransData.aspx?$top=25000'
    const req = https.get(url, { rejectUnauthorized: false }, resp => {
      let raw = ''
      resp.on('data', chunk => (raw += chunk))
      resp.on('end', () => {
        try {
          resolve(JSON.parse(raw))
        } catch {
          reject(new Error('無法解析農業部回傳的資料'))
        }
      })
    })
    req.on('error', reject)
    req.setTimeout(20000, () => {
      req.destroy()
      reject(new Error('農業部 API 連線逾時（超過 20 秒）'))
    })
  })
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-sync-token')
  if (req.method === 'OPTIONS') return res.status(200).end()

  const isVercelCron = req.headers['x-vercel-cron'] === '1'
  const token = req.headers['x-sync-token'] || (req.body && req.body.token)

  if (!isVercelCron && token !== process.env.SYNC_SECRET) {
    return res.status(401).json({ error: '未授權：SYNC_SECRET 不正確' })
  }

  try {
    console.log('[sync] 開始從農業部抓取資料...')
    const data = await fetchMOAData()

    const db = await getDb()
    const col = db.collection('vegetable_prices')

    //過濾與清理資料
    const records = data
      .filter(item => {
        const price = parseFloat(item['平均價'])
        return !isNaN(price) && price > 0 && item['作物名稱']
      })
      .map(item => ({
        name: item['作物名稱'].trim(),
        market: item['市場名稱'] || '未知市場',
        city: getCityFromMarket(item['市場名稱']),
        avgPrice: parseFloat(item['平均價']),
        tradeVolume: parseFloat(item['交易量'] || 0),
        date: item['交易日期'] || '',
        syncedAt: new Date().toISOString(),
      }))

    if (records.length > 0) {
      // 使用 bulkWrite 來更新或新增，以此保留歷史資料，且避免重複寫入同一天的資料
      const bulkOps = records.map(record => ({
        updateOne: {
          filter: { name: record.name, market: record.market, date: record.date },
          update: { $set: record },
          upsert: true
        }
      }))
      
      const result = await col.bulkWrite(bulkOps, { ordered: false })
      
      const message = `✅ 同步完成！新增 ${result.upsertedCount} 筆，更新 ${result.modifiedCount} 筆。總筆數: ${records.length}`
      console.log('[sync]', message)
      return res.json({ success: true, message, details: result })
    }

    return res.json({ success: true, message: '沒有解析出有效的蔬果價格資料。' })
  } catch (err) {
    console.error('[sync] Error:', err.message)
    return res.status(500).json({ error: err.message })
  }
}
