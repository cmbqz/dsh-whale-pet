/**
 * 渲染进程：角色显示 + 余额胶囊 + 气泡 + 明细面板 + 互动动作
 *
 * 交互约定（重要）：
 *   角色本体 = 纯互动，单击/双击只会逗它，绝不弹面板。
 *   想看图面板 → 点左下角那个「余额胶囊」。
 *   这样「手痒想摸它」和「我要看数据」两件事不会互相干扰。
 *
 * 抠图说明：素材是白底 PNG（角色本身还有白蕾丝头饰、白围裙、白丝袜）。
 * 所以不能简单「把白色变透明」，那样会把衣服一起抠掉。
 * 做法是从图片四条边向内做洪水填充，只去掉与边缘连通的白色，
 * 被身体包住的白色（头饰、围裙、袜子）会保留。
 * 抠完再按内容边界裁一刀，让角色在同样大小的窗口里显得更大更完整。
 *
 * 零消耗说明：本文件全部是本地渲染与本地文本，
 * 唯一的「外部动作」是主进程发的数据快照；不存在任何模型调用。
 */

const stage = document.getElementById('stage')
const bubble = document.getElementById('bubble')
const detail = document.getElementById('detail')
const whaleWrap = document.getElementById('whaleWrap')
const whalePose = document.getElementById('whalePose')
const whaleSlide = document.getElementById('whaleSlide')
const shadow = document.getElementById('shadow')
const canvas = document.getElementById('whale')
const ctx = canvas.getContext('2d')
const speech = document.getElementById('speech')
const hearts = document.getElementById('hearts')
const bubbles = document.getElementById('bubbles')

const elBalance = document.getElementById('balance')
const elToday = document.getElementById('today')
const elLastTurn = document.getElementById('lastTurn')
const elLastTurnTokens = document.getElementById('lastTurnTokens')
const elPeriod = document.getElementById('period')
const elCountdown = document.getElementById('countdown')
const elCountdownLabel = document.getElementById('countdownLabel')
const elTip = document.getElementById('tip')
const elFooter = document.getElementById('footer')
const elDetailFoot = document.getElementById('detailFoot')
const elDetailTurns = document.getElementById('detailTurns')
const elModelList = document.getElementById('modelList')
const elEventList = document.getElementById('eventList')
const elWeek = document.getElementById('weekChart')
const elBudgetWrap = document.getElementById('budgetWrap')
const elBudgetFill = document.getElementById('budgetFill')
const elBudgetText = document.getElementById('budgetText')

const chip = document.getElementById('chip')
const chipBalance = document.getElementById('chipBalance')

const segAgent = document.getElementById('segAgent')
const segEffort = document.getElementById('segEffort')
const selModel = document.getElementById('selModel')
const btnModelEdit = document.getElementById('btnModelEdit')
const btnOpen = document.getElementById('btnOpen')
const btnDetail = document.getElementById('btnDetail')
const btnDetailBack = document.getElementById('btnDetailBack')
const dshHint = document.getElementById('dshHint')
const modelEditor = document.getElementById('modelEditor')
const modelInput = document.getElementById('modelInput')

let bubbleOpen = false
let lastSnapshot = null
let cfg = {}
let dsh = { model: null, effort: null, ok: false }
let idleTimer = null
let hovering = false
const IDLE_MS = 15000          // 15 秒没操作就自动收起

// ── 音效（本地合成，不联网、不占素材）──────────────────
const sound = {
  ac: null,
  master: null,
  ensure() {
    if (!cfg.sound) return null
    try {
      if (!this.ac) {
        this.ac = new (window.AudioContext || window.webkitAudioContext)()
        this.master = this.ac.createGain()
        this.master.gain.value = 0.9
        this.master.connect(this.ac.destination)
      }
      if (this.ac.state === 'suspended') this.ac.resume()
      return this.ac
    } catch { return null }
  },
  /** 一个短音。delay 用来拼出音阶 */
  tone(freq, dur, type = 'sine', gain = 0.05, delay = 0) {
    const ac = this.ensure()
    if (!ac) return
    const t0 = ac.currentTime + delay
    const osc = ac.createOscillator()
    const g = ac.createGain()
    osc.type = type
    osc.frequency.setValueAtTime(freq, t0)
    // 起音很快、尾音指数衰减，听感更「软」，不刺耳
    g.gain.setValueAtTime(0.0001, t0)
    g.gain.linearRampToValueAtTime(gain, t0 + 0.014)
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur)
    osc.connect(g).connect(this.master || ac.destination)
    osc.start(t0)
    osc.stop(t0 + dur + 0.03)
  },
  /** 频率滑动，用来做「转圈」「打滚」这种连续动作 */
  sweep(f0, f1, dur, gain = 0.04, delay = 0, type = 'sine') {
    const ac = this.ensure()
    if (!ac) return
    const t0 = ac.currentTime + delay
    const osc = ac.createOscillator()
    const g = ac.createGain()
    osc.type = type
    osc.frequency.setValueAtTime(f0, t0)
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, f1), t0 + dur)
    g.gain.setValueAtTime(0.0001, t0)
    g.gain.linearRampToValueAtTime(gain, t0 + 0.03)
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur)
    osc.connect(g).connect(this.master || ac.destination)
    osc.start(t0)
    osc.stop(t0 + dur + 0.03)
  },
  click() { this.tone(680, 0.07, 'triangle', 0.045); this.tone(920, 0.06, 'triangle', 0.026, 0.05) },
  open() { this.tone(520, 0.1, 'sine', 0.04); this.tone(780, 0.13, 'sine', 0.032, 0.06) },
  close() { this.tone(560, 0.08, 'sine', 0.028); this.tone(380, 0.1, 'sine', 0.024, 0.06) },
  happy() { [660, 880, 1120].forEach((f, i) => this.tone(f, 0.1, 'sine', 0.038, i * 0.07)) },
  warn() { this.tone(340, 0.15, 'square', 0.022) },
  /** 趴下 / 躺下：低频闷响 + 一声轻的落地余韵 */
  plop() {
    this.sweep(210, 95, 0.18, 0.05, 0, 'sine')
    this.tone(82, 0.26, 'sine', 0.045, 0.02)
  },
  /** 爬起来：一声上扬 */
  wake() { this.sweep(300, 720, 0.22, 0.035) },
  /** 爬：三下细碎的脚步声 */
  crawl() {
    for (let i = 0; i < 3; i++) {
      this.tone(240 + i * 60, 0.045, 'square', 0.012, i * 0.16)
    }
  },
  /** 打滚：绕一圈的下沉音 */
  roll() { this.sweep(760, 240, 0.62, 0.032, 0, 'triangle') }
}

