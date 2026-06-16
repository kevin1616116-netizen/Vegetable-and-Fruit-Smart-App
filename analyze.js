import Groq from 'groq-sdk'
import https from 'https'
import { setDefaultResultOrder } from 'dns'
setDefaultResultOrder('ipv4first') // Fix: Windows Node.js 18+ IPv6 DNS 問題

const CITY_NAME_MAP = {
  '臺北市': '臺北市', '新北市': '新北市', '桃園市': '桃園市', '臺中市': '臺中市',
  '彰化縣': '彰化縣', '南投縣': '南投縣', '雲林縣': '雲林縣', '嘉義市': '嘉義市',
  '臺南市': '臺南市', '高雄市': '高雄市', '屏東縣': '屏東縣', '宜蘭縣': '宜蘭縣',
  '花蓮縣': '花蓮縣', '臺東縣': '臺東縣', '全台平均': '臺北市',
}

// 向氣象署取得天氣資訊（伺服器端呼叫，繞過 CORS 限制）
function fetchWeather(city) {
  return new Promise(resolve => {
    const key = process.env.CWA_API_KEY
    const locationName = CITY_NAME_MAP[city] || '臺北市'
    const url = `https://opendata.cwa.gov.tw/api/v1/rest/datastore/F-C0032-001?Authorization=${key}&locationName=${encodeURIComponent(locationName)}`

    const req = https.get(url, { rejectUnauthorized: false }, resp => {
      let raw = ''
      resp.on('data', chunk => (raw += chunk))
      resp.on('end', () => {
        try {
          const json = JSON.parse(raw)
          const el = json.records.location[0].weatherElement
          const wx   = el[0].time[0].parameter.parameterName
          const pop  = el[1].time[0].parameter.parameterName
          const minT = el[2].time[0].parameter.parameterName
          const maxT = el[4].time[0].parameter.parameterName
          resolve(`${wx}，氣溫 ${minT}~${maxT}°C，降雨機率 ${pop}%`)
        } catch {
          resolve('暫時無法取得氣象資訊')
        }
      })
    })
    req.on('error', () => resolve('氣象服務暫時無法連線'))
    req.setTimeout(6000, () => {
      req.destroy()
      resolve('氣象服務連線逾時')
    })
  })
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
  if (req.method === 'OPTIONS') return res.status(200).end()
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  const { name, currentPrice, city = '臺中市', history = [] } = req.body || {}
  if (!name) return res.status(400).json({ error: '請提供蔬果名稱 (name)' })

  try {
    // 同步取得天氣（伺服器端呼叫，Key 不外洩）
    const weatherInfo = await fetchWeather(city)
    const currentMonth = new Date().getMonth() + 1

    // 整理最近 10 筆價格作為 prompt 背景資料
    const recentPrices = history
      .slice(-10)
      .map(h => `${h.date}: NT$${h.price}`)
      .join(' → ')

    const prompt = `
你是一位精準、俵落的市場採購專家兼五星級主厨。請根據以下資訊直接給出分析，【絕對禁止】任何打招呼、自我介紹或結語。

【商品】${name}　【市場標價】NT$${currentPrice}/公斤
【月份】${currentMonth}月　【天氣】${weatherInfo}
【近期價格走勢】${recentPrices || '無歷史資料'}

下方是一個「必填檡板」，不得省略任何區塊。重點字詞用 **粗體** 標示，區塊間請空一行：

📌 【市場預測與決策】
- **趨勢預測**：結合天氣與歷史波動，精簡分析接下來的漲跌走向。
- **價格評估**：明確指出這價格是「賺到了」、「價格合理」還是「被當盤子」。
- **最終決策**：給出明確指令（買爆它 / 適量購買 / 換別的）。

💡 【挑選秘訣】
- 列出 2 項最實用的外觀或手感挑選技巧（請簡潔有力）。

🍳 【私房菜單與作法】
推薦 2 道適合此季節的家常料理。
對於每道料理，請必須依照以下格式輸出：
《料理名稱》
1. 第一步驟
2. 第二步驟
3. 第三步驟
4. 第四步驟（此步必填，勿省略）

💪 【營養重點】
- 用一句話精準說明最大的營養價值與建議每日食用量。
`

    const groq = new Groq({ apiKey: process.env.GROQ_API_KEY })

    const completion = await groq.chat.completions.create({
      model: 'llama-3.3-70b-versatile', // 更強模型，隨時遵守模板且中文更自然
      messages: [
        {
          role: 'system',
          content: '你是一位精準專業的市場採購專家，只使用繁體中文回答。不管問什麼，一定要輸出全部 4 個區塊（市場預測與決策、挑選秘訣、私房菜單與作法、營養重點），不說廢話。',
        },
        {
          role: 'user',
          content: prompt,
        },
      ],
      temperature: 0.7,
      max_tokens: 2048,
    })

    const analysis = completion.choices[0]?.message?.content?.trim() || '無法取得分析結果'

    return res.json({ analysis, weather: weatherInfo })
  } catch (err) {
    console.error('[api/analyze] Error:', err.message)
    return res.status(500).json({ error: 'AI 分析服務暫時無法使用，請稍後再試。' })
  }
}
