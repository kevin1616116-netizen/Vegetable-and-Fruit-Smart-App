import https from 'https'
import { setDefaultResultOrder } from 'dns'
setDefaultResultOrder('ipv4first')

// 氣象署縣市名稱對照（地圖上的中文名 → 氣象署接受的名稱）
const CITY_NAME_MAP = {
  '臺北市': '臺北市',
  '新北市': '新北市',
  '桃園市': '桃園市',
  '臺中市': '臺中市',
  '彰化縣': '彰化縣',
  '南投縣': '南投縣',
  '雲林縣': '雲林縣',
  '嘉義市': '嘉義市',
  '臺南市': '臺南市',
  '高雄市': '高雄市',
  '屏東縣': '屏東縣',
  '宜蘭縣': '宜蘭縣',
  '花蓮縣': '花蓮縣',
  '臺東縣': '臺東縣',
  '全台平均': '臺北市', // fallback
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS')
  if (req.method === 'OPTIONS') return res.status(200).end()

  const city = req.query.city || '臺北市'
  const locationName = CITY_NAME_MAP[city] || '臺北市'
  const key = process.env.CWA_API_KEY

  const url = `https://opendata.cwa.gov.tw/api/v1/rest/datastore/F-C0032-001?Authorization=${key}&locationName=${encodeURIComponent(locationName)}`

  try {
    const data = await new Promise((resolve, reject) => {
      const req2 = https.get(url, { rejectUnauthorized: false }, resp => {
        let raw = ''
        resp.on('data', chunk => (raw += chunk))
        resp.on('end', () => {
          try { resolve(JSON.parse(raw)) }
          catch { reject(new Error('解析失敗')) }
        })
      })
      req2.on('error', reject)
      req2.setTimeout(8000, () => { req2.destroy(); reject(new Error('逾時')) })
    })

    const loc = data.records?.location?.[0]
    if (!loc) return res.status(404).json({ error: '找不到該縣市的天氣資料' })

    const el = loc.weatherElement
    const wx   = el[0].time[0].parameter.parameterName  // 天氣現象
    const pop  = el[1].time[0].parameter.parameterName  // 降雨機率
    const minT = el[2].time[0].parameter.parameterName  // 最低溫
    const maxT = el[4].time[0].parameter.parameterName  // 最高溫

    // 根據天氣現象決定 emoji
    let emoji = '☀️'
    if (wx.includes('雨')) emoji = wx.includes('雷') ? '⛈️' : '🌧️'
    else if (wx.includes('陰')) emoji = '☁️'
    else if (wx.includes('多雲')) emoji = '⛅'
    else if (wx.includes('晴')) emoji = pop > 30 ? '⛅' : '☀️'

    return res.json({
      city: locationName,
      wx,
      emoji,
      minT,
      maxT,
      pop,
      summary: `${wx}，${minT}~${maxT}°C，降雨 ${pop}%`
    })
  } catch (err) {
    console.error('[api/weather] Error:', err.message)
    return res.status(500).json({ error: '氣象資料暫時無法取得' })
  }
}