// ── 抠图 ────────────────────────────────────────────────
function cutoutWhiteBackground(img) {
  const w = img.naturalWidth
  const h = img.naturalHeight
  const work = document.createElement('canvas')
  work.width = w
  work.height = h
  const wctx = work.getContext('2d', { willReadFrequently: true })
  wctx.drawImage(img, 0, 0, w, h)

  const imageData = wctx.getImageData(0, 0, w, h)
  const d = imageData.data

  const isWhite = (i) => {
    const r = d[i], g = d[i + 1], b = d[i + 2]
    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    return max > 230 && (max - min) < 18
  }

  const visited = new Uint8Array(w * h)
  const stack = []
  for (let x = 0; x < w; x++) {
    stack.push(x)
    stack.push((h - 1) * w + x)
  }
  for (let y = 0; y < h; y++) {
    stack.push(y * w)
    stack.push(y * w + (w - 1))
  }

  while (stack.length) {
    const p = stack.pop()
    if (p < 0 || p >= w * h || visited[p]) continue
    const i = p * 4
    if (!isWhite(i)) continue
    visited[p] = 1
    d[i + 3] = 0
    const x = p % w
    const y = (p / w) | 0
    if (x > 0) stack.push(p - 1)
    if (x < w - 1) stack.push(p + 1)
    if (y > 0) stack.push(p - w)
    if (y < h - 1) stack.push(p + w)
  }

  // 边缘柔化，避免硬锯齿
  for (let p = 0; p < w * h; p++) {
    if (d[p * 4 + 3] !== 0) continue
    const x = p % w
    const y = (p / w) | 0
    let touchSolid = false
    for (let dy = -1; dy <= 1 && !touchSolid; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
        if (d[(ny * w + nx) * 4 + 3] > 200) { touchSolid = true; break }
      }
    }
    if (touchSolid) d[p * 4 + 3] = 110
  }

  wctx.putImageData(imageData, 0, 0)

  // 按不透明像素的边界裁掉多余留白
  let minX = w, minY = h, maxX = -1, maxY = -1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] > 12) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX < 0) return work

  const pad = 4
  minX = Math.max(0, minX - pad)
  minY = Math.max(0, minY - pad)
  maxX = Math.min(w - 1, maxX + pad)
  maxY = Math.min(h - 1, maxY + pad)

  const cropW = maxX - minX + 1
  const cropH = maxY - minY + 1
  const cropped = document.createElement('canvas')
  cropped.width = cropW
  cropped.height = cropH
  cropped.getContext('2d').drawImage(work, minX, minY, cropW, cropH, 0, 0, cropW, cropH)
  return cropped
}

let curScale = 1

/** 等比完整放进画布（contain），贴着底边站 */
function drawWhale(source) {
  // 角色整体被 scale 放大时，画布也要按同一比例提高分辨率，否则会被拉糊
  const dpr = (window.devicePixelRatio || 1) * curScale
  const cssW = canvas.clientWidth || 174
  const cssH = canvas.clientHeight || 240
  canvas.width = Math.round(cssW * dpr)
  canvas.height = Math.round(cssH * dpr)
  const W = canvas.width
  const H = canvas.height
  ctx.clearRect(0, 0, W, H)

  const sw = source.width
  const sh = source.height
  const scale = Math.min(W / sw, H / sh)
  const dw = sw * scale
  const dh = sh * scale
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, (W - dw) / 2, H - dh, dw, dh)
}

let cutSource = null        // 抠好的图，缩放变化时要按新分辨率重画

const img = new Image()
img.onload = () => {
  try {
    cutSource = cutoutWhiteBackground(img)
  } catch (err) {
    console.warn('抠图失败，改用原图：', err)
    cutSource = img
  }
  drawWhale(cutSource)
}
img.onerror = () => console.error('角色素材加载失败')
img.src = '../assets/whale-full.png'


// ── 缩放 / 窗口自适配 ───────────────────────────────────
const STAGE_BASE_W = 344      // 与主进程 PANEL_W 一致
const STAGE_BASE_H = 340      // 与主进程 PET_H 一致

/** 应用角色大小：整块舞台按比例缩放，锚点固定在右下角 */
function applyScale(k) {
  const next = (isFinite(k) && k >= 0.6 && k <= 1.8) ? k : 1
  const changed = Math.abs(next - curScale) > 0.001
  curScale = next
  stage.style.transform = next === 1 ? '' : 'scale(' + next + ')'
  if (changed && cutSource) drawWhale(cutSource)   // 按新分辨率重画，放大不糊
}

/** 舞台高度跟着气泡实际高度走：气泡永不被窗口裁掉一半 */
function updateStageHeight() {
  const content = Math.max(
    bubble.classList.contains('hidden') ? 0 : bubble.offsetHeight,
    detail.classList.contains('hidden') ? 0 : detail.offsetHeight
  )
  const h = Math.max(STAGE_BASE_H, 288 + content + 12)
  if (Math.abs(h - stage.clientHeight) > 2) {
    stage.style.height = h + 'px'
  }
  return h
}

/** 把面板实际高度报给主进程，让窗口长到刚好装下 */
function reportPanelHeight() {
  const visible = !detail.classList.contains('hidden') ? detail
    : !bubble.classList.contains('hidden') ? bubble
      : null
  if (!visible) { window.pet.setPanelHeight(0); return }
  window.pet.setPanelHeight(visible.offsetHeight + 12)
}

/** 布局稳定后统一做一次自适配（两次 RAF，等字体和换行都算完） */
function relayout() {
  requestAnimationFrame(() => {
    updateStageHeight()
    requestAnimationFrame(reportPanelHeight)
  })
}

// ── 数字格式化 ──────────────────────────────────────────
const money = (n) => (typeof n === 'number' && isFinite(n) ? '¥' + n.toFixed(2) : '—')
const money4 = (n) => (typeof n === 'number' && isFinite(n) ? '¥' + n.toFixed(4) : '—')

function formatCountdown(minutes) {
  if (!minutes || minutes <= 0) return '—'
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (h >= 24) {
    const d = Math.floor(h / 24)
    return d + ' 天 ' + (h % 24) + ' 小时'
  }
  if (h > 0) return h + ' 小时 ' + m + ' 分'
  return m + ' 分钟'
}

function humanTokens(n) {
  if (typeof n !== 'number' || !isFinite(n)) return '—'
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M'
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k'
  return String(n)
}

function hhmm(ts) {
  if (!ts) return '--:--'
  const d = new Date(ts)
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
}

// ── 台词（本地文本，不联网、不耗 token）────────────────
const LINES = {
  hello: [
    '我在呢，余额 {bal}',
    '今天花了 {today}',
    '谷价时段，跑重活正划算',
    '点左下角那个小胶囊看明细',
    '有事就喊我，我一直在'
  ],
  low: [
    '余额只剩 {bal} 了，跑重活前先充点',
    '唔…钱不多了，要不要充一点'
  ],
  happy: ['嘿嘿', '开心～', '再来一下', '好玩'],
  pat: ['唔…被摸头了', '谢谢，舒服', '好痒啦'],
  lazy: ['有点困…', '发会儿呆', '嗯…'],
  peak: ['现在高峰价，不急就等会儿'],
  roll: ['滚一圈！', '转晕了…', '看我打滚']
}

let lastSayAt = 0
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)] }
function fill(line) {
  return line
    .replace('{bal}', money(lastSnapshot && lastSnapshot.balance))
    .replace('{today}', money(lastSnapshot && lastSnapshot.todayUsage))
}

let speechTimer = null
function showSpeech(text, kind) {
  if (!text) return
  if (bubbleOpen) return                 // 气泡开着时别再叠一层，太乱
  speech.textContent = text
  speech.className = kind === 'warn' ? 'warn' : kind === 'love' ? 'love' : ''
  clearTimeout(speechTimer)
  speechTimer = setTimeout(() => speech.classList.add('hidden'), 4200)
  lastSayAt = Date.now()
}

function say(kind) {
  if (!cfg.say) return
  if (Date.now() - lastSayAt < 8000) return
  const pool = LINES[kind]
  if (!pool) return
  showSpeech(fill(pick(pool)), kind === 'low' || kind === 'peak' ? 'warn' : kind === 'pat' || kind === 'happy' ? 'love' : '')
}

// ── 姿势与行为状态机 ────────────────────────────────────
// 角色只有一张图，所以姿势全部靠 transform 摆出来，再交给 transition 平滑过渡；
// 「爬」另外用位移层做动画，让它真的在地面挪动，而不是原地摆个姿势。
// 状态之间带停留时长和转移倾向，看起来才像有脾气，而不是随机贴一张图。
const POSES = {
  stand:  'translate(0, 0) rotate(0deg) scale(1)',
  prone:  'translate(-56px, -30px) rotate(78deg) scale(0.60)',
  supine: 'translate(58px, -30px) rotate(-82deg) scale(0.59)',
  crawl:  'translate(0, 4px) rotate(-20deg) scale(0.95)'
}

// 每个状态：停留多久（秒区间）、下一步可能去哪（带权重）
const BEHAVIOR = {
  stand:  { dwell: [9, 20],  next: [['prone', 3], ['crawl', 3], ['supine', 1], ['stand', 2]] },
  prone:  { dwell: [10, 22], next: [['supine', 3], ['stand', 3], ['crawl', 2]] },
  supine: { dwell: [8, 18],  next: [['stand', 4], ['prone', 2]] },
  crawl:  { dwell: [7, 14],  next: [['stand', 3], ['prone', 3], ['crawl', 1]] }
}

// 换姿势时说的话：把「为什么换」讲出来，人才觉得它是活的
const STATE_LINES = {
  stand:  ['站会儿', '起来活动一下', '嗯…还是站着吧', '站在这儿看你'],
  prone:  ['累了，趴一下', '地面凉凉的，趴会儿', '不想站了', '趴一下就好'],
  supine: ['翻个身躺平', '躺一下，就一下', '仰着比较舒服', '躺够了再起来'],
  crawl:  ['无聊，爬两圈', '挪个位置', '到处看看', '活动活动手脚']
}

let curState = null
let stateTimer = null

function setPose(name) {
  whalePose.style.transform = POSES[name] || POSES.stand
  whaleSlide.classList.toggle('crawl', name === 'crawl')
  shadow.className = name === 'stand' ? '' : name
}

function weightedNext(pairs) {
  const total = pairs.reduce((sum, p) => sum + p[1], 0)
  let r = Math.random() * total
  for (const [name, w] of pairs) {
    r -= w
    if (r <= 0) return name
  }
  return pairs[0][0]
}

function scheduleNext() {
  clearTimeout(stateTimer)
  const b = BEHAVIOR[curState] || BEHAVIOR.stand
  const [lo, hi] = b.dwell
  stateTimer = setTimeout(() => {
    // 面板开着、或者刚被摸过，就先安分待着，别在你看数据的时候满地爬
    if (bubbleOpen || Date.now() - lastInteractAt < 6000) { scheduleNext(); return }
    enterState(weightedNext(b.next), true)
  }, (lo + Math.random() * (hi - lo)) * 1000)
}

/** 切换姿势。带过渡、带音效、带一句理由 */
function enterState(name, withLine) {
  if (!POSES[name]) return
  const from = curState
  curState = name
  setPose(name)

  if (name === 'prone' || name === 'supine') sound.plop()
  else if (name === 'crawl') sound.crawl()
  else if (name === 'stand' && from && from !== 'stand') { sound.wake(); playAccent('wake') }

  if (withLine && from !== name && cfg.say) {
    lastSayAt = 0                     // 换姿势的理由不该被 8 秒节流吞掉
    showSpeech(pick(STATE_LINES[name] || STATE_LINES.stand))
  }
  scheduleNext()
}

// ── 小动作（不改姿势，只在原地抖一下）─────────────────
const ACCENTS = ['squish', 'hop', 'spin', 'sway', 'roll', 'wake']
const ACCENT_MS = { squish: 320, hop: 560, spin: 800, sway: 1160, roll: 1280, wake: 520 }

function playAccent(name, ms) {
  canvas.classList.remove(...ACCENTS)
  void canvas.offsetWidth          // 强制重排，让同一个动画能连续触发
  canvas.classList.add(name)
  setTimeout(() => canvas.classList.remove(name), ms || ACCENT_MS[name] || 420)

  if (name === 'squish') sound.click()
  else if (name === 'hop') { sound.tone(520, 0.09, 'sine', 0.035); sound.tone(760, 0.1, 'sine', 0.028, 0.07) }
  else if (name === 'spin') sound.sweep(420, 980, 0.42, 0.032)
  else if (name === 'sway') sound.tone(620, 0.12, 'sine', 0.026)
  else if (name === 'roll') sound.roll()
}

/** 气泡雨：一串小气泡从脚下往上飘，互动时冒出来 */
function spawnBubbles(n = 7) {
  if (!bubbles) return
  for (let i = 0; i < n; i++) {
    const b = document.createElement('span')
    b.className = 'bubble'
    const size = 5 + Math.random() * 9
    b.style.width = size + 'px'
    b.style.height = size + 'px'
    b.style.left = 24 + Math.random() * 110 + 'px'
    b.style.setProperty('--bx', (Math.random() * 46 - 23).toFixed(0) + 'px')
    b.style.animationDelay = i * 70 + 'ms'
    b.style.animationDuration = 1.5 + Math.random() * 0.9 + 's'
    bubbles.appendChild(b)
    setTimeout(() => b.remove(), 2800 + i * 70)
  }
}

function spawnHearts(n = 4) {
  for (let i = 0; i < n; i++) {
    const h = document.createElement('span')
    h.className = 'heart'
    h.textContent = '♥'
    h.style.left = 26 + Math.random() * 96 + 'px'
    h.style.setProperty('--dx', (Math.random() * 70 - 35).toFixed(0) + 'px')
    h.style.setProperty('--rot', (Math.random() * 40 - 20).toFixed(0) + 'deg')
    h.style.fontSize = 12 + Math.random() * 8 + 'px'
    h.style.animationDelay = i * 90 + 'ms'
    hearts.appendChild(h)
    setTimeout(() => h.remove(), 1500 + i * 90)
  }
}

// ── 数据渲染 ────────────────────────────────────────────
function render(data) {
  lastSnapshot = data

  const lowBalance = typeof data.balance === 'number' &&
    typeof data.lowBalanceWarn === 'number' &&
    data.balance <= data.lowBalanceWarn

  // 气泡里的大数字
  elBalance.textContent = money(data.balance)
  elBalance.classList.toggle('danger', lowBalance)
  canvas.classList.toggle('sad', lowBalance)

  // 胶囊上那个小数字：不点开也能瞄一眼
  chipBalance.textContent = money(data.balance)
  chipBalance.classList.toggle('danger', lowBalance)
  chip.classList.toggle('low', lowBalance)

  elToday.textContent = money(data.todayUsage)
  const overBudget = typeof data.todayUsage === 'number' &&
    typeof data.dailyBudget === 'number' &&
    data.dailyBudget > 0 &&
    data.todayUsage >= data.dailyBudget
  elToday.classList.toggle('danger', overBudget)

  // 预算进度
  if (typeof data.dailyBudget === 'number' && data.dailyBudget > 0 &&
      typeof data.todayUsage === 'number') {
    const ratio = data.todayUsage / data.dailyBudget
    const pct = Math.min(100, Math.round(ratio * 100))
    elBudgetWrap.classList.remove('hidden')
    elBudgetFill.style.width = Math.max(2, pct) + '%'
    elBudgetFill.className = ratio >= 1 ? 'over' : ratio >= 0.7 ? 'mid' : ''
    elBudgetText.textContent = '预算 ' + money(data.dailyBudget) + ' · ' + pct + '%'
  } else {
    elBudgetWrap.classList.add('hidden')
  }

  // 上一轮消耗：金额 + token 量，这是建立成本直觉最有用的一条
  if (data.lastTurn) {
    elLastTurn.textContent = money4(data.lastTurn.cost)
    elLastTurnTokens.textContent = humanTokens(data.lastTurn.tokens) + ' tok · ' + data.lastTurn.model
  } else {
    elLastTurn.textContent = '—'
    elLastTurnTokens.textContent = ''
  }

  if (data.peak) {
    elPeriod.textContent = '峰'
    elPeriod.className = 'tag peak'
    elCountdownLabel.textContent = '距转谷价'
  } else {
    elPeriod.textContent = '谷'
    elPeriod.className = 'tag valley'
    elCountdownLabel.textContent = '距转峰价'
  }
  elCountdown.textContent = formatCountdown(data.minutesToSwitch)

  let tip = ''
  let tipWarn = false
  if (data.error) {
    tip = data.error
  } else if (data.directError && data.source !== 'account' && data.source !== 'api') {
    tip = data.directError + '，显示的是本地账本旧数'
    tipWarn = true
  } else if (data.apiError) {
    tip = data.apiError + '（已退回读本地账本）'
    tipWarn = true
  } else if (lowBalance) {
    tip = '余额只剩 ' + money(data.balance) + '，跑重活前先充点'
    tipWarn = true
  } else if (overBudget) {
    tip = '今日已花 ' + money(data.todayUsage) + '，超过预算 ' + money(data.dailyBudget)
    tipWarn = true
  } else if (data.peak) {
    tip = '现在是高峰价（贵一倍），不着急的话可以等等'
  }

  if (tip) {
    elTip.textContent = tip
    elTip.className = 'tip show' + (tipWarn ? ' warn' : '')
  } else {
    elTip.className = 'tip'
  }

  elFooter.textContent = footerText(data)
  if (!detail.classList.contains('hidden')) renderDetail(data)
  if (bubbleOpen) relayout()
}

function footerText(data) {
  const parts = []
  parts.push(
    data.source === 'account' ? '平台直连'
      : data.source === 'api' ? 'API key'
        : data.source === 'ledger' ? '本地账本'
          : '无数据'
  )
  if (data.source === 'account' && typeof data.toppedUp === 'number' && typeof data.granted === 'number') {
    parts.push('充值 ' + data.toppedUp.toFixed(2) + ' + 赠送 ' + data.granted.toFixed(2))
  }
  if (typeof data.ageSec === 'number') {
    if (data.ageSec < 60) parts.push('刚刚更新')
    else if (data.ageSec < 3600) parts.push(Math.floor(data.ageSec / 60) + ' 分钟前')
    else parts.push(Math.floor(data.ageSec / 3600) + ' 小时前')
  }
  if (data.stale) parts.push('DSH 可能没在跑')
  return parts.join(' · ')
}

// ── 明细面板 ────────────────────────────────────────────
function renderDetail(data) {
  elDetailTurns.textContent = data.turnCount ? data.turnCount + ' 轮' : ''

  // 今日按模型
  elModelList.innerHTML = ''
  const models = Array.isArray(data.todayByModel) ? data.todayByModel : []
  if (!models.length) {
    const p = document.createElement('div')
    p.className = 'empty-note'
    p.textContent = '今天还没有花钱的记录'
    elModelList.appendChild(p)
  } else {
    const max = Math.max(...models.map((m) => m.cost), 0.000001)
    for (const m of models) {
      const row = document.createElement('div')
      row.className = 'model-row'

      const name = document.createElement('span')
      name.className = 'model-name'
      name.textContent = m.model
      name.title = m.model + ' · ' + m.count + ' 轮 · ' + humanTokens(m.tokens) + ' tok'

      const bar = document.createElement('span')
      bar.className = 'bar'
      const fillEl = document.createElement('i')
      fillEl.style.width = Math.max(3, Math.round((m.cost / max) * 100)) + '%'
      bar.appendChild(fillEl)

      const cost = document.createElement('span')
      cost.className = 'model-cost'
      cost.textContent = money4(m.cost)

      row.append(name, bar, cost)
      elModelList.appendChild(row)
    }
  }

  // 最近几轮流水
  elEventList.innerHTML = ''
  const events = Array.isArray(data.recentEvents) ? data.recentEvents : []
  if (!events.length) {
    const p = document.createElement('div')
    p.className = 'empty-note'
    p.textContent = '还没有记录到单轮消耗'
    elEventList.appendChild(p)
  } else {
    for (const e of events) {
      const row = document.createElement('div')
      row.className = 'event-row'
      const t = document.createElement('span'); t.className = 't'; t.textContent = hhmm(e.ts)
      const m = document.createElement('span'); m.className = 'm'; m.textContent = e.model || '未知'
      const k = document.createElement('span'); k.className = 'k'; k.textContent = humanTokens(e.tokens)
      const c = document.createElement('span'); c.className = 'c'; c.textContent = money4(e.cost)
      row.append(t, m, k, c)
      elEventList.appendChild(row)
    }
  }

  // 近 7 天
  elWeek.innerHTML = ''
  const week = Array.isArray(data.week) ? data.week : []
  const maxDay = Math.max(...week.map((d) => d.cost), 0.000001)
  const todayKey = data.day
  for (const d of week) {
    const col = document.createElement('div')
    col.className = 'week-col' + (d.day === todayKey ? ' today' : '')
    const bar = document.createElement('i')
    bar.style.height = Math.max(2, Math.round((d.cost / maxDay) * 100)) + '%'
    bar.title = d.day + ' · ' + money4(d.cost)
    const label = document.createElement('b')
    label.textContent = d.label
    col.append(bar, label)
    elWeek.appendChild(col)
  }

  const total = week.reduce((s, d) => s + d.cost, 0)
  elDetailFoot.textContent = '近 7 天合计 ' + money4(total) + ' · ' + footerText(data)
}

function openDetail() {
  bubble.classList.add('hidden')
  detail.classList.remove('hidden')
  if (lastSnapshot) renderDetail(lastSnapshot)
  sound.click()
  relayout()
  resumeIdle()
}

function closeDetail() {
  detail.classList.add('hidden')
  bubble.classList.remove('hidden')
  if (lastSnapshot) render(lastSnapshot)
  sound.click()
  relayout()
  resumeIdle()
}

// ── 连接目标 / 模型 / 推理 ──────────────────────────────
function syncAgentUI() {
  const target = cfg.target === 'wb' ? 'wb' : 'dsh'
  ;[...segAgent.children].forEach((b) => b.classList.toggle('on', b.dataset.agent === target))
  btnOpen.textContent = target === 'wb' ? '打开 WorkBuddy' : '打开 DSH'

  // 模型和推理只对 DSH 有效，选 WorkBuddy 时灰掉，别让人误以为能改
  const dshOnly = target === 'dsh'
  selModel.disabled = !dshOnly
  btnModelEdit.disabled = !dshOnly
  ;[...segEffort.children].forEach((b) => { b.disabled = !dshOnly })
  dshHint.className = 'hint'
  dshHint.style.color = ''
  if (!dshOnly) dshHint.textContent = 'WorkBuddy 的模型在它自己的界面里选'
  else dshHint.textContent = ''
  bindHoverResume()
}

function syncDshUI() {
  // 模型下拉：确认可用的当前值 + 已改过的历史值 + 自定义
  const known = []
  if (dsh.model) known.push(dsh.model)
  if (Array.isArray(cfg.knownModels)) {
    for (const m of cfg.knownModels) if (m && !known.includes(m)) known.push(m)
  }
  if (!known.length) known.push('deepseek-flash')

  selModel.innerHTML = ''
  for (const m of known) {
    const o = document.createElement('option')
    o.value = m
    o.textContent = m + (m === dsh.model ? '（当前）' : '')
    selModel.appendChild(o)
  }
  const custom = document.createElement('option')
  custom.value = '__custom'
  custom.textContent = '自定义…'
  selModel.appendChild(custom)
  selModel.value = dsh.model || known[0]

  ;[...segEffort.children].forEach((b) => b.classList.toggle('on', b.dataset.effort === dsh.effort))
}

function flashHint(text, bad) {
  dshHint.textContent = text
  dshHint.className = 'hint show'
  dshHint.style.color = bad ? 'var(--warn)' : ''
  clearTimeout(flashHint._t)
  flashHint._t = setTimeout(() => {
    dshHint.className = 'hint'
    dshHint.style.color = ''
    dshHint.textContent = ''
  }, 6000)
}

async function applyDsh(patch) {
  const r = await window.pet.setDshSettings(patch)
  if (!r.ok) { flashHint('没改成：' + (r.error || '未知原因'), true); return }
  if (r.unchanged) { flashHint('已经是这个值了'); return }
  dsh = await window.pet.getDshSettings()
  syncDshUI()
  flashHint('已写入 DSH 配置，重启 DSH 才生效')
}

segAgent.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-agent]')
  if (!btn) return
  cfg = await window.pet.setConfig({ target: btn.dataset.agent })
  syncAgentUI()
  sound.click()
  resumeIdle()
})

segEffort.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-effort]')
  if (!btn || btn.disabled) return
  ;[...segEffort.children].forEach((b) => b.classList.toggle('on', b === btn))
  await applyDsh({ effort: btn.dataset.effort })
  resumeIdle()
})

selModel.addEventListener('change', async () => {
  if (selModel.value === '__custom') { openModelEditor(); return }
  await applyDsh({ model: selModel.value })
  resumeIdle()
})

btnModelEdit.addEventListener('click', openModelEditor)

function openModelEditor() {
  pauseIdle()
  modelEditor.classList.remove('hidden')
  modelInput.value = dsh.model || ''
  modelInput.focus()
  modelInput.select()
  // 放在气泡上方，别盖住数据
  const bubbleH = bubble.classList.contains('hidden') ? 0 : bubble.offsetHeight
  const stageH = stage.clientHeight || STAGE_BASE_H
  const bottom = Math.min(272 + bubbleH + 6, stageH - 62)
  modelEditor.style.bottom = Math.max(272, bottom) + 'px'
}

function closeModelEditor() {
  modelEditor.classList.add('hidden')
  if (selModel.value === '__custom') selModel.value = dsh.model || selModel.options[0].value
  resumeIdle()
}

document.getElementById('modelOk').addEventListener('click', async () => {
  const v = modelInput.value.trim()
  if (!v) { closeModelEditor(); return }
  const known = new Set(Array.isArray(cfg.knownModels) ? cfg.knownModels : [])
  known.add(v)
  cfg = await window.pet.setConfig({ knownModels: [...known] })
  closeModelEditor()
  await applyDsh({ model: v })
})

document.getElementById('modelCancel').addEventListener('click', closeModelEditor)

modelInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('modelOk').click()
  if (e.key === 'Escape') closeModelEditor()
})

btnOpen.addEventListener('click', () => {
  window.pet.openAgent(cfg.target === 'wb' ? 'wb' : 'dsh')
})

btnDetail.addEventListener('click', openDetail)
btnDetailBack.addEventListener('click', closeDetail)

// ── 鼠标穿透：只有角色、胶囊、面板区域接收点击 ──────────
let lastIgnore = null
function syncHitTest(e) {
  const el = document.elementFromPoint(e.clientX, e.clientY)
  const onWhale = !!(el && el.closest('#whaleWrap'))
  const onBubble = !!(el && el.closest('#bubble'))
  const onEditor = !!(el && el.closest('#modelEditor'))
  const onDetail = !!(el && el.closest('#detail'))
  const onChip = !!(el && el.closest('#chip'))
  const interactive = onWhale || onBubble || onEditor || onDetail || onChip
  const ignore = !interactive
  if (ignore !== lastIgnore) {
    lastIgnore = ignore
    window.pet.setIgnoreMouse(ignore)
  }
}
document.addEventListener('mousemove', syncHitTest)

window.addEventListener('mouseleave', () => {
  if (lastIgnore !== true) {
    lastIgnore = true
    window.pet.setIgnoreMouse(true)
  }
})

// ── 视差：鼠标靠近时身体轻微朝光标倾，像在看你 ──────────
let tiltRAF = 0
function updateTilt(cx, cy) {
  if (tiltRAF) return
  tiltRAF = requestAnimationFrame(() => {
    tiltRAF = 0
    if (dragging || pressing) return
    const r = whaleWrap.getBoundingClientRect()
    const dx = cx - (r.left + r.width / 2)
    const dy = cy - (r.top + r.height * 0.62)
    const dist = Math.hypot(dx, dy)
    if (dist > 320) { canvas.style.transform = ''; return }
    const rot = Math.max(-3.4, Math.min(3.4, dx * 0.012))
    const shift = Math.max(-3, Math.min(3, dx * 0.01))
    canvas.style.transform = 'rotate(' + rot.toFixed(2) + 'deg) translateX(' + shift.toFixed(1) + 'px)'
  })
}

// ── 展开 / 收起 ─────────────────────────────────────────
function setBubble(open) {
  if (open === bubbleOpen) return
  bubbleOpen = open
  chip.classList.toggle('open', open)
  if (open) {
    window.pet.setExpanded(true)
    // 等窗口先长出来，再显示气泡，避免被小窗口裁一刀
    setTimeout(() => {
      speech.classList.add('hidden')
      bubble.classList.remove('hidden')
      detail.classList.add('hidden')
      if (lastSnapshot) render(lastSnapshot)
      sound.open()
      relayout()
      resumeIdle()
    }, 60)
  } else {
    bubble.classList.add('hidden')
    detail.classList.add('hidden')
    modelEditor.classList.add('hidden')
    pauseIdle()
    window.pet.setExpanded(false)
    updateStageHeight()
    sound.close()
  }
}

function pauseIdle() {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null }
}

function resumeIdle() {
  pauseIdle()
  idleTimer = setTimeout(() => {
    // 鼠标还停在气泡上就别关，人可能正在看
    if (hovering || !modelEditor.classList.contains('hidden')) { resumeIdle(); return }
    setBubble(false)
  }, IDLE_MS)
}

// 气泡里的一切操作都算「还在看」，把自动收起往后推
function bindHoverResume() {
  bubble.onmouseenter = () => { hovering = true; resumeIdle() }
  bubble.onmouseleave = () => { hovering = false; resumeIdle() }
  bubble.onmousemove = () => { if (idleTimer) resumeIdle() }
  bubble.onmousedown = resumeIdle
}

// 主进程在窗口失焦（点了桌面别处）时通知收起
window.pet.onCollapse(() => setBubble(false))

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!modelEditor.classList.contains('hidden')) closeModelEditor()
    else setBubble(false)
  }
})

// ── 余额胶囊：唯一的面板开关 ────────────────────────────
chip.addEventListener('mousedown', (e) => e.stopPropagation())
chip.addEventListener('click', (e) => {
  e.stopPropagation()
  playAccent('wake')          // 被叫到，先「醒一下」
  setBubble(!bubbleOpen)
})

// ── 拖拽 / 点击 / 双击 / 摸头 / 趴下 ────────────────────
let pressing = false
let dragging = false
let startX = 0
let startY = 0
let lastX = 0
let lastClickAt = 0
let holdTimer = null
let holdFired = false

whaleWrap.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return
  pressing = true
  dragging = false
  holdFired = false
  startX = e.screenX
  startY = e.screenY
  lastX = e.screenX

  const r = whaleWrap.getBoundingClientRect()
  const onHead = (e.clientY - r.top) / r.height < 0.34

  clearTimeout(holdTimer)
  if (onHead) {
    // 按住头顶 0.65 秒 → 摸头
    holdTimer = setTimeout(() => {
      if (!pressing || dragging) return
      holdFired = true
      playAccent('sway')
      spawnHearts(5)
      spawnBubbles(6)
      sound.happy()
      showSpeech(fill(pick(LINES.pat)), 'love')
    }, 650)
  } else {
    // 按住身体 0.9 秒 → 让它趴下；再按一次它会自己站起来
    holdTimer = setTimeout(() => {
      if (!pressing || dragging) return
      holdFired = true
      if (curState === 'stand') enterState('prone', true)
      else enterState('stand', true)
    }, 900)
  }
})

window.addEventListener('mousemove', (e) => {
  updateTilt(e.clientX, e.clientY)
  if (!pressing || dragging) return
  const dist = Math.abs(e.screenX - startX) + Math.abs(e.screenY - startY)
  if (dist > 4) {
    dragging = true
    clearTimeout(holdTimer)
    window.pet.dragStart()
  }
})

// 拖动时身体朝移动方向倾斜，像被拎着走
window.addEventListener('mousemove', (e) => {
  if (!dragging) return
  const dx = e.screenX - lastX
  lastX = e.screenX
  const rot = Math.max(-9, Math.min(9, dx * 1.4))
  canvas.style.transform = 'rotate(' + rot.toFixed(1) + 'deg)'
})

window.addEventListener('mouseup', (e) => {
  if (e.button !== 0) return
  if (!pressing) return
  pressing = false
  clearTimeout(holdTimer)

  if (dragging) {
    dragging = false
    canvas.style.transform = ''
    window.pet.dragEnd()
    return
  }
  if (holdFired) { holdFired = false; return }      // 摸头 / 趴下那次不算点击

  const now = Date.now()
  if (now - lastClickAt < 320) {
    // 双击：转一圈 + 冒爱心（纯互动，不开面板）
    lastClickAt = 0
    playAccent('spin')
    spawnHearts(6)
    spawnBubbles(9)
    showSpeech(fill(pick(LINES.happy)), 'love')
    return
  }
  lastClickAt = now

  // 单击：只逗它，一次随机一个动作。**不打开面板。**
  spawnBubbles(5 + Math.floor(Math.random() * 3))
  const roll = Math.random()
  if (roll < 0.42) playAccent('squish')
  else if (roll < 0.66) playAccent('hop')
  else if (roll < 0.78) playAccent('sway')
  else if (roll < 0.90) playAccent('roll')
  else {
    // 逗它有时候会真的换个姿势，而不是只抖一下
    enterState(weightedNext([['prone', 1], ['supine', 1], ['stand', 1], ['crawl', 1]]), true)
  }

  if (Math.random() < 0.3) say('hello')
})

// 右键角色 → 快捷菜单
whaleWrap.addEventListener('contextmenu', (e) => {
  e.preventDefault()
  window.pet.showMenu()
})

// 气泡上点空白不误触
bubble.addEventListener('mousedown', (e) => e.stopPropagation())
detail.addEventListener('mousedown', (e) => e.stopPropagation())

// ── 待机小动作：隔一会儿自己动一下 ──────────────────────
let lastInteractAt = Date.now()
;['mousedown', 'mousemove', 'wheel'].forEach((ev) => {
  window.addEventListener(ev, () => { lastInteractAt = Date.now() }, { passive: true })
})

function scheduleIdleAction() {
  const wait = 18000 + Math.random() * 26000
  setTimeout(() => {
    if (!bubbleOpen && Date.now() - lastInteractAt > 12000) {
      // 站着才抖一下；趴着/躺着就安安稳稳待着，别一直抽
      if (curState === 'stand') {
        if (Math.random() < 0.45) playAccent('sway')
        else if (Math.random() < 0.3) playAccent('hop')
        else say('lazy')
      } else if (curState === 'supine' && Math.random() < 0.3) {
        playAccent('roll')            // 躺着翻个身，但姿势不变
      }
    }
    scheduleIdleAction()
  }, wait)
}

// ── 启动 ────────────────────────────────────────────────
async function boot() {
  cfg = await window.pet.getConfig()
  applyScale(cfg.scale)
  dsh = await window.pet.getDshSettings()
  syncAgentUI()
  syncDshUI()

  const data = await window.pet.getData()
  render(data)

  // 默认收起：桌面上只有一只角色 + 一个余额胶囊
  bubble.classList.add('hidden')
  bubbleOpen = false
  chip.classList.remove('open')
  window.pet.setExpanded(false)

  // 开机第一句问候（隔一会儿，别一开就跳出来）
  setTimeout(() => {
    if (typeof data.balance === 'number' && data.balance <= data.lowBalanceWarn) say('low')
    else say('hello')
  }, 2500)

  enterState('stand', false)      // 起始姿势
  scheduleIdleAction()
}

// 调试用：外部可调它展开（截图/自检用）
window.__petOpen = () => setBubble(true)
window.__petOpenDetail = () => { setBubble(true); setTimeout(openDetail, 260) }
window.__petState = () => ({
  state: curState,
  pose: whalePose.style.transform,
  crawling: whaleSlide.classList.contains('crawl'),
  open: bubbleOpen,
  detail: !detail.classList.contains('hidden'),
  hovering,
  idle: !!idleTimer,
  chipOpen: chip.classList.contains('open'),
  speech: !speech.classList.contains('hidden') ? speech.textContent : null
})

// 调试用：自检脚本要单独触发动作/台词/爱心/音效，验证它们真的能跑
window.__petAction = (name) => {
  // 传姿势名（stand/prone/supine/crawl）就切姿势，传小动作名就抖一下
  if (POSES[name]) { enterState(name, false); return curState }
  playAccent(name || 'hop')
  return canvas.className
}
window.__petSetState = (name) => { enterState(name, false); return curState }
window.__petHearts = (n) => { spawnHearts(n || 3); return hearts.children.length }
window.__petSay = (kind) => { showSpeech(fill(pick(LINES[kind] || LINES.hello))); return true }
window.__petSound = () => {
  try { sound.tone(440, 0.05, 'sine', 0.02); return true } catch { return false }
}
window.__petBubbles = (n) => { spawnBubbles(n || 5); return bubbles.children.length }
window.__petSoundAll = () => {
  try {
    ;['click', 'open', 'close', 'happy', 'plop', 'wake', 'crawl', 'roll'].forEach((k) => sound[k]())
    return true
  } catch { return false }
}

window.pet.onConfig((next) => {
  cfg = next
  applyScale(next.scale)
  relayout()
})

// 右键菜单里点「看余额明细」
window.pet.onOpenPanel(() => setBubble(true))

window.pet.onData((data) => {
  lastSnapshot = data
  if (bubbleOpen) render(data)
  else if (typeof data.balance === 'number' && data.balance <= data.lowBalanceWarn && Math.random() < 0.25) {
    say('low')      // 余额低的时候偶尔提醒一句，不打扰
  }
})

boot()
