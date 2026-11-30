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
const chipCoin = document.querySelector('.chip-coin')

const sizeRange = document.getElementById('sizeRange')
const sizeVal = document.getElementById('sizeVal')
const zzz = document.getElementById('zzz')
// 头顶状态胶囊：上班写着「上班中 + 本班进度」，不上班写「午休 / 下班了 / 周末休息」
const workBar = document.getElementById('workBar')
const workLabel = workBar.querySelector('.wb-l')
const workFill = document.getElementById('workFill')
const workPct = document.getElementById('workPct')
const wbRow = document.getElementById('wbRow')
const wbCredits = document.getElementById('wbCredits')
const manualLabel = document.getElementById('manualLabel')
const keyRow = document.getElementById('keyRow')
const apiKeyInput = document.getElementById('apiKeyInput')
const aiBox = document.getElementById('aiBox')
const aiBadge = document.getElementById('aiBadge')
const aiHint = document.getElementById('aiHint')
const btnAi = document.getElementById('btnAi')
const aiModelRow = document.getElementById('aiModelRow')
const aiModelInput = document.getElementById('aiModelInput')
const aiBaseRow = document.getElementById('aiBaseRow')
const aiBaseInput = document.getElementById('aiBaseInput')
const aiTestRow = document.getElementById('aiTestRow')
const aiTestOut = document.getElementById('aiTestOut')
const btnChat = document.getElementById('btnChat')
const chatRow = document.getElementById('chatRow')
const chatInput = document.getElementById('chatInput')
const chatSend = document.getElementById('chatSend')
const chatOut = document.getElementById('chatOut')
const dayTag = document.getElementById('dayTag')
const lvTag = document.getElementById('lvTag')
const peakNote = document.getElementById('peakNote')
const lblBalance = document.getElementById('lblBalance')

const agentList = document.getElementById('agentList')
const btnAddAgent = document.getElementById('btnAddAgent')
const agentEditor = document.getElementById('agentEditor')
const agentName = document.getElementById('agentName')
const agentExe = document.getElementById('agentExe')
const segKind = document.getElementById('segKind')
const agentDelete = document.getElementById('agentDelete')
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
// 「安静模式」：自检专用。开着的时候它不自己换姿势、不待机搞小动作。
// 只停 idleTimer 是不够的 —— 换姿势那个 stateTimer 还在跑，到点照样把姿势换掉，
// 断言就会读到别的动作（实测：这条路上「打哈欠」被换成了「摇晃」）。
let quietMode = false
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
/** 抠白底。opts.crop=false 时保留原图尺寸与坐标（多帧皮套必须这样，否则切帧会跳） */
function cutoutWhiteBackground(img, opts) {
  const doCrop = !opts || opts.crop !== false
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
  if (!doCrop || maxX < 0) return work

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

// ── 精灵与逐帧形变 ──────────────────────────────────────
/**
 * 为什么不用 CSS transform 整张图转：
 *   整张图旋转 = 一张纸在桌上转圈，谁看都是「贴图」。
 *   真实生物动起来是「分段形变」：脚底钉住、腰先弯、胸口先起、头慢半拍跟上。
 * 所以这里把角色贴图切成 24 条横带，按「弯曲曲线 + 呼吸波 + 滞后」逐条错位再画。
 * 好处：同样一张素材，能做出弯、压、颤、呼吸，而不只是刚性旋转。
 * 成本：一帧 24 次 drawImage，30fps 下约 720 次/秒，CPU 占用很低。
 */
const STRIPS = 24
let sprite = null          // 已按目标分辨率缩放好的贴图，逐帧只做切片拷贝
let spriteW = 0
let spriteH = 0
let spriteOX = 0           // 贴图在画布里的左上角（设备像素）
let spriteOY = 0
let slackX = 0             // 左右各留多少空可以弯，弯过头会撞到画布边缘

// ── 皮套：帧图 / 缩放 / 播放 ────────────────────────────────
/**
 * 皮套（skin）是一组「姿势名 → 帧图」的集合，来自 skins/<id>/skin.json。
 *
 * 两种皮套都支持，同一套渲染路径：
 *   单帧皮套：每个姿势只有一张图 → 动作全靠下面 24 条横带的变形做（旧素材的活法）
 *   多帧皮套：每个姿势多张图 → 按 fps 循环切帧，切帧时仍在做变形叠加
 * 也就是说「真姿势」和「物理感」不互斥：帧负责形状，弹簧负责惯性。
 *
 * 所有帧共用同一个缩放比（按全皮套最大尺寸算），
 * 否则每帧抠图边界不一样，切帧时角色会突然变大变小、上下跳。
 */
let skinMeta = null
let skinClips = {}          // clip -> [已抠好未缩放的 canvas]
let skinMax = { w: 0, h: 0 }
let tintFilter = ''         // 配色变体：'hue-rotate(32deg) saturate(1.18)…'
let curClipName = 'stand'
let lastSquashAt = 0        // 上一次「落位压缩」的时间，防止切帧风暴把纵向压到 0
let clipFrame = 0
let clipT = 0
const spriteCache = new Map()   // 'clip#idx' -> { canvas, w, h, ox, oy, slack }
// 姿势过渡不用交叉淡入：两套姿势同时半透明叠着画出来就是「重影 / 四条腿」。
// 现在改成硬切 + 落位压缩（见 setClip）。

function buildTintFilter(tint) {
  if (!tint || typeof tint !== 'object') return ''
  const parts = []
  if (isFinite(tint.hue) && tint.hue) parts.push('hue-rotate(' + tint.hue + 'deg)')
  if (isFinite(tint.sat) && tint.sat !== 1) parts.push('saturate(' + tint.sat + ')')
  if (isFinite(tint.bright) && tint.bright !== 1) parts.push('brightness(' + tint.bright + ')')
  if (isFinite(tint.contrast) && tint.contrast !== 1) parts.push('contrast(' + tint.contrast + ')')
  return parts.join(' ')
}

/** 把当前皮套所有帧按目标分辨率重建一遍（缩放变了、换皮了都要重来） */
function buildSprites() {
  if (!skinMax.w || !skinMax.h) return
  const dpr = (window.devicePixelRatio || 1) * curScale
  const cssW = canvas.clientWidth || 174
  const cssH = canvas.clientHeight || 240
  canvas.width = Math.round(cssW * dpr)
  canvas.height = Math.round(cssH * dpr)
  const W = canvas.width
  const H = canvas.height

  const k = Math.min(W / skinMax.w, H / skinMax.h)
  spriteCache.clear()

  for (const [clip, arr] of Object.entries(skinClips)) {
    for (let i = 0; i < arr.length; i++) {
      const src = arr[i]
      const dw = Math.max(1, Math.round(src.width * k))
      const dh = Math.max(1, Math.round(src.height * k))
      const c = document.createElement('canvas')
      c.width = dw
      c.height = dh
      const sctx = c.getContext('2d')
      sctx.imageSmoothingQuality = 'high'
      if (tintFilter) sctx.filter = tintFilter
      sctx.drawImage(src, 0, 0, dw, dh)
      sctx.filter = 'none'
      spriteCache.set(clip + '#' + i, {
        canvas: c, w: dw, h: dh,
        ox: Math.round((W - dw) / 2),
        oy: H - dh,
        slack: Math.max(0, (W - dw) / 2)
      })
    }
  }
  useSprite(curClipName, clipFrame, true)   // 重建贴图/换皮不淡入，否则会看到两套图叠着
}

// 每个 sprite 画布里「真正有颜色」的尺寸。翻跟头要算旋转后会不会超出画布，
// 按整张画布算会缩过头（四周都是透明留白），所以按墨迹算，算一次缓存住。
const inkCache = new WeakMap()
function inkSize(c) {
  const hit = inkCache.get(c)
  if (hit) return hit
  const W = c.width, H = c.height
  let out = { w: W, h: H }
  try {
    const d = c.getContext('2d').getImageData(0, 0, W, H).data
    let x0 = W, y0 = H, x1 = -1, y1 = -1
    for (let y = 0; y < H; y++) {
      const row = y * W
      for (let x = 0; x < W; x++) {
        if (d[(row + x) * 4 + 3] > 20) {
          if (x < x0) x0 = x
          if (x > x1) x1 = x
          if (y < y0) y0 = y
          if (y > y1) y1 = y
        }
      }
    }
    if (x1 >= 0) out = { w: x1 - x0 + 1, h: y1 - y0 + 1 }
  } catch { /* 读不到像素就按整张算 */ }
  inkCache.set(c, out)
  return out
}

/** 把指针挪到某一帧；真的换了才返回 true，避免无意义重绘 */function useSprite(clip, idx, noFade) {
  const hit = spriteCache.get(clip + '#' + idx) ||
    spriteCache.get(clip + '#0') ||
    spriteCache.get('stand#0')
  if (!hit) return false
  if (sprite === hit.canvas) return false
  sprite = hit.canvas
  spriteW = hit.w
  spriteH = hit.h
  spriteOX = hit.ox
  spriteOY = hit.oy
  slackX = hit.slack
  return true
}

/** 切姿势：有对应帧组就用，没有（比如 stretch）回落 stand */
/**
 * 用哪一组帧。三层优先：
 *   1. 被拎在半空 → 悬空帧（有的话）
 *   2. 走动中 → 侧身走路帧，朝左用 walk_l、朝右用 walk（都自带朝向，不用翻转）
 *   3. 其他 → 状态自己的帧
 * 老皮套没有这些帧就一路回落，行为跟以前完全一样。
 */
function clipForState(name) {
  if (lifting && liftY > 6 && skinClips.lift) return 'lift'
  // 扶边探头：贴着左边就用朝左的侧身帧，贴右边就用朝右的。
  // 不用翻转正面图 —— 翻转会把脸的明暗一起翻过去，而且它是「侧身往外看」不是「转身」。
  if (name === 'peek' && !walking) {
    if (peekSide === 'left') return skinClips.walk_l ? 'walk_l' : (skinClips.walk ? 'walk' : 'stand')
    return skinClips.walk ? 'walk' : (skinClips.walk_l ? 'walk_l' : 'stand')
  }
  // 只要窗口真的在桌面上挪，就该用侧身走路帧 —— 不管是「无聊去走走」还是「被你戳烦了躲开」
  if (walking) {
    // 朝左优先用画好的朝左帧；没有才靠 walk 翻转（翻转会把明暗一起翻过去）
    if (crawlDir < 0) return skinClips.walk_l ? 'walk_l' : (skinClips.walk ? 'walk' : name)
    if (skinClips.walk) return 'walk'
    if (skinClips.walk_l) return 'walk_l'
  }
  return name
}

/**
 * 抛掷期间的强制帧，优先级高于状态机：
 *   飞在空中 → 用「被拎着」那帧（四肢垂着，比站姿可信）
 *   刚砸到地上 → 用「俯视」那帧（从上往下看它摊在那儿）；皮套没画就退到「趴」
 * 没有的帧一律往下退，绝不拿站姿硬凑。
 */
function throwClip() {
  // 兜底：飞行通知丢了（窗口忙、进程被挂起）也总会停下来，不能一直挂在悬空帧上
  if (flying && flyingAt && Date.now() - flyingAt > 8000) { flying = false; throwTilt = 0 }
  if (splatUntil > Date.now()) {
    if (skinClips.top) return 'top'
    if (skinClips.prone) return 'prone'
    return ''
  }
  if (flying) return skinClips.lift ? 'lift' : ''
  return ''
}

function setClip(name) {
  const want = clipForState(name)
  const next = skinClips[want] ? want : 'stand'
  if (next === curClipName && skinClips[next]) return
  const prev = curClipName
  curClipName = next
  clipFrame = 0
  clipT = 0
  // 落位压缩加冷却：帧组一旦在两个姿势之间反复横跳（贴边掉头、拎起来又放下），
  // 每次切帧都往 V.sqY 里塞 -0.55，几十帧下来纵向缩放就被压到 0，
  // 屏幕上变成「一扁、一坨、一片」。180ms 一次，够用手感，不会攒成雪崩。
  const canSquash = Date.now() - lastSquashAt > 180
  // 硬切，不做交叉淡入。
  // 原来 130ms 淡入会让「上一张帧」和「这一张帧」同时以半透明画在画布上：
  // 侧身走路叠侧身走路 = 四条腿，走路叠趴下 = 重影。两套姿势的轮廓差得越远，
  // 叠出来越像鬼片。真帧本来就该像翻页一样切，靠下面的「落位压缩」补手感。
  useSprite(curClipName, 0, true)
  // 有第二只（跟随的）就顺手把「现在用什么帧」推过去。它自己不长脑子，
  // 全靠这一句跟着换 —— 不然两只一个在睡、一个在走，一眼就露馅。
  try { window.pet.mirrorPush && window.pet.mirrorPush({ clip: curClipName }) } catch { /* 忽略 */ }
  if (prev && prev !== next && canSquash) {
    // 落位：新姿势落地时轻轻一压再弹回来，切帧才不显得「啪」一下
    lastSquashAt = Date.now()
    V.sqY -= 0.55
    V.sqX += 0.32
    V.sink += 1.8
  }
}

/** 按当前 bend（弯）/ breath（呼吸）把身体分段画出来 */
function renderBody(bendPx, breathPx) {
  if (!sprite) return
  const W = canvas.width
  const H = canvas.height
  ctx.clearRect(0, 0, W, H)

  const sh = spriteH / STRIPS
  const overlap = Math.ceil(sh * 0.22) + 1
  const bendLimit = Math.max(2, slackX * 0.92)

  for (let i = 0; i < STRIPS; i++) {
    const t = i / (STRIPS - 1)              // 0 = 头顶，1 = 脚底
    // 弯曲：脚底完全不动，越往上偏得越多（1-t 的 1.8 次方 ≈ 从腰开始弯）
    const w = Math.pow(1 - t, 1.8)
    const dx = Math.max(-bendLimit, Math.min(bendLimit, bendPx * w))
    // 呼吸：胸口起伏最大，脚底纹丝不动
    const dy = breathPx * (1 - t) * (0.35 + 0.65 * Math.sin(Math.PI * (1 - t)))

    const sy = i * sh
    const sh2 = Math.min(sh + overlap, spriteH - sy)
    if (sh2 <= 0) continue
    ctx.drawImage(
      sprite,
      0, sy, spriteW, sh2,
      spriteOX + dx, spriteOY + sy + dy, spriteW, sh2
    )
  }
}

// ── 皮套加载 ────────────────────────────────────────────
function loadImageEl(src) {
  return new Promise((resolve) => {
    const im = new Image()
    im.onload = () => resolve(im)
    im.onerror = () => resolve(null)
    im.src = src
  })
}

/**
 * 装一个皮套。
 * 失败一律回落到 assets/whale-full.png —— 桌宠宁可穿旧衣服，也不能空白一片。
 * 返回 true 表示换成功。
 */
async function applySkin(id) {
  let pack = null
  try { pack = await window.pet.skinLoad(id) } catch { pack = null }

  if (!pack || !pack.meta || !pack.frames || !pack.frames.stand) {
    return await loadFallbackSkin()
  }

  skinMeta = pack.meta
  tintFilter = buildTintFilter(skinMeta.tint)

  const decoded = {}
  for (const [clip, urls] of Object.entries(pack.frames)) {
    const arr = []
    for (const url of urls) {
      const im = await loadImageEl(url)
      if (!im || !im.naturalWidth) continue
      try {
        arr.push(cutoutWhiteBackground(im, { crop: skinMeta.crop }))
      } catch (err) {
        console.warn('抠图失败，用原图：', err)
        arr.push(im)
      }
    }
    if (arr.length) decoded[clip] = arr
  }

  if (!decoded.stand || !decoded.stand.length) return await loadFallbackSkin()

  skinClips = decoded
  // 哪些姿势有「自己的帧图」：帧文件名和站姿不一样就算真帧
  const standKey = (pack.frames.stand || []).join('|')
  artPoses = {}
  for (const [clip, urls] of Object.entries(pack.frames)) {
    if (clip === 'stand' || !decoded[clip]) continue
    if (urls.join('|') !== standKey) artPoses[clip] = true
  }
  // 全皮套统一缩放比：取最大帧，保证切帧时大小不跳
  let mw = 0, mh = 0
  for (const arr of Object.values(decoded)) {
    for (const c of arr) {
      mw = Math.max(mw, c.width || c.naturalWidth || 0)
      mh = Math.max(mh, c.height || c.naturalHeight || 0)
    }
  }
  skinMax = { w: mw, h: mh }

  curClipName = skinClips[curState] ? curState : (skinClips.stand ? 'stand' : curClipName)
  clipFrame = 0
  clipT = 0
  buildSprites()
  renderBody(BEND_V, BREATH_V)
  reflectSkinUI()
  return true
}

/** 兜底：用打包里的原图，装作一个单帧皮套 */
async function loadFallbackSkin() {
  const im = await loadImageEl('../assets/whale-full.png')
  if (!im || !im.naturalWidth) {
    console.error('角色素材加载失败')
    return false
  }
  let cut = im
  try { cut = cutoutWhiteBackground(im, { crop: true }) } catch { /* 用原图 */ }
  tintFilter = ''
  artPoses = {}                    // 兜底用的是同一张站姿图，所有姿势都靠变形硬凑
  skinClips = { stand: [cut], prone: [cut], supine: [cut], sleep: [cut], crawl: [cut], lift: [cut] }
  skinMax = { w: cut.width || im.naturalWidth, h: cut.height || im.naturalHeight }
  skinMeta = { id: 'fallback', name: '原版', fps: 8, crop: true, builtin: true }
  curClipName = 'stand'
  clipFrame = 0
  clipT = 0
  buildSprites()
  renderBody(0, 0)
  reflectSkinUI()
  return true
}


// ── 缩放 / 窗口自适配 ───────────────────────────────────
const STAGE_BASE_W = 344      // 与主进程 PANEL_W 一致
const STAGE_BASE_H = 340      // 与主进程 PET_H 一致

/** 应用角色大小：整块舞台按比例缩放，锚点固定在右下角 */
function applyScale(k) {
  const next = (isFinite(k) && k >= 0.55 && k <= 2.0) ? k : 1
  const changed = Math.abs(next - curScale) > 0.001
  curScale = next
  stage.style.transform = next === 1 ? '' : 'scale(' + next + ')'
  if (changed && skinMax.w) { buildSprites(); renderBody(BEND_V, BREATH_V) }
  syncSizeUI()
}

/** 把当前大小同步到面板滑杆、百分比、以及滑杆的填充比例 */
function syncSizeUI() {
  const pct = Math.round(curScale * 100)
  if (sizeRange && document.activeElement !== sizeRange) sizeRange.value = String(pct)
  if (sizeVal) sizeVal.textContent = pct + '%'
}

/**
 * 面板区所有「浮在角色上方」的块。
 * 这里以前只算 bubble / detail，结果 Agent 编辑卡（#agentEditor）打开时
 * 窗口不跟着长，卡片上半截（名字、程序两行 + 顶部边框）直接被窗口边缘切掉，
 * 看起来就是「框框直接没了，只剩几颗按钮飘着」。现在谁开着算谁。
 */
function panelRegions() {
  return [bubble, detail, agentEditor, modelEditor]
    .filter((el) => el && !el.classList.contains('hidden'))
}

/**
 * 面板区最高的一条边（相对舞台底部）。
 * 不能只看 offsetHeight：编辑卡是浮在气泡上方的，它的 bottom 会随气泡高度变化，
 * 只按高度算窗口就会给矮，卡片顶边又被窗口切掉。
 */
function panelTop() {
  let top = 0
  for (const el of panelRegions()) {
    const bottom = parseFloat(getComputedStyle(el).bottom)
    top = Math.max(top, (isFinite(bottom) ? bottom : 272) + el.offsetHeight)
  }
  return top
}

/** 舞台高度跟着面板实际高度走：面板永不被窗口裁掉一半 */
function updateStageHeight() {
  const top = panelTop()
  const h = top > 0 ? Math.max(STAGE_BASE_H, top + 28) : STAGE_BASE_H
  if (Math.abs(h - stage.clientHeight) > 2) {
    stage.style.height = h + 'px'
  }
  return h
}

/** 把面板实际高度报给主进程，让窗口长到刚好装下（口径和主进程 PANEL_BASE_H 对齐） */
function reportPanelHeight() {
  const top = panelTop()
  if (!top) { window.pet.setPanelHeight(0); return }
  window.pet.setPanelHeight(Math.max(1, Math.round(top - 272 + 12)))
}

/** 布局稳定后统一做一次自适配（两次 RAF，等字体和换行都算完） */
function relayout() {
  requestAnimationFrame(() => {
    updateStageHeight()
    requestAnimationFrame(() => { reportPanelHeight(); syncBounds(true) })
  })
}

/**
 * 窗口尺寸自愈。
 * 主进程和渲染层偶尔会失去同步：面板已经展开，窗口却还停在收起尺寸，
 * 表现就是气泡左半边连同描边框被窗口边缘切掉（用户看到「框框直接没了」）。
 * 这里每 1.2s 对一次账，尺寸不对就请主进程按右下角锚点重设一次。
 */
let lastBoundsSync = 0
function expectedWindow() {
  const top = panelTop()
  const open = top > 0
  // 收起态与主进程 PET_W / PET_H 一致；展开态才是 PANEL_W 那一档
  const baseW = open ? 344 : 262
  const contentH = open ? Math.max(1, Math.round(top - 272 + 12)) : 0
  const baseH = open ? 288 + contentH : 340
  return {
    w: Math.round(baseW * curScale),
    h: Math.round(baseH * curScale),
    open,
    contentH
  }
}

function syncBounds(force) {
  const now = Date.now()
  if (!force && now - lastBoundsSync < 1200) return
  const want = expectedWindow()
  if (!force
    && Math.abs(window.innerWidth - want.w) <= 3
    && Math.abs(window.innerHeight - want.h) <= 8) return
  lastBoundsSync = now
  window.pet.syncBounds({ open: want.open, contentH: want.contentH })
}

setInterval(() => syncBounds(false), 1200)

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
// 三套语言，互动台词全在这里：改文案不用碰任何逻辑。
// state.* 是「换姿势时给一句理由」，其余是互动反应。
const I18N = {
  zh: {
    hello: ['我在呢，余额 {bal}', '今天花了 {today}', '谷价时段，跑重活正划算', '点左下角那个小胶囊看明细', '有事就喊我，我一直在'],
    low: ['余额只剩 {bal} 了，跑重活前先充点', '唔…钱不多了，要不要充一点'],
    happy: ['嘿嘿', '开心～', '再来一下', '好玩'],
    pat: ['唔…被摸头了', '谢谢，舒服', '好痒啦'],
    patFace: ['别捏脸…', '脸要变形了啦', '呀，别掐'],
    patHand: ['手不能乱抓的', '喂，抓我手干嘛', '放开啦'],
    patFoot: ['呀！痒！', '别碰脚…', '那里不行'],
    annoyed: ['再摸就翻脸了', '烦不烦呀', '我生气了', '不理你了…才怪'],
    bored: ['好无聊…', '你都不看我一眼', '要不我爬两圈？'],
    sleepy: ['好困…', '这个点还不睡？', '我先眯一会儿'],
    tired: ['今天活儿不少…', '眼睛快睁不开了', '哈啊——', '忙完这阵我歇会儿', '有点撑不住了'],
    struggle: ['放我下来！', '喂喂喂——', '悬空好晕', '再不放我就挣扎了'],
    lazy: ['有点困…', '发会儿呆', '嗯…'],
    peak: ['现在高峰价，不急就等会儿'],
    roll: ['滚一圈！', '转晕了…', '看我打滚'],
    // 你回来了（键鼠从长时间静默里恢复）。这句只在「离开 → 回来」那个边沿说一次
    return: ['回来了？', '哦，你还在啊', '等你好久了', '去哪了嘛'],
    state: {
      stand: ['站会儿', '起来活动一下', '嗯…还是站着吧', '站在这儿看你'],
      work: ['上班中，别打扰', '先把这阵忙完', '敲键盘…敲键盘…', '你在忙，我也干活'],
      stretch: ['伸个懒腰…', '坐久了，拉一下', '啊——舒服'],
      prone: ['累了，趴一下', '地面凉凉的，趴会儿', '不想站了', '趴一下就好'],
      supine: ['翻个身躺平', '躺一下，就一下', '仰着比较舒服'],
      sleep: ['我眯一会儿…', '困了，睡一下', 'Zzz…'],
      crawl: ['无聊，爬两圈', '挪个位置', '到处看看', '活动活动手脚'],
      back: ['背过身去，不理你了', '哼，转过去', '从背后看你干活'],
      peek: ['外面好高…', '扶着这边往外看', '就站一会儿', '有点晃']
    },
    // 头顶胶囊的文案。峰时用 work / ending，谷时按 valleyKind 取一个
    bar: { work: '上班中', ending: '快下班了', night: '睡觉中', before: '还没上班',
           lunch: '午休', after: '下班了', weekend: '周末休息', holiday: '假期' },
    // 到点提醒：连着坐满 50 分钟喊一次（每天最多三次）
    dutyRest: ['坐了一个小时了，起来走两步？', '喝口水吧，我陪你歇两分钟', '眼睛也累了，看看远处', '站起来伸个懒腰，就十秒'],
    // 每天 22 点的小结。{today} 今日花费 / {pct} 占预算百分比 / {save} 峰时挪到谷时能省多少
    summary: ['今天花了 {today}，占预算 {pct}%', '今日 {today}（预算 {pct}%），可以收工了', '今天 {today}，预算用掉 {pct}%'],
    levelUp: ['亲密度到 {lv} 级了！', '我们又熟了一点…{lv} 级', '嗯…{lv} 级，继续']
  },
  en: {
    hello: ["I'm here — balance {bal}", 'Spent {today} today', 'Off-peak now, good time for heavy jobs', 'Tap the little pill at bottom-left for details', "Call me anytime, I'm not going anywhere"],
    low: ['Only {bal} left — top up before the heavy stuff', "Hmm… running low. Top up?"],
    happy: ['Hehe', 'Yay~', 'Again!', 'Fun'],
    pat: ['Mm… head pats', 'Thanks, that feels good', 'That tickles'],
    patFace: ["Don't squish my face…", 'My face is deforming!', 'Eek, stop pinching'],
    patHand: ["Hands aren't for grabbing", 'Hey, why my hand?', 'Let go~'],
    patFoot: ['Eek! Ticklish!', "Don't touch my feet…", 'Not there!'],
    annoyed: ["Touch me again and I'm done", "You're annoying", "I'm mad now", "Not talking to you… kidding"],
    bored: ['So bored…', "You haven't looked at me once", 'Should I crawl around?'],
    sleepy: ['So sleepy…', "You're still up?", 'Let me nap a bit'],
    tired: ['Busy day today…', "Can't keep my eyes open", 'Yaaawn—', 'I will rest after this one', 'Running on fumes'],
    struggle: ['Put me down!', 'Hey hey hey—', 'Dangling makes me dizzy', 'I will struggle!'],
    lazy: ['A bit sleepy…', 'Spacing out', 'Mm…'],
    peak: ['Peak pricing now — wait if you can'],
    roll: ['Roll!', 'Dizzy…', 'Watch me tumble'],
    return: ['You are back.', 'Oh. Still here.', 'Waited for you.', 'Where did you go?'],
    state: {
      stand: ['Standing a bit', 'Stretch my legs', 'Mm… standing is fine', 'Watching you from here'],
      work: ['Working — hold on', 'Getting through this batch', 'Type type type…', 'You work, I work'],
      stretch: ['Big stretch…', 'Sat too long, gotta stretch', 'Aah— nice'],
      prone: ['Tired, lying down', "Floor's cool, staying here", "Don't wanna stand", 'Just a short rest'],
      supine: ['Flopping onto my back', 'Just lying down, briefly', 'Back feels better'],
      sleep: ['Napping a bit…', 'Sleepy, sleeping', 'Zzz…'],
      crawl: ['Bored, doing laps', 'Moving elsewhere', 'Looking around', 'Stretching my limbs'],
      back: ['Turning my back on you', 'Hmph. Not looking', 'Watching you from behind'],
      peek: ['So high up here…', 'Leaning out to look', 'Just a moment', 'A bit wobbly']
    },
    bar: { work: 'Working', ending: 'Almost off', night: 'Asleep', before: 'Before shift',
           lunch: 'Lunch break', after: 'Off duty', weekend: 'Weekend', holiday: 'Holiday' },
    dutyRest: ['An hour already — stretch your legs?', 'Grab some water, take two minutes', 'Eyes need a break too', 'Stand up and stretch, ten seconds'],
    summary: ['Spent {today} today, {pct}% of budget', 'Today: {today} ({pct}% of budget)', 'Used {pct}% of budget — {today} so far'],
    levelUp: ['Bond level {lv}!', 'We know each other a bit better… level {lv}', 'Level {lv} now']
  },
  ja: {
    hello: ['いるよ、残高 {bal}', '今日は {today} 使った', '今はオフピーク、重い作業に向いてる', '左下の小さいカプセルで明細が見られる', '呼んでくれればいつでも'],
    low: ['残高 {bal} しかない、重い作業の前にチャージして', 'うーん…お金少ないね、チャージする？'],
    happy: ['えへへ', 'うれしい〜', 'もっかい', '楽しい'],
    pat: ['ん…頭なでられた', 'ありがと、気持ちいい', 'くすぐったい'],
    patFace: ['顔つねらないで…', '顔が変形しちゃう', 'やめてよ'],
    patHand: ['手は勝手に掴んじゃだめ', 'ねえ、なんで手を', '離して〜'],
    patFoot: ['ひゃっ！くすぐったい！', '足はだめ…', 'そこはダメ'],
    annoyed: ['もう触ったら怒るよ', 'しつこいなあ', '怒った', '無視する…なんてね'],
    bored: ['ひま…', '全然見てくれない', 'ちょっと歩いてこようかな'],
    sleepy: ['ねむい…', 'こんな時間まで起きてるの？', 'ちょっと寝るね'],
    tired: ['今日はよく働いた…', '目が開かない', 'ふあぁ…', 'これが終わったら休むね', 'もう限界かも'],
    struggle: ['おろして！', 'ちょっとちょっと—', '宙づりは酔う', '暴れるよ！'],
    lazy: ['ちょっと眠い…', 'ぼーっとしてる', 'ん…'],
    peak: ['今はピーク価格、急ぎじゃなければ待って'],
    roll: ['ころん！', '目が回る…', '見て、転がるよ'],
    return: ['おかえり', 'あ、まだいた', 'ずっと待ってた', 'どこ行ってたの'],
    state: {
      stand: ['ちょっと立ってる', '体を動かそう', 'ん…やっぱり立つ', 'ここから見てるね'],
      work: ['仕事中、ちょっと待って', 'この山を片付ける', 'カタカタ…', 'あなたが働くなら私も'],
      stretch: ['のびーっ…', '座りすぎ、伸ばさなきゃ', 'あー、気持ちいい'],
      prone: ['疲れた、うつぶせ', '床がひんやり、ここにいる', '立ちたくない', 'ちょっとだけ'],
      supine: ['ごろっと仰向け', 'ちょっとだけ寝転ぶ', '仰向けが楽'],
      sleep: ['ちょっとお昼寝…', '眠い、寝るね', 'Zzz…'],
      crawl: ['ひま、ちょっと歩く', '場所を変えよう', 'あたりを見てくる', '手足を動かす'],
      back: ['背中を向けた', 'ふん、見ない', '後ろから見てる'],
      peek: ['ここ、高い…', '端から覗いてみる', 'ちょっとだけ', 'ゆらゆらする']
    },
    bar: { work: '勤務中', ending: 'もうすぐ退勤', night: '寝てる', before: '始業前',
           lunch: 'お昼休み', after: '退勤', weekend: '週末', holiday: '休み' },
    dutyRest: ['一時間たったよ、少し歩こう？', 'お水飲んで、2分休憩', '目も疲れたね、遠くを見て', '立ち上がって伸びをしよう'],
    summary: ['今日は {today} 使ったよ、予算の {pct}%', '今日 {today}（予算 {pct}%）', '予算の {pct}% 使用、今日は {today}'],
    levelUp: ['なかよし度 {lv} になった！', 'また少し仲良くなった…{lv} 級', 'うん…{lv} 級']
  }
}

/** 语言：配置里固定 zh/en/ja，'auto' 时跟系统语言 */
let curLang = 'zh'
function langNow() {
  const want = (cfg && cfg.lang) || 'auto'
  if (want === 'zh' || want === 'en' || want === 'ja') return want
  const l = String(navigator.language || 'zh').toLowerCase()
  if (l.startsWith('ja')) return 'ja'
  if (l.startsWith('en')) return 'en'
  return 'zh'
}
function applyLang() {
  curLang = langNow()
}
/** 取当前语言的某组台词；缺了某条就回落中文，永远不空 */
function pool(kind) {
  const t = I18N[curLang] || I18N.zh
  return (t && t[kind]) || I18N.zh[kind] || []
}

let lastSayAt = 0
function pick(arr) { return arr.length ? arr[Math.floor(Math.random() * arr.length)] : '' }
function fill(line) {
  return String(line || '')
    .replace('{bal}', money(lastSnapshot && lastSnapshot.balance))
    .replace('{today}', money(lastSnapshot && lastSnapshot.todayUsage))
}

/** 多占位符台词：{bal}/{today} 之外还能填 {lv} {pct} {save}。
 *  split/join 而不是 replace：同一条台词里同一个占位符出现两次也都能换掉。 */
function tplText(line, vars) {
  let s = fill(line)
  for (const k of Object.keys(vars || {})) s = s.split('{' + k + '}').join(String(vars[k]))
  return s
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

// 开了「让它说话」之后，它自己花掉的钱（跨天由主进程清零）
let aiSpent = 0
let aiCalls = 0

/** 给模型看的「现场情况」：台词和对话共用，免得两处说法不一致 */
function aiCtx(event) {
  return {
    balance: lastSnapshot && lastSnapshot.balance,
    todayUsage: lastSnapshot && lastSnapshot.todayUsage,
    dailyBudget: lastSnapshot && lastSnapshot.dailyBudget,
    peak: !!(lastSnapshot && lastSnapshot.peak),
    mood: curMood,
    lang: curLang,
    unit: lastSnapshot && lastSnapshot.unit,
    agentName: ((cfg.profiles || []).find((p) => p.id === cfg.activeProfile) || {}).name,
    event
  }
}

async function say(kind) {
  if (!cfg.say) return
  if (Date.now() - lastSayAt < 8000) return

  // 开了模型就交给它说，说不了（没 key / 超上限 / 断网）立刻退回本地台词
  if (cfg.ai) {
    try {
      const r = await window.pet.aiSay({ scene: kind, ctx: aiCtx(kind) })
      if (r && r.ok && r.text) {
        aiSpent = r.spent || aiSpent
        aiCalls = r.calls || aiCalls
        showSpeech(r.text, '')
        refreshTip()
        return
      }
      if (r && r.spent != null) aiSpent = r.spent
    } catch { /* 静默退回本地台词 */ }
  }

  const arr = pool(kind)
  if (!arr.length) return
  showSpeech(fill(pick(arr)), kind === 'low' || kind === 'peak' || kind === 'annoyed' ? 'warn'
    : kind === 'pat' || kind === 'happy' || kind === 'patFace' || kind === 'patHand' || kind === 'patFoot' ? 'love' : '')
}

/** 面板底部那行小字：AI 开着的时候把「它自己花了多少」摊开给你看 */
function refreshTip() {
  const el = document.getElementById('tip')
  if (!el) return
  if (!cfg.ai) { el.textContent = ''; return }
  // 第三方 / 本机接口没有官方价目表 —— 那就只说句数，不编一个「花了 ¥0.0000」出来
  const official = !aiStateCache || aiStateCache.official !== false
  el.textContent = official
    ? '台词由模型生成 · 今天 ' + aiCalls + ' 句 · 它自己花了 ¥' + aiSpent.toFixed(4)
    : '台词由模型生成 · 今天 ' + aiCalls + ' 句 · 自定接口（不按官方价估钱）'
  el.classList.remove('hidden')
}

// ── 动作引擎：弹簧 + 参数时间轴 ──────────────────────────
/**
 * 以前是「姿势 A → 姿势 B」一次性换一个 transform，配 0.62s 的 transition。
 * 那是插值，不是运动：没有预备动作、没有惯性、落地不沉、起身不费劲，
 * 看起来就是一张纸在转。
 *
 * 现在把身体状态拆成 7 个连续量：
 *   lean   前倾/侧倒角度      sink  离地高度（负=腾空）
 *   sqX/sqY 横向/纵向挤压      bend  脊柱弯曲量
 *   spin   整体转过的角度（一次动作回零）  shiftX 水平偏移
 * 每个量有自己的刚度与阻尼，用弹簧去追目标值：
 *   - 刚性小的（bend、lean）慢半拍 → 头先不动、腰先弯，就是「次级运动」
 *   - 阻尼略低 → 落下去会过冲再回弹，有重量感
 * 还有一条环境层：呼吸与重心转移是三条不同周期的正弦叠出来的，
 * 永不正正好重复，所以看不出「循环动画」的机械感。
 */
const POSES = {
  stand:   { lean: 0,   sink: 0,  sqX: 1,    sqY: 1,    bend: 0,   shiftX: 0 },
  stretch: { lean: -2,  sink: -9, sqX: 0.95, sqY: 1.08, bend: -10, shiftX: 0 },
  prone:   { lean: -17, sink: 2,  sqX: 1.10, sqY: 0.70, bend: 7,   shiftX: 0 },
  supine:  { lean: -86, sink: -84, sqX: 1.00, sqY: 0.88, bend: -3,  shiftX: 84 },
  sleep:   { lean: -13, sink: 3,  sqX: 1.12, sqY: 0.66, bend: 9,   shiftX: 0 },
  crawl:   { lean: 10,  sink: 1,  sqX: 1.05, sqY: 0.90, bend: 8,   shiftX: 0 },
  // 上班：皮套里有专门帧时用 POSES_ART.work；没有帧的皮套就退化成「站着办公」
  work:    { lean: 0,   sink: 0,  sqX: 1,    sqY: 1,    bend: 0,   shiftX: 0 },
  // 背身：真的画了背面就用那帧（形状全交给画）；没有的皮套会退回站姿，不会翻个面糊弄
  back:    { lean: 0,   sink: 0,  sqX: 1,    sqY: 1,    bend: 0,   shiftX: 0 },
  // 扶边探头：站姿 / 侧身帧都行，往屏幕外探的那点倾斜在每帧按方向加
  peek:    { lean: 0,   sink: 0,  sqX: 1,    sqY: 1,    bend: 0,   shiftX: 0 }
}

/**
 * 真姿势皮套的基准参数：每个姿势都有自己的帧图时用这一套。
 *
 * 为什么要分开：POSES 里 prone 是 sqY 0.70 + lean -17，那是给「只有一张站姿图」的
 * 旧素材硬凑出趴的感觉。如果贴的是真趴着的帧，再套这组参数，就等于把趴着的图
 * 又压扁一次、又转歪一次——用户说的「趴下也就缩扁了」就是这个。
 * 所以真帧一律用中性的躺平参数：形状全交给画，弹簧只负责呼吸和惯性。
 */
const POSES_ART = {
  stand:   { lean: 0, sink: 0, sqX: 1, sqY: 1, bend: 0, shiftX: 0 },
  stretch: { lean: 0, sink: -7, sqX: 1, sqY: 1, bend: 0, shiftX: 0 },
  prone:   { lean: 0, sink: 0, sqX: 1, sqY: 1, bend: 0, shiftX: 0 },
  supine:  { lean: 0, sink: 0, sqX: 1, sqY: 1, bend: 0, shiftX: 0 },
  sleep:   { lean: 0, sink: 0, sqX: 1, sqY: 1, bend: 0, shiftX: 0 },
  crawl:   { lean: 0, sink: 0, sqX: 1, sqY: 1, bend: 0, shiftX: 0 },
  // 悬空帧：四肢已经画成下垂的了，这里只留「被拎着」该有的摆动，不再拉长
  lift:    { lean: 0, sink: 0, sqX: 1, sqY: 1, bend: 0, shiftX: 0 },
  // 上班帧：坐姿已经画好了，弹簧只负责打字时的轻微起伏
  work:    { lean: 0, sink: 0, sqX: 1, sqY: 1, bend: 0, shiftX: 0 },
  // 背身帧同理：背对着你站着，弹簧只管呼吸
  back:    { lean: 0, sink: 0, sqX: 1, sqY: 1, bend: 0, shiftX: 0 },
  peek:    { lean: 0, sink: 0, sqX: 1, sqY: 1, bend: 0, shiftX: 0 }
}

// 当前皮套哪些姿势是「真帧」（帧图与站姿不同）；没有的一律走 POSES 的硬凑变形
let artPoses = {}
function isArtPose(name) { return !!artPoses[name] }
function basePose(name) {
  // 屏幕上此刻放的是悬空帧 → 基础参数必须中性。
  // 否则会在「已经画成垂着」的图上再压一次 prone 的 sqY 0.70，画得再对也被压扁。
  if (curClipName === 'lift' && artPoses.lift) return POSES_ART.lift
  return (isArtPose(name) ? POSES_ART : POSES)[name] || POSES.stand
}

// 当前值 / 速度 / 目标
const P = { lean: 0, sink: 0, sqX: 1, sqY: 1, bend: 0, spin: 0, shiftX: 0, rx: 0, ry: 0 }
const V = { lean: 0, sink: 0, sqX: 0, sqY: 0, bend: 0, spin: 0, shiftX: 0 }
const T = { lean: 0, sink: 0, sqX: 1, sqY: 1, bend: 0, spin: 0, shiftX: 0 }

// 每个参数的弹簧手感：k 越大越快，c 越小越弹
const SPRING = {
  lean:   { k: 78,  c: 12.5 },
  sink:   { k: 120, c: 13 },
  sqX:    { k: 150, c: 15 },
  sqY:    { k: 150, c: 15 },
  bend:   { k: 60,  c: 11 },     // 最软：腰弯得慢，头跟着晃
  shiftX: { k: 70,  c: 12 }
}

let BEND_V = 0        // 上一帧画到画布上的弯曲值（缩放重绘时沿用，避免闪一下）
let BREATH_V = 0

// ── 「提起」状态：按住 = 把它拎离地面，松开 = 放下 ──────────
// 拎着走的时候身体会被拉长、脚离地、随移动方向摆荡；
// 松手给它一个向下的速度，落地压缩回弹，看起来才有重量。
let lifting = false
let liftY = 0         // 当前离地高度（正=抬起，画面上用 -liftY 表示向上）
let liftHold = false  // 调试口专用：钉住「拎着」的状态，给自检和截图用
let liftV = 0
let dragVX = 0        // 水平拖动速度（px/帧），用来驱动摆荡
// ── 被扔出去 ──────────────────────────────────────────
// 松手甩得够快，主进程会把窗口真的沿抛物线扔出去（撞墙会弹、落地会滑）。
// 这边负责「演」：飞在空中用被拎着那帧、身体顺着方向倾；砸到地上换成俯视摊平帧。
// 位移完全不用管 —— 窗口自己在飞，渲染层再补位移就成了两倍速。
let flying = false
let flyingAt = 0      // 起飞时刻：万一「落地」那条通知丢了，超过 8 秒自己收回站姿
let splatUntil = 0    // 砸到地上之后「摊着」到什么时候（之后自己爬起来）
let throwTilt = 0     // 飞行途中身体倾斜角度（度）
let crawlDir = 1      // 爬行方向：1 向右 / -1 向左（角色跟着翻面）
// 扶边探头贴着屏幕的哪一边。撞边那一刻由主进程告知（walk-end 的 side），
// 不知道就按「朝中间」猜 —— 猜错的后果只是探身方向反了，不影响别的。
let peekSide = 'right'
let lastWalkEnd = null   // 自检要能看见主进程到底报了哪一边
// 撞边之后去扶边探头的概率。做成可调不是为了配置，是为了自检能把它钉成 0 ——
// 「停住时应该换回原地爬帧」那条用例本来只测走动收尾，被随机探头一插就时红时绿。
let peekChance = 0.55
// 视线：窗口里的 mousemove 只在窗口内有效，鼠标跑到桌面上就断了，
// 所以主进程每 90ms 报一次全局光标，这里换算成「从它这儿看过去」的方向。
let cursorPt = null
let cursorLocked = false      // 自检期间锁住光标通道，别被真实鼠标冲掉
let gazeX = 0, gazeY = 0

// ── 你还在不在电脑前 ────────────────────────────────────
// 系统那边每 5 秒报一次「键鼠静默了多少秒」。这一个数字把两件事分开了：
//   · 静默很短（你在敲键盘/动鼠标）→ 它凑过来一起干活
//   · 静默很久（你去开会/吃饭了）  → 它不用再表演给人看，自己去趴着
// -1 = 还没收到第一报（刚启动）或这个平台不支持，此时一切照旧，不做任何猜测。
let sysIdle = -1
let idleLocked = false        // 自检钉住用（跟 cursorLocked 一个道理）
const AWAY_SEC = 210          // 静默超过 3 分半算「你不在」
const HERE_SEC = 90           // 90 秒内有动静算「你在」

/** 它「眼睛」所在的那个点：身体中线 + 胸口高度，全屏幕坐标。
 *  注视方向和自检都从这里取，只写一份公式，免得两边算法漂了。 */
function petCenter() {
  return {
    x: (window.screenX || 0) + (window.innerWidth || 262) - 93,
    y: (window.screenY || 0) + (window.innerHeight || 340) - 118
  }
}
let patStreak = 0, lastPatAt = 0
let dirX = 1          // 当前朝向（瞬时切换，不做插值）
let walking = false   // 此刻是不是真的在桌面上移动（决定放走路帧还是原地爬帧）
// 走动的「租约」截止时间：只要 walking 为 true，就必须有个明确的结束点。
// 起因是一个真 bug：主进程的 walkStart() 在面板展开时会直接 return（面板开着不
// 让它乱跑），可渲染层这边已经把 walking 置成 true 了，而 walk-end 通知永远不会来。
// 结果就是窗口不动、人一直挂在侧身走路帧上 —— 看起来像「侧着身僵在那儿」。
// 做法是「谁置 true，谁负责到期」：兜个底，超时没收到通知就自己收回站姿。
let walkDeadline = 0
// 专注模式上一拍是不是开着：用来抓「到点了」这个边沿，好说一句「我可以动了」
let focusSeen = false
// 「这一次是我让它走的」：专注模式挡自动走动，但不挡你亲口下的指令
let walkForceOnce = false
// 起步次数：自检要区分「真的起步了」和「被闸拦下了」——
// 只看 walking 会受屏幕边缘影响（走到边上一撞就停），那是几何问题，不是逻辑问题
let walkStarts = 0

// 每个状态：停留多久（秒区间）、下一步可能去哪（带权重）
// 2026-11-28 提高活跃度：站着的时间压短、爬行的权重抬上去，
// 让它「每隔十几秒就真的在桌面上挪一段」，而不是一直站着发呆。
const BEHAVIOR = {
  stand:   { dwell: [5, 11],   next: [['crawl', 7], ['prone', 3], ['stretch', 2], ['supine', 1], ['stand', 1]] },
  stretch: { dwell: [2.1, 2.9], next: [['stand', 4], ['crawl', 3], ['prone', 2]] },
  prone:   { dwell: [8, 16],   next: [['sleep', 4], ['crawl', 3], ['stand', 3]] },
  supine:  { dwell: [8, 16],   next: [['sleep', 3], ['stand', 3], ['prone', 2]] },
  sleep:   { dwell: [45, 110], next: [['prone', 2], ['stand', 5]] },
  crawl:   { dwell: [7, 12],   next: [['stand', 3], ['crawl', 3], ['prone', 2]] },
  // 上班：坐得住，一坐几十秒到一分半；中间起身活动一下再坐下
  work:    { dwell: [45, 100], next: [['work', 5], ['stand', 3], ['stretch', 1]] },
  // 背身：闹别扭也就一会儿，站个几秒到十几秒就该转回来了
  back:    { dwell: [5, 12],   next: [['stand', 6], ['crawl', 2], ['prone', 1]] },
  // 扶边探头：走到屏幕边站住往外看几秒，然后回来继续爬
  peek:    { dwell: [4, 9],    next: [['crawl', 4], ['stand', 3], ['prone', 1]] }
}

// ── 头顶状态胶囊 ─────────────────────────────────────────
// 它不常驻：**整点报一次，六秒后自己收起来**。一直挂着「周末休息」在桌面上
// 太吵，一天看八个小时就不叫信息了。
// 峰时报的是「这一班过去多少」（9:00 → 0%，12:00 → 满），不是花了多少钱：
// 原来的百分比 = 今日花费÷日预算，没花钱时整天 0%（像卡死），
// 中午吃个饭又能从 8% 直接跳到 80%（像快下班），跟「这一班」没有任何关系。
// 谷时报「午休 / 下班了 / 周末休息」这类状态，条子和百分比都收起来。
const BAR_SHOW_MS = 6000
const shift = { peak: false, start: 0, end: 0, valleyKind: null }
let barShowUntil = 0                 // 这次「报时」显示到什么时候
let barHourKey = ''                  // 上一次整点是哪个小时，用来跨点触发
let barLabelCache = ''
let barPctCache = -2

/** 整点报一次：显示 6 秒，然后自己收掉 */
function barReport() {
  barShowUntil = Date.now() + BAR_SHOW_MS
  paintWorkBar(true)
}

/** 每 250ms 看一眼是不是跨过整点了（用「年月日时」做 key，跨零点也不会漏） */
function tickHourReport() {
  const d = new Date()
  const key = d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate() + '-' + d.getHours()
  if (!barHourKey) { barHourKey = key; return }   // 刚启动不报，免得一开就闪一下
  if (key !== barHourKey) { barHourKey = key; barReport() }
}

// ── 到点提醒（坐久了 / 每天小结）──────────────────────────
// 桌宠最该管的其实不是余额，是「人」。这里不弹系统通知、不抢焦点、不发声音吵你，
// 只在角色头顶冒一句，跟它平时说话走同一个通道 —— 不打断手上的事。
// 规则简单到不用解释：连着在岗 50 分钟提一次，一天最多三次；22 点报一句今日小结。
const DUTY_MAX_PER_DAY = 3
const duty = { sec: 0, fired: 0, day: '' }
let summaryDay = ''
// 小结说过没有要跨重启记住，否则晚上重开一次就又念一遍
try { summaryDay = localStorage.getItem('summaryDay') || '' } catch { summaryDay = '' }

/** 坐多久提醒一次：托盘里可改（30/50/90/120 分），这里做范围兜底 */
function dutyEverySec() {
  const m = Number(cfg.remindEvery)
  const min = isFinite(m) && m > 0 ? Math.max(10, Math.min(240, m)) : 50
  return min * 60
}

/** 专注模式：这段窗口里它不乱跑、不自己换姿势（看余额、摸头、说话都照常） */
function focusOn() {
  const until = Number(cfg.focusUntil)
  return isFinite(until) && until > Date.now()
}

function localDayKey() {
  const d = new Date()
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate()
}

function stepDuty(dtSec) {
  if (cfg.remind === false) return
  const k = localDayKey()
  if (duty.day !== k) { duty.day = k; duty.sec = 0; duty.fired = 0 }
  // 只算「真在班上」的时间：峰时、没睡着、面板没开（面板前你本来就在看数据）
  if (!shift.peak || curState === 'sleep' || bubbleOpen) return
  duty.sec += dtSec
  if (duty.sec < dutyEverySec()) return
  if (duty.fired >= DUTY_MAX_PER_DAY) { duty.sec = dutyEverySec(); return }   // 到顶就停住，别再攒
  duty.sec = 0
  duty.fired += 1
  fireDuty()
}

function fireDuty() {
  // 坐着就真的站起来伸一下；其它姿势也切到伸展，动作对得上这句话
  enterState('stretch', false)
  showSpeech(pick(pool('dutyRest')), '')
  sound.wake()
}

/** 每天 22 点的小结。forceHour 只给自检用，正常调用不传。 */
function maybeSummary(forceHour) {
  if (cfg.remind === false) return
  const hour = forceHour == null ? new Date().getHours() : forceHour
  if (hour !== 22) return
  const k = localDayKey()
  if (summaryDay === k) return
  if (bubbleOpen) return            // 面板开着别插嘴，下一分钟再看
  const s = lastSnapshot
  if (!s) return
  const spend = Number(s.todayUsage)
  if (!isFinite(spend)) return
  summaryDay = k
  try { localStorage.setItem('summaryDay', k) } catch { /* 忽略 */ }
  const budget = Number(s.dailyBudget) || 0
  const pct = budget > 0 ? Math.round((spend / budget) * 100) : 0
  const save = Number(s.peakSaving) || 0
  let line = tplText(pick(pool('summary')), { today: money(spend), pct })
  if (save > 0.005) line += '（峰时那部分挪到谷时能省 ' + money(save) + '）'
  showSpeech(line, pct > 100 ? 'warn' : '')
}

/** 每个姿势头顶的高度不一样：躺/趴的时候头在下面，胶囊得跟着降，否则飘在半空 */
const BAR_BOTTOM = { stand: 240, work: 240, stretch: 252, lift: 250, prone: 152, supine: 152, sleep: 152, crawl: 156 }

function shiftPct() {
  const { start, end } = shift
  if (!(end > start)) return null
  return Math.max(0, Math.min(100, ((Date.now() - start) / (end - start)) * 100))
}

/** 谷时那句「在干嘛」；还没有快照（不知道今天是工作日还是周末）时返回空 */
function restLabel() {
  const bar = (I18N[curLang] || I18N.zh).bar || I18N.zh.bar
  return (shift.valleyKind && bar[shift.valleyKind]) || ''
}

function paintWorkBar(force) {
  const bar = (I18N[curLang] || I18N.zh).bar || I18N.zh.bar
  const rest = !shift.peak
  if (force) {
    workBar.classList.toggle('rest', rest)
    barLabelCache = '__stale__'
    barPctCache = -2
  }
  let label
  let pct = null
  if (rest) {
    label = restLabel()
  } else {
    pct = shiftPct()
    // 最后十分钟换个说法，才有「熬到下班」的实感
    const left = shift.end - Date.now()
    label = left > 0 && left <= 10 * 60000 ? bar.ending : bar.work
  }
  // 不在「报时」的六秒窗口里就收起来；睡觉时也收（Zzz 已经在说同一件事）。
  // 还有一条：非高峰却被你按「常用动作」派去上班时，别在它头顶写「周末休息」——
  // 人明明坐在桌前，条子说它在休息，是自相矛盾。
  const showing = Date.now() < barShowUntil
  const deskAtValley = curState === 'work' && !shift.peak
  workBar.classList.toggle('hidden', !showing || curClipName === 'sleep' || !label || deskAtValley)
  if (!label) return
  if (label !== barLabelCache) {
    workLabel.textContent = label
    barLabelCache = label
  }
  const n = rest ? null : (pct == null ? -1 : Math.round(pct))
  if (n !== barPctCache) {
    workFill.style.width = (n == null ? 0 : Math.max(0, n)) + '%'
    workPct.textContent = n == null ? '' : (n < 0 ? '—' : n + '%')
    barPctCache = n
  }
}

/** 每个姿势头顶的高度不同，换帧时把胶囊挪过去（显隐统一交给 paintWorkBar） */
function syncWorkBarPos(clip) {
  const base = clip === 'walk' || clip === 'walk_l' ? 'stand' : clip
  workBar.style.bottom = (BAR_BOTTOM[base] || 240) + 'px'
}

/** 该不该上班：高峰时段（工作日 9-12 / 14-18，不含法定节假日）它就上班。
 *  这是「跟真实峰谷价咬合」的那条线——别的桌宠没有这个东西。
 *  例外：你把「常用动作」选成了上班，那是你下的指令，不看峰谷，随时坐下去。 */
function workUrge() {
  if (!artPoses.work) return 0
  if (favAction() === 'work') return 7
  // 你走开了：它不用「陪」谁，去趴着比坐在桌前更合理
  if (sysIdle >= AWAY_SEC) return 0
  // 你在敲键盘 → 它在旁边也坐下干活。
  // 这条跟高峰时段是两回事：以前只有峰时它才上班，所以周末和晚上永远看不到它工作；
  // 但它陪你加班这件事，本来就跟你花多少钱无关。
  if (sysIdle >= 0 && sysIdle < HERE_SEC) return 5
  return lastSnapshot && lastSnapshot.peak ? 7 : 0
}

/** 用户选的「常用动作」。auto / stand / crawl / prone / supine / sleep / stretch / work */
// 能当「常用动作」的姿势。注意它比 POSES 小：stretch / supine 这两个
// 动作本身还在（它自己想起来会伸懒腰、会躺平），只是不该被选成「一直做」——
// 伸懒腰只有 2 秒，选它等于每隔几秒抽一下；supine 和 prone 在屏幕上是同一个意思。
// 主进程存盘那边也有一份同样的白名单（FAV_LABELS），两处都挡，改一边漏一边就不会出事。
const FAV_OK = ['stand', 'crawl', 'prone', 'sleep', 'work', 'back']
function favAction() {
  const v = cfg && cfg.favAction
  return (v && FAV_OK.includes(v) && POSES[v]) ? v : 'auto'
}

/** 常用动作的权重：比别的动作高一档，大部分时候会挑中它，但不是每回都挑
 *  （真锁成单曲循环就成机器了，「经常」比「永远」耐看） */
const FAV_WEIGHT = 6

/**
 * 动静程度：一档管整体节奏。
 * 只调两个数——每个姿势停多久、爬行的权重——不「关掉某个动作」。
 * 关动作看起来像坏了（它突然不会爬了），调快慢才像性格。
 */
const TEMPER = {
  quiet:  { dwell: 1.55, crawl: 0.35 },
  normal: { dwell: 1,    crawl: 1 },
  lively: { dwell: 0.7,  crawl: 1.9 }
}
function temperOf() {
  const v = cfg && cfg.temper
  return TEMPER[v] ? v : 'normal'
}

/** 出下一个姿势时的候选表：高峰时段给站姿多开一个「去上班」的出口，
 *  再把「常用动作」抬一档权重 */
function nextOptions(state) {
  const b = BEHAVIOR[state]
  if (!b) return [['stand', 1]]
  let pairs = b.next.slice()          // slice：不能把偏好写回 BEHAVIOR 里
  // 动静程度：安静档少爬，活泼档多爬（其余动作不动，免得整体比例全乱）
  const tp = TEMPER[temperOf()]
  if (tp.crawl !== 1) pairs = pairs.map(([n, w]) => [n, n === 'crawl' ? w * tp.crawl : w])
  const urge = workUrge()
  if (urge > 0 && state === 'stand') pairs.push(['work', urge])
  // 闷久了会背过身去（不理你）。权重压得低：多数时候它还是愿意面对你，
  // 不然一整天对着个后脑勺就成了摆设。
  if (state === 'stand' && mood.bore > 12 && artPoses.back) pairs.push(['back', 2])
  // 你已经走了（键鼠静默超过 3 分半）：没人看的时候站着最没意义，
  // 给它一条「去趴着/睡」的路。权重不压到极端 —— 万一你只是看视频没动键鼠，
  // 它一直睡着也不像活的。
  if (state === 'stand' && sysIdle >= AWAY_SEC) pairs.push(['prone', 6], ['sleep', 3])
  const fav = favAction()
  if (fav !== 'auto' && fav !== state && POSES[fav]) {
    const i = pairs.findIndex(([n]) => n === fav)
    if (i >= 0) pairs[i] = [fav, Math.max(pairs[i][1], FAV_WEIGHT)]
    else pairs.push([fav, FAV_WEIGHT])
  }
  return pairs
}

// 换姿势时说的话已迁到 I18N.*.state（三套语言），这里不再单列

// ── 情绪 ────────────────────────────────────────────────
// 不是随机换一张脸，而是几个会累积、会自己衰减的量：
//   pet   亲密度：摸对了地方会涨，久了慢慢消
//   annoy 烦躁：摸太快、摸不该摸的地方会涨，约 4 秒消 1 点
//   bore  无聊：没人理会慢慢涨
// 情绪决定：说什么话、想不想动、被拎起来挣不挣扎。
const mood = { pet: 0, annoy: 0, bore: 0, pats: 0, lastPetAt: 0, liftedAt: 0, struggled: false }
let curMood = 'calm'

const MOOD_BORE_MAX = 22      // 无聊值的上限。以前没有上限：挂着不理会，它一分钟长 0.09，
                              // 挂一下午能到两百多，存档读回来还得靠 decayOffline 夹回 15 ——
                              // 同一个量在两个地方各夹一次，迟早对不上
function decayMood(dt) {
  mood.annoy = Math.max(0, mood.annoy - dt * 0.22)
  mood.pet = Math.max(0, mood.pet - dt * 0.05)
  const idleSec = (Date.now() - lastInteractAt) / 1000
  mood.bore += idleSec > 90 ? dt * 0.03 : -dt * 0.06
  // 每帧都夹：不管它是涨上来的、还是从旧存档读进来的，都按同一个上限收口
  mood.bore = Math.max(0, Math.min(MOOD_BORE_MAX, mood.bore))
}

function evalMood() {
  const h = new Date().getHours()
  let next = 'calm'
  if (mood.annoy >= 5) next = 'annoyed'
  else if (mood.pet >= 6) next = 'happy'
  else if (h >= 1 && h < 6) next = 'sleepy'
  else if (mood.bore >= 16) next = 'bored'
  if (next !== curMood) {
    const wasAnnoyed = curMood === 'annoyed'
    curMood = next
    // 从「不烦」变成「烦」的那一刻说一句，别每帧都念叨
    if (next === 'annoyed' && !wasAnnoyed && !bubbleOpen) say('annoyed')
  }
  return curMood
}

/** 摸一下的后果：记在情绪上，反应由调用方决定 */
function touchMood(zone) {
  const now = Date.now()
  const gap = now - mood.lastPetAt
  mood.lastPetAt = now
  if (zone === 'head') {
    mood.pet += gap < 700 ? 0.6 : 1.4      // 连着猛摸，收益递减
    mood.annoy = Math.max(0, mood.annoy - 1.2)
    // 摸头也是「照顾它」：从疲惫里拉回来一点（这就是养成闭环的雏形）
    fatigue.v = clamp01(fatigue.v - 0.08)
    fatigue.target = clamp01(fatigue.target - 0.08)
  } else if (zone === 'face') {
    mood.pet += 0.4
    mood.annoy += gap < 1200 ? 2.2 : 0.8
  } else if (zone === 'hand' || zone === 'foot') {
    mood.annoy += gap < 1500 ? 2.6 : 1.4
  } else {
    mood.pet += 0.5
  }
  saveMoodSoon()
}

// ── 亲密度等级（养成那条线）──────────────────────────────
// 摸头次数只增不减；每 15 下升一级，封顶 9 级。
// 它跟 mood.pet 不是一回事：pet 是「此刻多开心」，会随时间衰减；
// 这个是「你一共摸过它多少下」，睡一觉也不会归零 —— 那才是养成。
const PAT_PER_LEVEL = 15
const MAX_LEVEL = 9

function petLevel() {
  return Math.max(1, Math.min(MAX_LEVEL, 1 + Math.floor((mood.pats || 0) / PAT_PER_LEVEL)))
}

function refreshLevelTag() {
  if (!lvTag) return
  lvTag.textContent = mood.pats > 0 ? 'Lv.' + petLevel() : ''
  lvTag.title = '摸过 ' + (mood.pats || 0) + ' 下 · 每 ' + PAT_PER_LEVEL + ' 下升一级（最高 ' + MAX_LEVEL + '）'
  refreshDayTag()
}

/**
 * 「一起第 N 天」：从第一次运行那天算起，按自然日，当天就是第 1 天。
 * 用两个「当天零点」相减，不按 24 小时切 —— 昨天 23 点认识、今天 1 点打开，
 * 那也该算第 2 天，而不是「才过两小时」。
 */
function daysTogether() {
  const t = Number(cfg.metAt) || 0
  if (!t || !isFinite(t)) return 0
  const a = new Date(t); a.setHours(0, 0, 0, 0)
  const b = new Date(); b.setHours(0, 0, 0, 0)
  const n = Math.round((b.getTime() - a.getTime()) / 86400000) + 1
  return Math.max(1, n)
}

function refreshDayTag() {
  if (!dayTag) return
  const n = daysTogether()
  dayTag.textContent = n > 1 ? '第 ' + n + ' 天' : ''
  dayTag.title = n > 1
    ? '从 ' + new Date(Number(cfg.metAt)).toLocaleDateString('zh-CN') + ' 开始，一起第 ' + n + ' 天'
    : '今天第一次见面'
}

/** 摸到一下头：计数，顺便看有没有升级 */
function notePat() {
  const before = petLevel()
  mood.pats = (mood.pats || 0) + 1
  const after = petLevel()
  refreshLevelTag()
  if (after > before) {
    playAccent('joy')
    spawnHearts(9)
    spawnBubbles(6)
    sound.happy()
    showSpeech(tplText(pick(pool('levelUp')), { lv: after }), 'love')
  }
  saveMoodSoon()
}

/**
 * 关掉再打开还认得你。
 * 存档只存三个量 + 时间戳，读回来先按「离开多久」打折：
 *  - 亲密度半衰期 14 小时（睡一觉还在，出差三天就淡了）
 *  - 烦躁一小时就忘干净（没人会把昨晚的火记到今天）
 *  - 无聊反而会因为没人理而涨一点，但封顶 15，不至于一开机就先烦
 */
function decayOffline(saved) {
  const at = Number(saved && saved.at) || 0
  if (!at) return { pet: 0, annoy: 0, bore: 0 }
  const hours = Math.max(0, (Date.now() - at) / 3600000)
  const pet = Math.max(0, (Number(saved.pet) || 0)) * Math.pow(0.5, hours / 14)
  const bore = Math.min(15, Math.max(0, (Number(saved.bore) || 0) * 0.5 + Math.min(9, hours * 0.35)))
  return { pet, annoy: 0, bore }
}

async function loadMood() {
  if (!window.pet.getMood) return
  try {
    const saved = await window.pet.getMood()
    if (!saved) return
    const m = decayOffline(saved)
    mood.pet = m.pet
    mood.annoy = m.annoy
    mood.bore = m.bore
    // 摸头总数不衰减：等级是「你陪了它多久」，不是「它现在多高兴」
    mood.pats = Math.max(0, Math.floor(Number(saved.pats) || 0))
    refreshLevelTag()
    evalMood()
  } catch { /* 读不到就当第一次见 */ }
}

// 攒着存：主进程那边还有 3 秒防抖，这里 20 秒推一次足够
let moodSaveTimer = null
function saveMoodSoon() {
  if (moodSaveTimer || !window.pet.saveMood) return
  moodSaveTimer = setTimeout(() => {
    moodSaveTimer = null
    try {
      window.pet.saveMood({ pet: mood.pet, annoy: mood.annoy, bore: mood.bore, pats: mood.pats })
    } catch { /* 忽略 */ }
  }, 2000)
}

/** 情绪影响「想不想动」：烦了就不爱搭理，无聊了就多爬 */
function moodBiasedNext(name) {  if (curMood === 'annoyed') {
    if (name === 'crawl' && Math.random() < 0.6) return 'prone'
    if (name === 'stretch' && Math.random() < 0.5) return 'prone'
  } else if (curMood === 'bored') {
    if (name === 'prone' && Math.random() < 0.45) return 'crawl'
  } else if (curMood === 'sleepy') {
    if (name === 'crawl' && Math.random() < 0.5) return 'prone'
  }
  return name
}

/**
 * 疲惫层：只由「真实工作量」驱动，余额一概不参与。
 * 四个输入全来自账本快照，所以它是可解释的——累了就是因为今天真的忙：
 *   ① 今日花费 / 日预算   ② 高峰在岗累计时长
 *   ③ 今日对话轮数       ④ 最近 20 分钟内刚干完活
 */
const FATIGUE_WINDOW_MS = 75 * 1000      // 两个疲惫动作之间至少隔这么久
const fatigue = { v: 0, target: 0, dutySec: 0, dayKey: '', lastNudgeAt: 0 }

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x)

function fatigueTargetOf(d) {
  if (!d) return 0
  const budget = Number(d.dailyBudget) || 0
  const spend = budget > 0 && typeof d.todayUsage === 'number' ? clamp01(d.todayUsage / budget) : 0
  const duty = clamp01(fatigue.dutySec / (3 * 3600))
  const work = clamp01((Number(d.turnCount) || 0) / 25)
  let warm = 0
  if (d.lastTurn && d.lastTurn.at) {
    const mins = (Date.now() - Number(d.lastTurn.at)) / 60000
    if (isFinite(mins) && mins >= 0) warm = mins < 20 ? clamp01(1 - mins / 20) : 0
  }
  return clamp01(0.40 * spend + 0.25 * duty + 0.20 * work + 0.15 * warm)
}

/** 每帧推进：在岗时长累计 + 向目标值缓动（25 秒时间常数，变化看得见但不突跳） */
function stepFatigue(dt) {
  const k = lastSnapshot && lastSnapshot.day ? String(lastSnapshot.day) : ''
  if (k && k !== fatigue.dayKey) {
    if (fatigue.dayKey) fatigue.dutySec = 0     // 换天清零
    fatigue.dayKey = k
  }
  if (lastSnapshot && lastSnapshot.peak) fatigue.dutySec += dt
  fatigue.target = fatigueTargetOf(lastSnapshot)
  fatigue.v += (fatigue.target - fatigue.v) * Math.min(1, dt / 25)
  fatigue.v = clamp01(fatigue.v)
}

/** 累了就不爱动，但「爬」是主要互动，压得比情绪层轻 */
function fatigueBiasedNext(name) {
  const f = fatigue.v
  if (f < 0.45) return name
  if (name === 'stretch') return Math.random() < 0.6 ? 'prone' : name
  if (name === 'crawl' && Math.random() < (f - 0.35) * 0.9) return 'prone'
  if (f > 0.82 && name !== 'sleep' && Math.random() < 0.45) return 'sleep'
  return name
}

let curState = null
let stateTimer = null
let clock = 0
let ph1 = Math.random() * 6.28
let ph2 = Math.random() * 6.28
let ph3 = Math.random() * 6.28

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
    if (quietMode) return                       // 安静模式：到点也不许自己换姿势
    // 面板开着、或者刚被摸过，就先安分待着，别在你看数据的时候满地爬
    if (bubbleOpen || Date.now() - lastInteractAt < 2500) { scheduleNext(); return }
    // 专注模式：不主动换姿势、不走动。正在走的那一趟先停下站好
    if (focusOn()) {
      if (walking || curState === 'crawl') { stopWalking(); enterState('stand', false) }
      scheduleNext()
      return
    }
    let next = weightedNext(nextOptions(curState))
    // 铁律：余额高低一律不影响它怎么动。动作库、走动频率、互动反应都只看「心情」，
    // 跟钱包无关——没钱是主人的事，不该让它变成一块石头。
    // （旧逻辑在这里按 lowBalanceWarn 把 stretch 改成 prone，已移除）
    // 情绪层再压一道：烦了不爱动，无聊了就想爬
    next = moodBiasedNext(next)
    // 疲惫层再压一道：今天真的忙，它就多趴多睡（纯由工作量驱动，跟余额无关）
    next = fatigueBiasedNext(next)
    // 在屏幕上走太远会跑出视野，隔一段时间自己走回来
    enterState(next, true)
  }, (lo + Math.random() * (hi - lo)) * 1000 * TEMPER[temperOf()].dwell)
}

/** 开始走动：置 walking，同时记下「这趟走动的租约什么时候到期」 */
function beginWalk(dir, ms) {
  const dur = Math.max(600, Number(ms) || 2000)
  walkStarts++                      // 只给自检看：这一趟是「真的起步了」还是被闸拦下了
  walking = true
  // 主进程到点会发 walk-end；兜底再宽 1.2 秒，只有「通知根本没来」时才会用到
  walkDeadline = Date.now() + dur + 1200
  try { window.pet.walk(dir, dur) } catch { /* 忽略 */ }
}

/** 停止走动：状态和租约一起清。notify=false 用于「主进程已经说完」的回调里，避免回声 */
function stopWalking(notify) {
  walking = false
  walkDeadline = 0
  if (notify !== false) { try { window.pet.walkStop() } catch { /* 忽略 */ } }
}

/** 切换姿势。带过渡、带音效、带一句理由 */
function enterState(name, withLine) {
  if (!POSES[name]) return
  const from = curState
  curState = name
  setPose(name)

  // 预备动作：倒下去之前先「蹲」一下，站起来之前先「撑」一下。
  // 少了这一下，姿势切换就是瞬间插值，看着才僵（Shimeji 的过场帧也是这个作用）。
  if (from && from !== name) {
    if (name === 'prone' || name === 'supine' || name === 'sleep') { V.sink += 12; V.sqY -= 1.0 }
    else if (name === 'stand') { V.sink -= 7 }
  }

  // 爬行 = 真的让窗口在桌面上挪，不是原地抖；走得更远一点，用户才看得见
  if (name === 'crawl') {
    let dir = Math.random() < 0.5 ? -1 : 1
    // 刚从「扶边探头」下来：朝屏幕里侧走。
    // 不这样的话它贴着边站完又有一半概率往边上走，立刻再撞、再探头 —— 像卡在边上了。
    if (from === 'peek') dir = peekSide === 'right' ? -1 : 1
    crawlDir = dir
    // 走动时长要盖住整个 crawl 停留期（7~12 秒），否则走一半就停下「站着爬」，
    // 看起来像卡住了 —— 这也是之前「没看到它爬」的一半原因。
    walking = false
    walkDeadline = 0
    if (cfg.roam !== false && !bubbleOpen && (!focusOn() || walkForceOnce)) beginWalk(dir, 7200 + Math.random() * 4200)
    sound.crawl()
  } else if (from === 'crawl') {
    stopWalking()
  }

  // 上班 = 坐在桌前不挪窝。走动中直接坐下会「坐着滑走」，必须先停窗
  if (name === 'work' && walking) {
    stopWalking()
  }

  if (name === 'prone' || name === 'supine' || name === 'sleep') sound.plop()
  else if (name === 'stand' && from && from !== 'stand') { sound.wake(); playAccent('wake') }

  if (name === 'sleep') startZzz()
  else stopZzz()

  if (withLine && from !== name && cfg.say) {
    lastSayAt = 0                     // 换姿势的理由不该被 8 秒节流吞掉
    const lines = (pool('state') || {})[name] || (pool('state') || {}).stand || []
    if (lines.length) showSpeech(fill(pick(lines)))
  }
  scheduleNext()
}

/** 把目标姿势写进弹簧目标；真正的 transform 由每帧的 tick 计算 */
function setPose(name) {
  const p = basePose(name)
  T.lean = p.lean
  T.sink = p.sink
  T.sqX = p.sqX
  T.sqY = p.sqY
  T.bend = p.bend
  T.shiftX = p.shiftX
  // 姿势同时决定用哪一组帧（stretch 这类没有独立帧的，setClip 会回落 stand）
  setClip(name)
  whaleSlide.classList.toggle('crawl', name === 'crawl')
  shadow.className = name === 'stand' ? '' : name
  whaleWrap.classList.toggle('asleep', name === 'sleep')
  // 头顶胶囊常驻：峰时写班次进度，谷时写「休息中」，所以这里只调位置不改显隐
  syncWorkBarPos(name)
  paintWorkBar(true)
  if (zzz) zzz.classList.toggle('low', isArtPose('sleep'))
}

// ── Zzz ─────────────────────────────────────────────────
let zzzTimer = null
function startZzz() {
  stopZzz()
  const spawn = () => {
    if (curState !== 'sleep') return
    const z = document.createElement('span')
    z.className = 'z'
    z.textContent = Math.random() < 0.5 ? 'z' : 'Z'
    z.style.fontSize = 10 + Math.random() * 7 + 'px'
    z.style.left = Math.random() * 16 + 'px'
    z.style.animationDuration = 2.4 + Math.random() * 1.2 + 's'
    zzz.appendChild(z)
    setTimeout(() => z.remove(), 3800)
  }
  spawn()
  zzzTimer = setInterval(spawn, 1050)
}
function stopZzz() {
  if (zzzTimer) { clearInterval(zzzTimer); zzzTimer = null }
  setTimeout(() => { if (curState !== 'sleep') zzz.innerHTML = '' }, 600)
}

// ── 一次性动作：参数时间轴（有预备、有跟随、有回弹）──────
const ACCENTS = ['squish', 'hop', 'spin', 'sway', 'roll', 'wake', 'joy', 'glance', 'tiptoe', 'scratch', 'yawn', 'rubEyes']
const ACCENT_MS = { squish: 340, hop: 620, spin: 900, sway: 1200, roll: 1100, wake: 520, joy: 1100, glance: 1500, tiptoe: 980, scratch: 1700, yawn: 1900, rubEyes: 2100 }

const easeInOut = (p) => (p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2)

/**
 * 每个动作只描述「某一刻身体该是什么样」，交给弹簧去追，
 * 所以同一个动作在不同姿势下都不会打架（趴着被逗也会在趴的基础上抖）。
 */
const ACCENT_FN = {
  // 被戳一下：先缩，再弹回来
  squish: (p) => {
    const s = Math.sin(p * Math.PI)
    return { sqY: 1 - 0.22 * s, sqX: 1 + 0.13 * s, sink: 3 * s }
  },
  // 跳：蹲（预备）→ 抛物线（腾空）→ 落地压扁（跟随）
  hop: (p) => {
    if (p < 0.20) { const k = p / 0.20; return { sqY: 1 - 0.12 * k, sink: 4 * k } }
    if (p < 0.74) {
      const k = (p - 0.20) / 0.54
      const h = Math.sin(k * Math.PI)
      return { sink: -30 * h, sqY: 1 + 0.06 * h, sqX: 1 - 0.04 * h }
    }
    const k = (p - 0.74) / 0.26
    return { sqY: 1 - 0.14 * (1 - k), sink: 6 * (1 - k) }
  },
  // 连着蹦两下，第二下矮一点（越蹦越开心）
  joy: (p) => {
    const bump = (a, b, h) => {
      if (p < a || p > b) return 0
      return Math.sin(((p - a) / (b - a)) * Math.PI) * h
    }
    const air = bump(0.05, 0.45, 30) + bump(0.48, 0.92, 18)
    const crouch = bump(0, 0.05, 4) + bump(0.45, 0.48, 4)
    return { sink: -air + crouch, sqY: 1 + air * 0.0022, sqX: 1 - air * 0.0012, lean: Math.sin(p * 9) * 2 }
  },
  // 转一圈（绕自己竖轴转身，不是像指针那样在平面里绕）
  spin: (p) => {
    let e
    if (p < 0.14) e = -0.06 * (p / 0.14)                        // 反向蓄力
    else if (p < 0.84) e = -0.06 + 1.06 * easeInOut((p - 0.14) / 0.7)
    else e = 1 - 0.05 * ((p - 0.84) / 0.16)                     // 落定回收
    const air = Math.sin(Math.max(0, Math.min(1, (p - 0.1) / 0.68)) * Math.PI)
    return {
      ry: 360 * e, sink: -11 * air, sqY: 1 + 0.05 * air, sqX: 1 - 0.03 * air,
      lean: 2.5 * Math.sin(p * Math.PI * 2), shiftX: 3 * Math.sin(p * Math.PI)
    }
  },
  // 摇晃：像重心没站稳
  sway: (p) => ({ lean: 8 * Math.sin(p * Math.PI * 2.3) * (1 - p * 0.5), shiftX: 4 * Math.sin(p * Math.PI * 2.3) }),
  // 张望：左右各看一次，像在找你人在哪
  glance: (p) => {
    const a = Math.sin(p * Math.PI * 2 - Math.PI / 2) * Math.sin(p * Math.PI)
    return { ry: 17 * a, lean: 1.6 * a, shiftX: 1.8 * a }
  },
  // 踮脚：脚跟抬起来落回去，连做三下（站着发呆时的下意识小动作）
  tiptoe: (p) => {
    const bump = (a, b, h) => (p < a || p > b ? 0 : Math.sin(((p - a) / (b - a)) * Math.PI) * h)
    const up = bump(0.04, 0.30, 7) + bump(0.34, 0.60, 7) + bump(0.64, 0.90, 7)
    return { sink: -up, sqY: 1 + up * 0.006, sqX: 1 - up * 0.003 }
  },
  // 挠头：偏头 + 小幅发抖，像在算这个月还剩多少钱
  scratch: (p) => {
    const s = Math.sin(p * Math.PI)
    return {
      lean: 6.5 * s + Math.sin(p * Math.PI * 7) * 1.7 * s,
      ry: 9 * s, shiftX: -2.2 * s, sink: 1.4 * s
    }
  },
  // 打哈欠：先吸一口气把身子撑起来、头往后仰，再一口气塌回去（收尾带回弹）
  yawn: (p) => {
    const up = p < 0.42 ? easeInOut(p / 0.42) : 1 - easeInOut(Math.min(1, (p - 0.42) / 0.58))
    const tremble = Math.sin(p * Math.PI * 11) * 0.9 * up
    return {
      sink: -6 * up, sqY: 1 + 0.055 * up, sqX: 1 - 0.03 * up,
      rx: -6.5 * up, lean: tremble, ry: 2.2 * up
    }
  },
  // 揉眼睛：像打瞌睡一样点三下头，身子跟着往下缩，手在脸侧蹭（用横摆代替）
  rubEyes: (p) => {
    const s = Math.sin(p * Math.PI)
    const nod = Math.sin(p * Math.PI * 6)
    return {
      rx: 7 * s + 3.2 * nod * s,
      sink: 2.4 * s, sqY: 1 - 0.035 * s, sqX: 1 + 0.02 * s,
      shiftX: 1.3 * Math.sin(p * Math.PI * 3) * s, lean: 1.4 * s
    }
  },
  // 打滚：改成「跳起来翻一个跟头」。
  // 原来是绕脚底原地匀速 360°——那一圈像钟表指针，而且转到一半人整个钻进桌面里，
  // 所以看着「很人机」。现在：蹲一下蓄力 → 弹起来 → 空中翻 → 落地压一下。
  roll: (p) => {
    const ant = p < 0.14 ? p / 0.14 : 0                          // 起跳前的蹲
    const ap = p < 0.14 ? 0 : (p < 0.84 ? (p - 0.14) / 0.7 : 1)
    const air = Math.sin(ap * Math.PI)                           // 腾空弧线
    const rec = p > 0.84 ? (p - 0.84) / 0.16 : 0                 // 落地余震
    // 转速集中在腾空段，起跳和落地是稳的
    const rp = Math.max(0, Math.min(1, (p - 0.16) / 0.6))
    const deg = -360 * easeInOut(rp)
    // 立绘一转，外接矩形就变宽变高 —— 不缩就会被画布边缘切掉半边身子。
    // 按当前角度算出「刚好放得下」的缩放比，正好等于翻跟头时要收腿。
    const th = Math.abs(deg) * Math.PI / 180
    const c = Math.abs(Math.cos(th))
    const sn = Math.abs(Math.sin(th))
    // 立绘一转，外接矩形就变宽变高 —— 不缩就会被画布边缘削掉头发和裙角。
    // 这里按「真正有颜色的那部分」算刚好放得下的缩放比，正好等于翻跟头时要收腿。
    const ink = sprite ? inkSize(sprite) : null
    const iw = ink ? ink.w : (spriteW || canvas.width)
    const ih = ink ? ink.h : (spriteH || canvas.height)
    const cw = canvas.width || 1
    const ch = canvas.height || 1
    const need = Math.max((iw * c + ih * sn) / cw, (iw * sn + ih * c) / ch) * 1.03
    const fit = need > 1 ? 1 / need : 1
    return {
      spin: deg,
      sink: -air * 46 + ant * 5 + rec * 2,                       // 抬够高，翻转时才不会切进桌面
      sqY: (1 - 0.08 * ant + 0.02 * air - 0.09 * rec) * fit,
      sqX: (1 + 0.06 * ant - 0.02 * air + 0.07 * rec) * fit,
      shiftX: 10 * Math.sin(Math.PI * p),
      lean: -5 * air
    }
  },
  // 醒：抖一下精神
  wake: (p) => { const s = Math.sin(p * Math.PI); return { sqY: 1 + 0.12 * s, sink: -5 * s, lean: 4 * s } }
}

let action = null
let lastAccent = { name: '', at: 0 }   // 最近一次小动作，自检判「单击有没有反应」用
function playAccent(name, ms) {
  const fn = ACCENT_FN[name]
  if (!fn) return
  // 记一笔「刚才做了什么」：class 只保留「当前这一个动作」，
  // 所以光看 class 判不出「这一下到底有没有反应」，单独留时间戳给自检用
  lastAccent = { name, at: performance.now() }
  // 类名只作为「正在做什么」的标记（自检与调试用），视觉由 ACCENT_FN 驱动
  canvas.classList.remove(...ACCENTS)
  void canvas.offsetWidth
  canvas.classList.add(name)

  action = { name, t0: performance.now(), dur: ms || ACCENT_MS[name] || 420, fn }
  const dur = action.dur
  setTimeout(() => canvas.classList.remove(name), dur)

  if (name === 'squish') sound.click()
  else if (name === 'hop' || name === 'joy') { sound.tone(520, 0.09, 'sine', 0.035); sound.tone(760, 0.1, 'sine', 0.028, 0.07) }
  else if (name === 'spin') sound.sweep(420, 980, 0.42, 0.032)
  else if (name === 'sway') sound.tone(620, 0.12, 'sine', 0.026)
  else if (name === 'roll') sound.roll()
}

// ── 每帧：算目标 → 弹簧 → 写 transform → 重绘画布 ───────
let lastFrameT = 0
let drawAcc = 0
let barAcc = 0
const DRAW_MS = 1000 / 32          // 画布 32fps 足够，省 CPU

function stepSpring(dt, key) {
  const s = SPRING[key]
  const a = s.k * (T[key] - P[key]) - s.c * V[key]
  V[key] += a * dt
  P[key] += V[key] * dt
  // 贴到目标就归零，避免长时间微抖
  if (Math.abs(T[key] - P[key]) < 0.002 && Math.abs(V[key]) < 0.02) { P[key] = T[key]; V[key] = 0 }
}

/**
 * 姿态安全阀：弹簧是纯数值系统，一次 NaN 或者一串冲量叠加，
 * 就能把 sqY 推到 0 附近 —— 屏幕上看就是「压成一扁、一坨、一片」，
 * 而且因为它贴着 0 抖动，看起来像永久卡住。
 * 每帧积分完都夹一次：宁可少一点物理感，也不能让它变成一张纸。
 */
const POSE_LIMIT = {
  sqX: [0.55, 1.65],
  sqY: [0.60, 1.50],
  sink: [-130, 70],
  lean: [-130, 130],
  bend: [-60, 60],
  shiftX: [-46, 46]
}
let poseClampCount = 0
/** 目标值里混进 NaN 的话，弹簧会把它一直放大下去（P 永远回不来）。先修目标。 */
function sanitizeTargets() {
  for (const k in SPRING) {
    if (!isFinite(T[k])) {
      T[k] = isFinite(P[k]) ? P[k] : ((k === 'sqX' || k === 'sqY') ? 1 : 0)
      poseClampCount++
    }
  }
}
function safePose() {
  for (const k in POSE_LIMIT) {
    const lim = POSE_LIMIT[k]
    // NaN 会写进 transform 字符串，浏览器直接判定整串非法 → 保留上一帧的姿势，
    // 于是画面就停在「被压扁的那一下」，再也不动。先救回有限值。
    if (!isFinite(P[k])) { P[k] = isFinite(T[k]) ? T[k] : lim[1]; V[k] = 0 }
    if (!isFinite(V[k])) V[k] = 0
    if (P[k] < lim[0]) { P[k] = lim[0]; if (V[k] < 0) V[k] = 0; poseClampCount++ }
    else if (P[k] > lim[1]) { P[k] = lim[1]; if (V[k] > 0) V[k] = 0; poseClampCount++ }
    if (V[k] > 6) V[k] = 6
    else if (V[k] < -6) V[k] = -6
  }
}

/** 写进 transform 前兜一层：NaN / Infinity 一律替换成安全值 */
const fin = (v, d) => (isFinite(v) ? v : d)

let frameErrors = 0
function tick(now) {
  requestAnimationFrame(tick)
  // 一帧里抛出异常的话，后面的姿势写入会被整段跳过，画面就冻在最后一帧的形变上。
  // 包一层，坏一帧也别把整只宠物冻成一张纸。
  try { frameStep(now) } catch (e) {
    if (frameErrors < 5) { frameErrors++; console.error('帧循环异常:', e && e.stack || e) }
  }
}

function frameStep(now) {
  let dt = (now - lastFrameT) / 1000
  lastFrameT = now
  if (!isFinite(dt) || dt <= 0) dt = 0.016
  dt = Math.min(dt, 0.05)
  clock += dt
  // 班次进度自己按墙上时间走：每 250ms 刷一次就够（快照可能十几秒才来一次，
  // 光等快照的话条子会一顿一顿地跳）
  barAcc += dt
  if (barAcc >= 0.25) {
    barAcc = 0
    tickHourReport()
    paintWorkBar(false)
    // 按固定步长累计在岗时间（不是 dt 累加）：机器卡一下也不至于把「坐了一小时」算错
    stepDuty(0.25)
    // 专注时间到了要说一声，否则它会突然开始走动，看着像「刚才卡住了」
    if (focusOn()) {
      focusSeen = true
    } else if (focusSeen) {
      focusSeen = false
      if (cfg.say !== false) showSpeech('专注结束，我可以动啦', '')
    }
  }

  // 情绪慢慢淡下去，顺便决定这会儿是什么心情
  decayMood(dt)
  evalMood()

  // ① 基准目标 = 当前姿势（真帧姿势用中性参数，别把画好的姿势再压一遍）
  const base = basePose(curState)
  T.lean = base.lean
  T.sink = base.sink
  T.sqX = base.sqX
  T.sqY = base.sqY
  T.bend = base.bend
  T.shiftX = base.shiftX
  T.spin = 0

  // 扶边探头：身子往屏幕外倾一点、脚底下往外挪一点 ——
  // 它手扶着的那条边就是屏幕边，探出去才像在往下看。
  if (curState === 'peek' && !action) {
    const out = peekSide === 'left' ? -1 : 1
    // 「探头探脑」：两秒半一个来回，往外探一点、收回来一点。
    // 一动不动地侧身站着跟走路帧定格没区别，看起来像卡住了 —— 有节奏才像在看外面。
    const probe = Math.sin(clock * 2.5) * 0.5 + 0.5
    T.lean += out * (8.5 + probe * 4)
    T.shiftX += out * (3.5 + probe * 2)
    T.bend += out * 2.5
    T.sink -= probe * 1.2
  }

  // ② 环境层：呼吸 + 重心转移。三条不同周期的正弦叠加，永不正正好重复
  const asleep = curState === 'sleep'
  const rate = asleep ? 0.42 : 1.0
  const breathe = Math.sin(clock * 1.12 * rate + ph1) * 0.62 + Math.sin(clock * 0.47 * rate + ph2) * 0.38
  const swayLow = Math.sin(clock * 0.29 + ph3) * 0.6 + Math.sin(clock * 0.11 + ph1) * 0.4

  T.sqY += breathe * (asleep ? 0.022 : 0.014)
  T.sqX -= breathe * (asleep ? 0.010 : 0.007)
  T.sink += Math.sin(clock * 1.12 * rate + ph1) * (asleep ? 1.2 : 1.8)
  const art = isArtPose(curState)
  if (art) {
    // 真帧姿势：形状已经是画出来的，这里只加一层很轻的呼吸/起伏，
    // 再加任何倾斜或弯曲，都会让「趴着的人」看起来像被掰歪的纸片。
    T.sqY += breathe * 0.008
    T.sink += Math.sin(clock * 1.12 * rate + ph1) * 0.8
    if (curState === 'crawl') {
      // 两步一颠，频率跟帧切换对齐：看着才像迈腿，不像在地上滑
      const hz = ((skinMeta && skinMeta.fps) || 6) / 2
      T.sink -= Math.abs(Math.sin(clock * Math.PI * hz)) * 1.5
      T.lean += Math.sin(clock * Math.PI * hz) * 1.1
    }
  } else if (curState === 'stand') {
    T.lean += swayLow * 1.35
    T.shiftX += swayLow * 2.2
    T.bend += swayLow * 0.9
  } else if (curState === 'crawl') {
    T.lean += Math.sin(clock * 4.2) * 1.6
    T.sink += Math.abs(Math.sin(clock * 4.2)) * -1.4
  } else {
    T.lean += swayLow * 0.5
    T.bend += swayLow * 1.1
  }

  // ②' 提起 / 放下：拎着的时候被拉长、离地，随水平速度摆荡；松手自由落下
  {
    // 只按住没拖动时微微离地（被捏住），真拖起来才抬到 13px
    // 有悬空帧的皮套可以抬得更高：脚本来就画成垂着的，悬空 17px 才看得出离地
    const artLift = !!(skinClips.lift && artPoses.lift)
    const targetLift = (dragging || liftHold) ? (artLift ? 17 : 13) : (lifting ? 5 : 0)
    // 抬起快、落地有重力：下落时给一个额外加速度，才像「放下去」而不是慢慢飘回去
    const k = lifting ? 190 : 150
    const c = lifting ? 18 : 15
    liftV += (k * (targetLift - liftY) - c * liftV) * dt
    if (!lifting) liftV += 520 * dt          // 重力
    liftY += liftV * dt
    if (liftY < 0) { liftY = 0; if (liftV < 0) liftV = 0 }
    if (liftY > 22) { liftY = 22; liftV = 0 }

    dragVX *= 0.86                            // 速度衰减，摆动才会自己收回中线
    if (lifting) {
      // 被拎着悬空太久会挣扎：先抗议一句，然后开始乱蹬、越挣越烦
      if (liftY > 7) {
        if (!mood.liftedAt) mood.liftedAt = Date.now()
        const held = Date.now() - mood.liftedAt
        if (held > 1100 && !mood.struggled) {
          mood.struggled = true
          mood.annoy += 3
          spawnBubbles(5)
          showSpeech(fill(pick(pool('struggle'))), 'warn')
        }
        if (held > 1100) {
          dragVX += (Math.random() - 0.5) * 2.4
          V.lean += (Math.random() - 0.5) * 1.8
        }
      }
      T.sink -= liftY                        // 抬起来 → 向上（canvas 里 y 向下）
      if (!artLift) {
        // 没有悬空帧才靠拉伸假装「被拎住」；有帧就别二次变形
        T.sqY += 0.055 * (liftY / 13)
        T.sqX -= 0.032 * (liftY / 13)
      }
      T.lean += Math.max(-11, Math.min(11, -dragVX * 0.85))   // 往哪甩就往哪荡
      T.bend += Math.max(-10, Math.min(10, dragVX * 0.5))
      T.shiftX += Math.max(-7, Math.min(7, -dragVX * 0.5))
    } else if (liftY > 0.2) {
      T.sink -= liftY
      if (!artLift) {
        T.sqY += 0.05 * (liftY / 13)
        T.sqX -= 0.03 * (liftY / 13)
      }
    } else {
      // 落地了：挣扎状态清空，下次被拎重新计
      mood.liftedAt = 0
      mood.struggled = false
    }
  }

  // ③ 一次性动作覆盖
  let spinTarget = 0
  let rySpin = 0
  if (action) {
    const p = (now - action.t0) / action.dur
    if (p >= 1) {
      action = null
    } else {
      const patch = action.fn(Math.max(0, Math.min(1, p)))
      for (const k in patch) {
        if (k === 'spin') spinTarget += patch[k]          // 转多少就是多少，不交给弹簧
        else if (k === 'ry') rySpin += patch[k]           // 绕竖轴：同样直连，弹簧追角度会回弹倒转
        else if (k === 'shiftX') T[k] += patch[k]
        else if (k === 'sqX' || k === 'sqY') T[k] = base[k] * patch[k]
        else T[k] = base[k] + patch[k]
      }
    }
  }

  // 上班时的打字律动：手腕在敲，身体跟着一点点起伏。
  // 幅度压在 1px 以内（大了就像发抖）；有一次性动作时让路，别跟它抢。
  if (curState === 'work' && !action && artPoses.work) {
    const beat = Math.sin(clock * Math.PI * 2 * 2.4)
    const base = basePose('work')
    T.sink = base.sink + beat * 0.9
    T.lean = base.lean + beat * 0.35
  }

  // 飞在空中：身体顺着飞出去的方向倾（不是翻转 —— 翻转交给「俯视帧」演）
  if (flying) T.lean += throwTilt
  // 摊在地上那一下：横向摊开一点，才像「被摔平了」而不是自觉趴下
  if (splatUntil > Date.now()) { T.sqX += 0.14; T.sqY -= 0.12 }

  // ④ 弹簧
  sanitizeTargets()
  for (const k in SPRING) stepSpring(dt, k)
  safePose()                              // 夹住形变范围，杜绝「压成一张纸」
  // 旋转走直连：弹簧追角度会在结束时「回弹倒转」，看起来像被弹回去
  P.spin = spinTarget
  // 疲惫值每帧缓动（在岗累计 + 向目标收敛），只影响它想不想动，不影响功能
  stepFatigue(dt)

  // ④' 走动 ↔ 停住 时换帧组（侧身走路 ↔ 原地爬）。
  //     放在这里每帧校正，是因为 enterState 里先 setPose 再改 walking，
  //     单靠那一次 setClip 会用到上一帧的旧值。
  // 帧组要跟着「走到哪边 / 有没有被拎起来」实时换，不能只在 enterState 时算一次
  // 同时做走动租约的兜底：超时还没收到 walk-end（面板展开时主进程会直接拒绝
  // walkStart，通知就永远不会来），就地收回站姿，别让它一直侧着身僵在那儿。
  {
    if (walking && walkDeadline && Date.now() > walkDeadline) stopWalking()
    const want = throwClip() || clipForState(curState)
    if (want !== curClipName && skinClips[want]) setClip(want)
  }

  // ⑤ 写姿势层：顺序是「先压、再转、最后落到地面上的位移」
  const s = P
  // 朝向必须「瞬时」切过去。
  // 原来是把 dirX 从 1 缓动到 -1，中途必然经过 0 —— 横向缩放归零时角色被压成
  // 一条竖线，这就是「走动时变成一个纸片」的直接原因。改成瞬切 + 一次蹬地压缩，
  // 把突兀感变成「转身」这个动作本身。
  // 用画好的「朝左」帧时不能再翻转 —— 翻了就变成朝右，还会把明暗一起翻过去。
  // 只有靠翻转凑方向的老皮套（没有 walk_l）才用 -1。
  const usingLeftArt = curClipName === 'walk_l'
  const wantDir = (curState === 'crawl' && !usingLeftArt) ? crawlDir : 1
  if (wantDir !== dirX) {
    const turn = wantDir - dirX          // 本次要转多少（±2）
    dirX = wantDir
    V.sqY -= 0.9 * Math.abs(turn) / 2    // 蹬地：纵向压一下
    V.sqX += 0.7 * Math.abs(turn) / 2    // 横向鼓一下
    V.sink += 3.4                        // 重心落下去
    V.lean -= wantDir * 3.0              // 顺着转身方向甩一点
  }

  // 体积感：走动时身体随每一步轻微左右侧转（频率跟切帧对齐）。
  // 单张正面立绘也会有一点点「转身」的厚度，不再像一张纸在桌面上平移。
  let ryTarget = 0
  let rxTarget = 0
  if (curState === 'crawl') {
    const hz = ((skinMeta && skinMeta.fps) || 6) / 2
    const phase = clock * Math.PI * hz
    ryTarget = Math.sin(phase) * 5.5
    rxTarget = -2.2 + Math.cos(phase * 2) * 0.9
  }
  // 视线跟随：转身去看鼠标。立绘只有一张正面图，能动的只有整体的偏转 +
  // 侧身帧，但配上「越近转得越多、太远慢慢回正」已经很像在看着你了。
  {
    let tx = 0, ty = 0
    if (cursorPt && !action && !dragging) {
      const c = petCenter()
      const dx = cursorPt.x - c.x
      const dy = cursorPt.y - c.y
      const d = Math.hypot(dx, dy) || 1
      // 离得越近越"看得清"；整屏之外就淡掉，免得它脑袋一直在乱转
      const near = Math.max(0, Math.min(1, (620 - d) / 420))
      tx = (dx / d) * near
      ty = (dy / d) * near
    }
    gazeX += (tx - gazeX) * Math.min(1, dt * 5)
    gazeY += (ty - gazeY) * Math.min(1, dt * 5)
    if (curState !== 'sleep') {
      ryTarget += gazeX * 14
      rxTarget += -gazeY * 5.5
    }
  }
  P.ry += (ryTarget - P.ry) * Math.min(1, dt * 9)
  P.rx += (rxTarget - P.rx) * Math.min(1, dt * 9)

  // 翻跟头的时候转动中心要挪到腰上：绕脚底转会把上半身甩进桌面里
  const originY = (action && action.name === 'roll') ? '50% 58%' : '50% 100%'
  if (whalePose.style.transformOrigin !== originY) whalePose.style.transformOrigin = originY

  whalePose.style.transform =
    'translate3d(' + fin(s.shiftX, 0).toFixed(2) + 'px,' + fin(s.sink, 0).toFixed(2) + 'px,0)' +
    ' rotate(' + fin(s.lean + s.spin, 0).toFixed(2) + 'deg)' +
    ' rotateY(' + fin(s.ry + rySpin, 0).toFixed(2) + 'deg)' +
    ' rotateX(' + fin(s.rx, 0).toFixed(2) + 'deg)' +
    ' scale(' + fin(s.sqX * dirX, 1).toFixed(4) + ',' + fin(s.sqY, 1).toFixed(4) + ')'

  // 影子跟着身体一起变；被拎起来时离地，影子要缩小、变淡
  const spread = Math.max(0.55, Math.min(1.9, s.sqX / Math.max(0.5, s.sqY)))
  const air = flying ? 1 : Math.min(1, liftY / 13)           // 0=踩地 1=完全离地
  shadow.style.opacity = String(Math.max(0.12, Math.min(0.95, 0.85 / spread * 0.9 * (1 - air * 0.55))))
  shadow.style.transform =
    'translateX(' + (s.shiftX * 0.5).toFixed(1) + 'px)' +
    ' scale(' + (spread * (1 - air * 0.32)).toFixed(3) + ',' + (1 - air * 0.25).toFixed(3) + ')'

  // ⑤' 序列帧推进：多帧皮套按 fps 切帧，切完立刻重画（不等下一次降频重绘）
  //     单帧皮套在这里什么都不做，形状完全交给下面的分段变形。
  {
    const frames = skinClips[curClipName]
    if (frames && frames.length > 1) {
      clipT += dt
      const step = 1 / (skinMeta && skinMeta.fps ? skinMeta.fps : 8)
      if (clipT >= step) {
        clipT = clipT % step
        clipFrame = (clipFrame + 1) % frames.length
        if (useSprite(curClipName, clipFrame, true)) {
          BEND_V = s.bend * 2.2
          BREATH_V = breathe * (curScale * (window.devicePixelRatio || 1)) * (asleep ? 1.0 : 1.4)
          renderBody(BEND_V, BREATH_V)
        }
      }
    }
    // 被拎起来时，皮套要是有专门的提起帧就换过去
    const forced = throwClip()
    if (forced) { if (curClipName !== forced) setClip(forced) }
    else if (lifting) setClip('lift')
    else if (curClipName === 'lift' || curClipName === 'top') setClip(curState)
  }

  // ⑥ 画布形变（降频绘制：姿势参数变化很慢，没必要每帧重画整张身子）
  drawAcc += dt * 1000
  if (drawAcc >= DRAW_MS) {
    drawAcc = 0
    BEND_V = s.bend * 2.2
    BREATH_V = breathe * (curScale * (window.devicePixelRatio || 1)) * (asleep ? 1.0 : 1.4)
    renderBody(BEND_V, BREATH_V)
  }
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
/**
 * 「今天 / 昨天 / 11-27」。
 * 上一轮如果不是今天，必须把日期写出来 —— 否则它和「今日已用 ¥0.00」并排放着，
 * 会被读成「今天花了这 7 分钱」，两行数字自己打自己。
 */
function relDay(ts) {
  const n = Number(ts)
  if (!n) return ''
  const d = new Date(n)
  const now = new Date()
  const dayStart = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((dayStart(now) - dayStart(d)) / 86400000)
  if (diff <= 0) return '今天'
  if (diff === 1) return '昨天'
  const p = (v) => String(v).padStart(2, '0')
  const sameYear = d.getFullYear() === now.getFullYear()
  return (sameYear ? '' : d.getFullYear() + '-') + p(d.getMonth() + 1) + '-' + p(d.getDate())
}

function render(data) {
  /**
   * 上一家的快照晚到了就别画。切档时两边在赛跑：新档的数据要发网络请求（WB 档尤其慢），
   * 旧档那条快照可能后到 —— 一画就把「积分」顶回「¥ 余额」，看起来像切失败了。
   * 主进程给每条快照都盖了 profile 章，认不上的直接丢。
   */
  if (data && data.profile && cfg && cfg.activeProfile && data.profile !== cfg.activeProfile) return
  lastSnapshot = data

  // WorkBuddy 那一档显示的是「积分」，不是钱，也不该拿 DeepSeek 的余额顶上去
  const isCredit = data.unit === 'credit'

  const lowBalance = typeof data.balance === 'number' &&
    typeof data.lowBalanceWarn === 'number' &&
    data.balance <= data.lowBalanceWarn

  // 气泡里的大数字
  elBalance.textContent = isCredit
    ? (typeof data.balance === 'number' ? String(Math.round(data.balance)) : '—')
    : money(data.balance)
  elBalance.classList.toggle('danger', lowBalance)
  // 刻意不给角色加任何「没钱就变灰/变小」的状态类：
  // 余额只影响它嘴上说什么，动作库、速度、互动反应一律照常。
  lblBalance.textContent = isCredit ? '积分' : '余额'
  chipCoin.textContent = isCredit ? '分' : '¥'

  // 胶囊上那个小数字：不点开也能瞄一眼
  chipBalance.textContent = isCredit
    ? (typeof data.balance === 'number' ? String(Math.round(data.balance)) : '—')
    : money(data.balance)
  chipBalance.classList.toggle('danger', lowBalance)
  chip.classList.toggle('low', lowBalance)

  // 积分模式下：峰谷价、当日消耗、预算、倒计时都不适用，直接收起来，
  // 别留一堆「¥0.00」误导人
  elToday.textContent = isCredit ? '—' : money(data.todayUsage)
  elToday.closest('.bubble-row').style.display = isCredit ? 'none' : ''
  elCountdown.closest('.bubble-row').style.display = isCredit ? 'none' : ''
  elLastTurn.closest('.bubble-row').style.display = isCredit ? 'none' : ''
  elPeriod.style.display = isCredit ? 'none' : ''

  const overBudget = !isCredit && typeof data.todayUsage === 'number' &&
    typeof data.dailyBudget === 'number' &&
    data.dailyBudget > 0 &&
    data.todayUsage >= data.dailyBudget
  elToday.classList.toggle('danger', overBudget)

  // 预算进度
  if (!isCredit && typeof data.dailyBudget === 'number' && data.dailyBudget > 0 &&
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

  // 头顶胶囊：峰时写这一班的进度，谷时写它现在在干嘛（午休/下班/周末）
  {
    shift.peak = !!data.peak
    shift.start = Number(data.shiftStart) || 0
    shift.end = Number(data.shiftEnd) || 0
    shift.valleyKind = data.valleyKind || null
    paintWorkBar(true)
    // 谷时它不该坐在桌前：万一上个数据点时还在上班，这里立刻收掉。
    //
    // 但「该不该上班」只有 workUrge() 那一处算得准（峰时 / 你手选的上班 /
    // 你在敲键盘陪办公，三条都在里面）。以前这里只认 peak，于是：
    //   谷时你正忙着 → workUrge 让它坐下陪你 → 这句立刻把它踢回站姿
    //   → 屏幕上站着，嘴里还在说「你在忙，我也干活」，桌子压根没机会留下。
    // 所以收不收，交给 workUrge 判：它说不用上班才收。
    if (curState === 'work' && workUrge() === 0) enterState('stand', false)
  }

  // 上一轮消耗：金额 + token 量，这是建立成本直觉最有用的一条
  if (!isCredit && data.lastTurn) {
    const when = relDay(data.lastTurn.at)
    elLastTurn.textContent = money4(data.lastTurn.cost)
    elLastTurnTokens.textContent = (when ? when + ' · ' : '') +
      humanTokens(data.lastTurn.tokens) + ' tok · ' + data.lastTurn.model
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

  // 读不到官方数的那几档（WB 积分 / 自定义 Agent）露出「手填」这一行
  const showManual = !!data.manualEditable && data.source !== 'account'
  wbRow.classList.toggle('hidden', !showManual)
  manualLabel.textContent = isCredit ? '积分' : '数值'
  if (showManual && document.activeElement !== wbCredits) {
    wbCredits.value = typeof data.balance === 'number'
      ? (isCredit ? String(Math.round(data.balance)) : String(data.balance))
      : ''
  }

  // 不是 DSH 登录态、也还没填 key → 露出 Key 输入行（别人拿到程序的第一道坎）。
  // 用户自己点了「填 Key」时用 keyForce 顶住，别让下一次数据刷新把它又藏回去。
  const needKey = data.profileKind === 'dsh' && !data.hasApiKey && data.source !== 'account'
  keyRow.classList.toggle('hidden', !(needKey || keyForce))
  refreshAiUi()

  let tip = ''
  let tipWarn = false
  if (data.error) {
    tip = data.error
    tipWarn = isCredit || data.profileKind === 'custom'
  } else if (needKey && !data.directError) {
    tip = '没读到 DSH 登录态 —— 填个自己的 DeepSeek API Key 就能看余额'
    tipWarn = true
  } else if (data.directError && data.source !== 'account' && data.source !== 'api') {
    tip = data.directError + (data.hasApiKey ? '，显示的是本地账本旧数' : '，填个 API Key 或先登录 DSH')
    tipWarn = true
  } else if (data.apiError) {
    tip = data.apiError + '（已退回读本地账本）'
    tipWarn = true
  } else if (isCredit && data.source === 'manual') {
    tip = 'WorkBuddy 没开放余额接口，这里是你手填的积分'
  } else if (lowBalance) {
    tip = isCredit
      ? '积分只剩 ' + Math.round(data.balance) + ' 了'
      : '余额只剩 ' + money(data.balance) + '，跑重活前先充点'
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
  const isCredit = data.unit === 'credit'
  parts.push(
    isCredit
      ? (data.source === 'account' ? 'WorkBuddy 直连' : data.source === 'manual' ? '手动填写' : '无数据')
      : data.source === 'account' ? '平台直连'
        : data.source === 'api' ? 'API key'
          : data.source === 'ledger' ? '本地账本'
            : '无数据'
  )
  if (!isCredit && data.source === 'account' && typeof data.toppedUp === 'number' && typeof data.granted === 'number') {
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
  // 积分模式下没有「按模型花费 / 逐轮流水 / 近 7 天」这些东西，别拿空图表糊弄
  if (data.unit === 'credit') {
    elDetailTurns.textContent = ''
    elModelList.innerHTML = ''
    const note = document.createElement('div')
    note.className = 'empty-note'
    note.textContent = data.source === 'account'
      ? 'WorkBuddy 积分已直连读到。明细（按模型、逐轮）需要 WorkBuddy 的用量接口，目前没开放。'
      : 'WorkBuddy 没有开放积分查询接口，这一档的积分是你在面板里手填的。\n想看成体系的用量明细，切回 DSH。'
    note.style.whiteSpace = 'pre-line'
    elModelList.appendChild(note)
    elEventList.innerHTML = ''
    elWeek.innerHTML = ''
    if (peakNote) peakNote.classList.add('hidden')
    elDetailFoot.textContent = footerText(data)
    return
  }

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

  // 峰时溢价：账本里每条都带 ts，按它反推当时是峰还是谷。
  // 峰价正好是谷价的两倍，所以「挪到谷时」能省的就是它的一半 —— 算出来的，不是估的。
  if (peakNote) {
    const peakCost = Number(data.peakCost) || 0
    if (peakCost > 0.0005) {
      peakNote.textContent = '今天有 ' + money(peakCost) + ' 花在高峰时段 —— 同样用量放到谷时只要一半，能省 ' + money(peakCost / 2)
      peakNote.classList.remove('hidden')
    } else {
      peakNote.classList.add('hidden')
    }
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
const KIND_LABEL = { dsh: 'DSH 账本', wb: 'WB 积分', custom: '手填' }

/** 当前连的那个 Agent。配置坏掉时退回列表第一个，不让界面空掉 */
function activeProfileOf() {
  const list = Array.isArray(cfg.profiles) ? cfg.profiles : []
  return list.find((p) => p.id === cfg.activeProfile) || list[0] || null
}

function renderAgentList() {
  const list = Array.isArray(cfg.profiles) ? cfg.profiles : []
  const cur = activeProfileOf()
  agentList.innerHTML = ''
  for (const p of list) {
    const row = document.createElement('div')
    row.className = 'agent-item' + (cur && p.id === cur.id ? ' on' : '')
    row.dataset.id = p.id
    row.innerHTML = '<i class="agent-dot"></i><span class="agent-name"></span>' +
      '<span class="agent-kind"></span><button class="agent-edit" data-edit="1">改</button>'
    // 名字是用户自己填的，用 textContent 落，别拼进 innerHTML
    row.querySelector('.agent-name').textContent = p.name
    row.querySelector('.agent-kind').textContent = KIND_LABEL[p.kind] || '手填'
    agentList.appendChild(row)
  }
}

function syncAgentUI() {
  renderAgentList()
  const p = activeProfileOf()
  const kind = p ? p.kind : 'dsh'
  btnOpen.textContent = '打开 ' + (p ? p.name : 'DSH')

  // 模型和推理只对 DSH 有效：别的 Agent 的配置我们读不到，灰掉别让人白点
  const dshOnly = kind === 'dsh'
  selModel.disabled = !dshOnly
  btnModelEdit.disabled = !dshOnly
  ;[...segEffort.children].forEach((b) => { b.disabled = !dshOnly })
  dshHint.className = 'hint'
  dshHint.style.color = ''
  dshHint.textContent = dshOnly
    ? ''
    : kind === 'wb'
      ? 'WorkBuddy 的模型在它自己的界面里选'
      : '自定义 Agent 读不到配置，余额靠手填'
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

// 点列表：切换 / 点「改」进编辑
agentList.addEventListener('click', async (e) => {
  const row = e.target.closest('.agent-item')
  if (!row) return
  const id = row.dataset.id
  if (e.target.closest('[data-edit]')) { openAgentEditor(id); return }
  if (id === cfg.activeProfile) return
  await window.pet.activateProfile(id)
  cfg = await window.pet.getConfig()
  syncAgentUI()
  sound.click()
  // 立刻换成那一家的数：不能切了 WorkBuddy 还挂着 DeepSeek 的余额
  const fresh = await window.pet.refreshData()
  render(fresh)
  resumeIdle()
})

// ── Agent 编辑弹层 ──────────────────────────────────────
let editingProfileId = null

function openAgentEditor(id) {
  pauseIdle()
  const p = id ? (cfg.profiles || []).find((x) => x.id === id) : null
  editingProfileId = p ? p.id : null
  agentName.value = p ? p.name : ''
  agentExe.value = p ? p.exe : ''
  const kind = p ? p.kind : 'custom'
  ;[...segKind.children].forEach((b) => b.classList.toggle('on', b.dataset.kind === kind))
  agentDelete.classList.toggle('hidden', !p)
  agentEditor.classList.remove('hidden')
  // 默认浮到气泡上方整块显示（压在气泡下半截上会露出半行「模型」，像界面坏了）；
  // 屏幕装不下时退回压在气泡上 —— 宁可挡住，也不能让卡片顶边跑出屏幕。
  const bubbleH = bubble.classList.contains('hidden') ? 0 : bubble.offsetHeight
  const above = 272 + bubbleH + 6
  const fits = (above + agentEditor.offsetHeight) * curScale + 24 < (window.screen.availHeight || 900)
  agentEditor.style.bottom = (fits ? above : 272) + 'px'
  agentName.focus()
  agentName.select()
  relayout()                     // 编辑卡比气泡高，窗口要立刻长，否则顶边被切掉
}

function closeAgentEditor() {
  agentEditor.classList.add('hidden')
  editingProfileId = null
  resumeIdle()
  relayout()
}

async function afterProfilesChanged() {
  cfg = await window.pet.getConfig()
  syncAgentUI()
  const fresh = await window.pet.refreshData()
  render(fresh)
}

segKind.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-kind]')
  if (!b) return
  ;[...segKind.children].forEach((x) => x.classList.toggle('on', x === b))
  sound.click()
})

document.getElementById('agentPick').addEventListener('click', async () => {
  const r = await window.pet.pickExe()
  if (r && r.ok) agentExe.value = r.path
})

document.getElementById('agentOk').addEventListener('click', async () => {
  const name = agentName.value.trim()
  if (!name) { flashHint('给它起个名字', true); return }
  const on = [...segKind.children].find((b) => b.classList.contains('on'))
  const r = await window.pet.saveProfile({
    id: editingProfileId,
    name,
    exe: agentExe.value.trim(),
    kind: on ? on.dataset.kind : 'custom'
  })
  if (!r.ok) { flashHint('没存上：' + (r.error || '未知原因'), true); return }
  closeAgentEditor()
  await afterProfilesChanged()
  flashHint('已保存，现在连的是「' + name + '」')
})

document.getElementById('agentCancel').addEventListener('click', closeAgentEditor)

agentDelete.addEventListener('click', async () => {
  if (!editingProfileId) return
  const r = await window.pet.removeProfile(editingProfileId)
  if (!r.ok) { flashHint('删不掉：' + (r.error || ''), true); return }
  closeAgentEditor()
  await afterProfilesChanged()
  flashHint('已删掉')
})

btnAddAgent.addEventListener('click', () => openAgentEditor(null))

;[agentName, agentExe].forEach((el) => el.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); document.getElementById('agentOk').click() }
  if (e.key === 'Escape') closeAgentEditor()
}))

// 手填数值：存到当前那个 Agent 身上，多个 WorkBuddy 档可以各填各的
document.getElementById('wbCreditsOk').addEventListener('click', async () => {
  const p = activeProfileOf()
  if (!p) return
  const raw = wbCredits.value.trim()
  const n = raw === '' ? null : Number(raw)
  if (raw !== '' && (!isFinite(n) || n < 0)) { flashHint('要填个非负数字', true); return }
  const r = await window.pet.setProfileManual(p.id, n)
  if (!r.ok) { flashHint('没存上：' + (r.error || ''), true); return }
  const fresh = await window.pet.refreshData()
  render(fresh)
  flashHint(n === null ? '已清空' : '已记住 ' + Math.round(n))
  resumeIdle()
})

// 填自己的 DeepSeek API Key：没有 DSH 登录态的人靠这个读余额
async function saveApiKey() {
  const v = apiKeyInput.value.trim()
  if (v && !/^sk-[A-Za-z0-9_-]{10,}$/.test(v)) {
    flashHint('这不像 DeepSeek 的 Key（应以 sk- 开头）', true)
    return
  }
  cfg = await window.pet.setConfig({ apiKey: v })
  apiKeyInput.value = ''
  keyForce = false
  refreshAiUi()
  const fresh = await window.pet.refreshData()
  render(fresh)
  sound.click()
  showSpeech(v ? '记下了，我去查余额' : '已经清掉了')
  resumeIdle()
}
document.getElementById('apiKeyOk').addEventListener('click', saveApiKey)
apiKeyInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); saveApiKey() }
})

// ── 智能入口（填 Key / 让它说话）─────────────────────────
// 以前这一行只在「没登录 DSH」时才出现，结果想开模型的人根本找不到；
// 现在常驻一行，点「填 Key」才展开输入框，不展开时只占一行高度。
let keyForce = false
// 主进程那边「最后一次为什么没成功」的缓存。摊在面板上，
// 不然你只会看到「它不说话」，不知道是 Key 错了、还是接口地址写错了。
let aiStateCache = null

function isOfficialBase(base) {
  try { return new URL(base).host === 'api.deepseek.com' } catch { return false }
}

function refreshAiUi() {
  if (!aiBadge) return
  const on = !!cfg.ai
  aiBadge.textContent = on ? '开 · 每句花钱' : '关 · 不花钱'
  aiBadge.classList.toggle('on', on)
  btnAi.textContent = on ? '停掉' : '让它说话'
  btnAi.classList.toggle('solid', on)
  if (aiModelInput && !aiModelInput.value) aiModelInput.value = cfg.aiModel || ''
  if (aiBaseInput && !aiBaseInput.value) aiBaseInput.value = cfg.aiBaseUrl || ''
  if (aiHint) {
    let t
    if (cfg.apiKey) {
      const model = cfg.aiModel || 'deepseek-chat'
      const base = cfg.aiBaseUrl || 'https://api.deepseek.com'
      t = 'Key 已存 · ' + model + ' · ' + (isOfficialBase(base) ? '官方接口' : '自定接口（不按官方价估钱）')
        + '。开了以后台词按余额 / 时段 / 心情现编，每天上限 ' + (cfg.aiDailyLimit || 200)
        + ' 句。点「试一下」当场验证通不通。'
    } else {
      t = '还没填 Key。填了之后可以开「让它说话」，也能直连查余额（不必登录 DSH）。'
    }
    if (cfg.apiKey && aiStateCache && aiStateCache.lastError) {
      t += ' 上次没成功：' + String(aiStateCache.lastError.msg || '').slice(0, 60)
    }
    aiHint.textContent = t
  }
}

async function pullAiState() {
  try { aiStateCache = await window.pet.aiState() } catch { /* 读不到就当没有 */ }
  refreshAiUi()
}

function openAiBox() {
  keyForce = true
  aiBox.classList.remove('hidden')
  keyRow.classList.remove('hidden')
  if (chatRow) chatRow.classList.remove('hidden')
  if (aiModelRow) aiModelRow.classList.remove('hidden')
  if (aiBaseRow) aiBaseRow.classList.remove('hidden')
  if (aiTestRow) aiTestRow.classList.remove('hidden')
  refreshAiUi()
  pullAiState()
  relayout()
  try { apiKeyInput.focus() } catch { /* 忽略 */ }
}

document.getElementById('btnAiKey').addEventListener('click', () => {
  // 再点一次收起：不展开的时候这一块一行高度都不占
  if (!aiBox.classList.contains('hidden') && keyForce) {
    keyForce = false
    aiBox.classList.add('hidden')
    if (aiTestOut) { aiTestOut.textContent = ''; aiTestOut.className = 'sub' }
    relayout()
    return
  }
  openAiBox()
  sound.click()
})

/** 模型名 / 接口地址：存完当场生效，下一句话就走新地方 */
async function saveAiField(patch, okText) {
  try {
    cfg = await window.pet.setConfig(patch)
    refreshAiUi()
    relayout()
    sound.click()
    showSpeech(okText)
  } catch { showSpeech('没存上，再试一次') }
}

const aiModelOk = document.getElementById('aiModelOk')
if (aiModelOk) aiModelOk.addEventListener('click', () => saveAiField({ aiModel: aiModelInput.value }, '换了个脑子'))
const aiBaseOk = document.getElementById('aiBaseOk')
if (aiBaseOk) aiBaseOk.addEventListener('click', () => saveAiField({ aiBaseUrl: aiBaseInput.value }, '记住这个接口了'))
;[aiModelInput, aiBaseInput].forEach((inp) => {
  if (!inp) return
  inp.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    const isModel = inp === aiModelInput
    saveAiField(isModel ? { aiModel: inp.value } : { aiBaseUrl: inp.value }, isModel ? '换了个脑子' : '记住这个接口了')
  })
})

// 「试一下」：真发一次最小请求（十几个 token），当场把结果写在这行右边
const btnAiTest = document.getElementById('aiTest')
if (btnAiTest) btnAiTest.addEventListener('click', async () => {
  if (!aiTestOut) return
  if (!cfg.apiKey) {
    aiTestOut.textContent = '先填 Key'
    aiTestOut.className = 'sub bad'
    showSpeech('还没填 Key，试不了')
    return
  }
  aiTestOut.textContent = '试…'
  aiTestOut.className = 'sub'
  btnAiTest.disabled = true
  let r
  try { r = await window.pet.aiTest() } catch (e) { r = { ok: false, error: String(e && e.message || e) } }
  btnAiTest.disabled = false
  if (r && r.ok) {
    aiTestOut.textContent = '通 · ' + (r.ms / 1000).toFixed(1) + ' 秒 · ' + (r.tokens || 0) + ' token'
    aiTestOut.className = 'sub good'
    showSpeech('通了，我能说话了')
  } else {
    const msg = String((r && r.error) || '未知原因')
    aiTestOut.textContent = '没通：' + msg.slice(0, 34)
    aiTestOut.className = 'sub bad'
    showSpeech(msg === 'no-key' ? '没有 Key，试不了' : '没通，你看看 Key 或接口地址')
  }
  pullAiState()
  relayout()
})

// ── 跟它说句话 ─────────────────────────────────────────
// 它说的话写在这一行下面，不走台词气泡：面板开着的时候气泡是不显示的，
// 走气泡等于你说一句它答一句你都看不见。
function chatErrText(r) {
  const e = String((r && r.error) || '未知原因')
  if (e === 'no-key') return '先填 API Key'
  if (e === 'empty') return '它没说出话来，再说一次'
  if (e === 'too-soon') return '别急，一句一句来'
  if (e === 'limit') return '今天聊够了，明天再聊'
  return e.slice(0, 46)
}

function openChat() {
  if (!bubbleOpen) setBubble(true)
  openAiBox()
  setTimeout(() => { try { chatInput.focus() } catch { /* 忽略 */ } }, 140)
  relayout()
}

async function sendChat() {
  if (!chatOut) return
  const text = String((chatInput && chatInput.value) || '').trim()
  chatOut.classList.remove('hidden')
  if (!text) {
    chatOut.textContent = '先打一句再发'
    chatOut.className = 'hint bad'
    return
  }
  if (!cfg.apiKey) {
    chatOut.textContent = '还没填 API Key，它听不见'
    chatOut.className = 'hint bad'
    openAiBox()
    return
  }
  if (chatSend && chatSend.disabled) return
  if (chatSend) chatSend.disabled = true
  chatOut.textContent = '它正在想…'
  chatOut.className = 'hint'
  relayout()
  let r
  try { r = await window.pet.aiChat({ text, ctx: aiCtx('chat') }) } catch (e) { r = { ok: false, error: String(e && e.message || e) } }
  if (chatSend) chatSend.disabled = false
  if (r && r.ok) {
    chatOut.textContent = '它：' + r.text
    chatOut.className = 'hint'
    if (chatInput) chatInput.value = ''
    sound.click()
  } else {
    chatOut.textContent = '没成：' + chatErrText(r)
    chatOut.className = 'hint bad'
  }
  pullAiState()
  relayout()
}

if (btnChat) btnChat.addEventListener('click', () => {
  if (!cfg.apiKey) {
    openAiBox()
    aiHint.textContent = '要先填一个 API Key 才能对话（每句都会花钱）。'
    try { apiKeyInput.focus() } catch { /* 忽略 */ }
    return
  }
  openChat()
  sound.click()
})
if (chatSend) chatSend.addEventListener('click', sendChat)
if (chatInput) {
  chatInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    sendChat()
  })
}

btnAi.addEventListener('click', async () => {
  if (!cfg.ai && !cfg.apiKey) {
    openAiBox()
    aiHint.textContent = '要先填一个 API Key 才能开（每句台词是一次调用，会花钱）。'
    return
  }
  try {
    cfg = await window.pet.setConfig({ ai: !cfg.ai })
    refreshAiUi()
    pullAiState()
    relayout()
    sound.click()
    showSpeech(cfg.ai ? '好，我开始自己组织语言' : '成，我闭嘴，回到本地台词')
  } catch { /* 存不上就保持原样，不假装开了 */ }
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
  modelEditor.style.bottom = (272 + bubbleH + 6) + 'px'
  relayout()
}

function closeModelEditor() {
  modelEditor.classList.add('hidden')
  if (selModel.value === '__custom') selModel.value = dsh.model || selModel.options[0].value
  resumeIdle()
  relayout()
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
  const p = activeProfileOf()
  window.pet.openAgent(p ? p.id : 'dsh')
})

btnDetail.addEventListener('click', openDetail)
btnDetailBack.addEventListener('click', closeDetail)

// ── 鼠标穿透：只有角色、胶囊、面板区域接收点击 ──────────
let lastIgnore = null
let hitAt = 0
let hitCache = false
/**
 * 角色区域的像素级命中：趴着/躺着的帧只有下半部分是实体，
 * 如果整块 174x240 都算可点，就会出现「点它头上方的空气也能把它拎起来」。
 * 取画布 1x1 像素的 alpha 判定，32ms 节流一次（读回 GPU 有成本）。
 */
/**
 * 命中哪个部位。坐标按角色包围盒归一化，跟素材分辨率无关。
 * 皮套可以在 skin.json 的 touch 里自定义矩形（[x, y, w, h]，都是 0~1），
 * 没配就按人形比例猜：头顶 / 脸 / 手（两侧）/ 脚 / 身体。
 */
function hitZone(x, y) {
  const r = whaleWrap.getBoundingClientRect()
  if (!r.width || !r.height) return 'body'
  const nx = (x - r.left) / r.width
  const ny = (y - r.top) / r.height
  const t = skinMeta && skinMeta.touch
  if (t && typeof t === 'object') {
    for (const [name, box] of Object.entries(t)) {
      if (!Array.isArray(box) || box.length < 4) continue
      if (nx >= box[0] && nx <= box[0] + box[2] && ny >= box[1] && ny <= box[1] + box[3]) return name
    }
  }
  // 没配 touch（或没点中配置框）：按姿势给一套人形估计
  // 趴/躺/睡的时候整团都贴地，上下比例不能套站姿，一律当身体
  if (curState !== 'stand' && curState !== 'stretch') return 'body'
  if (ny < 0.30) return 'head'
  if (ny < 0.47) return 'face'
  if (ny > 0.87) return 'foot'
  if (nx < 0.30 || nx > 0.70) return 'hand'
  return 'body'
}

function hitsSprite(x, y) {
  const now = performance.now()
  if (now - hitAt < 32) return hitCache
  hitAt = now
  hitCache = false
  const r = canvas.getBoundingClientRect()
  if (!r.width || !r.height) return false
  if (x < r.left || x > r.right || y < r.top || y > r.bottom) return true   // 让 bbox 判定接管
  const sx = Math.max(0, Math.min(canvas.width - 1, Math.floor((x - r.left) / r.width * canvas.width)))
  const sy = Math.max(0, Math.min(canvas.height - 1, Math.floor((y - r.top) / r.height * canvas.height)))
  try {
    hitCache = ctx.getImageData(sx, sy, 1, 1).data[3] > 20
  } catch {
    hitCache = true
  }
  return hitCache
}

function syncHitTest(e) {
  // 拖拽 / 按住期间一律不切穿透：窗口正跟着光标跑，命中检测必然判错，
  // 一判错就穿透，一穿透就收不到 mouseup —— 那就是「放也放不下」的根源
  if (dragging || pressing) return
  const el = document.elementFromPoint(e.clientX, e.clientY)
  const onWhale = !!(el && el.closest('#whaleWrap')) && hitsSprite(e.clientX, e.clientY)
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
  if (dragging || pressing) return
  if (lastIgnore !== true) {
    lastIgnore = true
    window.pet.setIgnoreMouse(true)
  }
})

// ── 视差：鼠标靠近时身体轻微朝光标倾，像在看你 ──────────
let tiltRAF = 0
/**
 * 鼠标靠近时它不是只歪一下，而是「侧过身来看你」。
 * 眼睛是画在图上的动不了，但身体转一点、重心偏一点，人就觉得它在看你。
 * 只在光标进到窗口附近才算，走远了立刻归位（不然会一直歪着像坏了）。
 */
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
    // 越近转得越多；烦躁的时候故意别过头去（负数 = 反方向）
    const bias = curMood === 'annoyed' ? -0.45 : 1
    // 上班时眼睛该盯着屏幕，只在余光里瞥你一下 —— 幅度收到四成
    const busy = curState === 'work' ? 0.42 : 1
    const rot = Math.max(-3.4, Math.min(3.4, dx * 0.012 * bias * busy))
    const shift = Math.max(-3, Math.min(3, dx * 0.01 * busy))
    const ry = Math.max(-9, Math.min(9, dx * 0.035 * bias * busy))
    canvas.style.transform =
      'rotate(' + rot.toFixed(2) + 'deg) translateX(' + shift.toFixed(1) + 'px)' +
      ' rotateY(' + ry.toFixed(2) + 'deg)'
  })
}

// ── 展开 / 收起 ─────────────────────────────────────────
let openedAt = 0        // 上次展开的时刻：窗口变高会先抖一次 blur，别被它立刻收回去

function setBubble(open) {
  if (open === bubbleOpen) {
    // 状态没变也要把主进程同步一次：主进程的 expanded 决定「允许不允许自己走动」，
    // 两边一旦不同步，角色就再也不会在桌面上爬了（而且很难查）。
    window.pet.setExpanded(open)
    return
  }
  bubbleOpen = open
  chip.classList.toggle('open', open)
  if (open) {
    openedAt = Date.now()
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
window.pet.onCollapse(() => {
  // 刚展开的 400ms 内不认 collapse：窗口撑高的瞬间 Windows 会先报一次失焦，
  // 认了就会「点开又立刻收起」，看起来像点了没反应
  if (Date.now() - openedAt < 400) return
  setBubble(false)
})

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!agentEditor.classList.contains('hidden')) closeAgentEditor()
    else if (!modelEditor.classList.contains('hidden')) closeModelEditor()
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
let pressAt = 0

// 拖拽心跳：按住不动时没有 mousemove，全靠这里续命，
// 主进程才不会把「提着不动」误判成「松手了」。只在拖拽期间跑。
setInterval(() => { if (dragging) window.pet.dragBeat() }, 150)

// 兜底自愈：mouseup 一旦丢了（光标抬在窗口外、被系统截走），
// 「按住」状态会残留，角色会一直黏在光标上、还会挡住桌面点击。
// 拖拽超过 15 秒、或只是按住超过 2.5 秒没抬起，就主动复位。
setInterval(() => {
  const held = Date.now() - pressAt
  if (dragging && held > 15000) finishDrag(true)
  else if (pressing && !dragging && held > 2500) finishDrag(true)
}, 1200)

whaleWrap.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return
  pressing = true
  dragging = false
  lifting = true            // 一按下去就被「捏住」，脚离地一点
  // 半空中被抓住：飞行动画立刻交还给「拎着」，别一边飞一边被拎
  flying = false
  splatUntil = 0
  throwTilt = 0
  holdFired = false
  pressAt = Date.now()
  startX = e.screenX
  startY = e.screenY
  lastX = e.screenX

  const zone = hitZone(e.clientX, e.clientY)
  const wasSleeping = curState === 'sleep'

  clearTimeout(holdTimer)
  // 摸一下睡着的它：直接叫醒，别按着不放
  if (wasSleeping && !bubbleOpen) {
    holdTimer = setTimeout(() => { if (pressing && !dragging) wakeUp(true) }, 60)
    return
  }

  // 每个部位反应不同。短按就能触发的那几个（脸/手/脚）先记情绪，
  // 因为「被捏脸」的烦躁应该从按下去那一刻开始算，不该等松手。
  touchMood(zone)

  const react = (fn, delay) => {
    holdTimer = setTimeout(() => {
      if (!pressing || dragging) return
      holdFired = true
      fn()
    }, delay)
  }

  if (zone === 'head') {
    // 摸头 = 最正向的互动。但「每次反应都一样」最出戏，所以分三级：
    // 1~2 下 → 轻轻晃 + 少量爱心；连着摸到 3 下 → 开心得蹦两下；
    // 摸太多或已经烦了 → 摆手躲开（还会去看你的手在哪）。
    react(() => {
      const now = Date.now()
      notePat()                     // 摸到就算一下：亲密度只跟「摸过多少」有关
      patStreak = now - lastPatAt < 2600 ? patStreak + 1 : 1
      lastPatAt = now
      if (curMood === 'annoyed' || patStreak >= 5) {
        playAccent('sway')
        spawnBubbles(4)
        showSpeech(fill(pick(pool('annoyed'))), 'warn')
        return
      }
      if (patStreak >= 3) {
        playAccent('joy')
        spawnHearts(7)
        spawnBubbles(8)
        sound.happy()
        say('pat')
        return
      }
      playAccent('sway')
      spawnHearts(3)
      spawnBubbles(5)
      sound.happy()
      say('pat')
    }, 650)
  } else if (zone === 'face') {
    // 捏脸：脸会红一下，嘴上抗议
    react(() => {
      playAccent('squish')
      spawnBubbles(4)
      showSpeech(fill(pick(pool('patFace'))), 'love')
    }, 400)
  } else if (zone === 'hand') {
    // 抓手：把手甩开（往点不到的那一侧甩）；已经烦了就直接躲开
    react(() => {
      playAccent('sway')
      if (curMood === 'annoyed' && dodgeAway(e.clientX)) {
        showSpeech(fill(pick(pool('annoyed'))), 'warn')
        return
      }
      const r0 = whaleWrap.getBoundingClientRect()
      V.shiftX += (e.clientX < r0.left + r0.width / 2 ? -1 : 1) * 6
      showSpeech(fill(pick(pool('patHand'))), 'warn')
    }, 400)
  } else if (zone === 'foot') {
    // 戳脚：缩腿，最痒；烦了同样会挪开
    react(() => {
      if (curMood === 'annoyed' && dodgeAway(e.clientX)) {
        showSpeech(fill(pick(pool('annoyed'))), 'warn')
        return
      }
      playAccent('hop')
      showSpeech(fill(pick(pool('patFoot'))), 'love')
      sound.crawl()
    }, 380)
  } else {
    // 按住身体 0.9 秒 → 让它趴下；再按一次它会自己站起来
    react(() => {
      if (curState === 'stand') enterState('prone', true)
      else enterState('stand', true)
    }, 900)
  }
})

/**
 * 烦到一定程度会躲：从你戳的那一侧滑走几步，而不是站着一动不动让你继续戳。
 * 只在允许走动、且面板没开着的时候才躲（面板开着时窗口不能乱跑）。
 */
function dodgeAway(cx) {
  if (cfg.roam === false || bubbleOpen || focusOn()) return false
  const r = whaleWrap.getBoundingClientRect()
  const away = cx < r.left + r.width / 2 ? 1 : -1      // 戳左边就往右躲
  crawlDir = away
  walking = true                                        // 真的在挪，就该放走路帧
  window.pet.walk(away, 900 + Math.random() * 800)
  sound.crawl()
  return true
}

/** 睡醒：先动一下再站起来，不是瞬间切换 */
function wakeUp(withLine) {  if (curState !== 'sleep') return
  stopZzz()
  playAccent('wake')
  enterState('stand', withLine !== false)
}

window.addEventListener('mousemove', (e) => {
  updateTilt(e.clientX, e.clientY)
  if (!pressing || dragging) return
  const dist = Math.abs(e.screenX - startX) + Math.abs(e.screenY - startY)
  if (dist > 4) {
    dragging = true
    clearTimeout(holdTimer)
    window.pet.walkStop()          // 一拎起来就别自己走了
    window.pet.dragStart()
  }
})

// 拖动时身体朝移动方向倾斜，像被拎着走
let ghostGuard = true     // 防「幽灵抓握」：鼠标在窗口外松开时主动复位
window.addEventListener('mousemove', (e) => {
  // 鼠标已经松开了却还在收事件（松手落在窗口外最常见）→ 立刻放下，绝不让它继续跟着
  // 注意：合成事件没有真实按键状态，所以自检会临时关掉这条（见 __petGhostGuard）
  if (ghostGuard && (pressing || dragging) && e.isTrusted && e.buttons === 0) { finishDrag(true); return }
  if (!dragging) return
  window.pet.dragBeat()            // 告诉主进程「我还活着」，断了它自己收尾
  const dx = e.screenX - lastX
  lastX = e.screenX
  dragVX = dragVX * 0.55 + dx * 0.45   // 平滑一下，摆动才不会被单个抖动帧带飞
})

/**
 * 结束拖拽的唯一出口。
 * 正常松手、窗口失焦、指针被系统取消、主进程心跳超时兜底，全走这里，
 * 保证 dragging / pressing 一定会被清掉，不会留下「幽灵抓握」。
 */
function finishDrag(cancelled) {
  if (!dragging && !pressing) return
  const wasDragging = dragging
  dragging = false
  pressing = false
  holdFired = false
  lifting = false                  // 放下：交给重力与落地压缩
  dragVX = 0
  clearTimeout(holdTimer)
  canvas.style.transform = ''

  if (wasDragging) {
    window.pet.dragEnd()
    // 松手 → 落地：给一点向下的速度和一次压缩，弹簧自己会「咚」一下再站住
    V.sink += 30
    V.sqY -= 3.0
    V.sqX += 1.5
    if (curState === 'crawl') window.pet.walkStop()
  }
}

// 主进程发现心跳断了（比如鼠标在窗口外松开）→ 通知这边复位，别一直黏着光标
window.pet.onDragCancel(() => {
  if (dragging || pressing) finishDrag(true)
})

// ── 被扔出去：飞 → 砸地 → 摊一会儿 → 自己爬起来 ──────────
window.pet.onThrown((p) => {
  const phase = p && p.phase
  if (phase === 'fly') {
    flying = true
    flyingAt = Date.now()
    splatUntil = 0
    throwTilt = Math.max(-13, Math.min(13, (Number(p.vx) || 0) / 220))
    // 拎着的手已经松了，但「在空中」这件事得由飞行动画接管，别再让它自己走
    stopWalking(false)
    if (curState === 'sleep') { stopZzz(); curState = 'stand' }
    return
  }
  if (phase === 'hit') {
    flying = false
    // 摊在地上 1.1 秒：有俯视帧就用俯视帧（从上往下看它被摔平了），没有就用「趴」
    splatUntil = Date.now() + 1100
    const impact = Number(p.impact) || 0
    V.sink += 16 + Math.min(14, impact / 40)
    V.sqY -= 3.4
    V.sqX += 1.8
    sound.plop()
    return
  }
  if (phase === 'rest') {
    flying = false
    throwTilt = 0
  }
})

// 这些情况下鼠标肯定已经不在角色身上了，立刻收尾，绝不等 mouseup
window.addEventListener('blur', () => { if (dragging) finishDrag(true) })
window.addEventListener('pointercancel', () => finishDrag(true))
document.addEventListener('visibilitychange', () => {
  if (document.hidden && dragging) finishDrag(true)
})

window.addEventListener('mouseup', (e) => {
  if (e.button !== 0) return
  if (!pressing && !dragging) return
  clearTimeout(holdTimer)

  if (dragging) {
    finishDrag(false)
    return
  }
  pressing = false
  if (holdFired) { holdFired = false; return }      // 摸头 / 趴下那次不算点击
  if (curState === 'sleep') { wakeUp(true); return } // 睡着的第一下只负责叫醒

  const now = Date.now()
  if (now - lastClickAt < 320) {
    // 双击：连蹦两下 + 撒爱心（纯互动，不开面板）
    lastClickAt = 0
    playAccent('joy')
    spawnHearts(7)
    spawnBubbles(10)
    if (curState === 'prone' || curState === 'supine') enterState('stand', false)
    showSpeech(fill(pick(pool('happy'))), 'love')
    return
  }
  lastClickAt = now

  // 单击：只逗它，看它此刻什么姿势给什么反应。**不打开面板。**
  spawnBubbles(5 + Math.floor(Math.random() * 3))
  if (curState === 'prone' || curState === 'supine' || curState === 'crawl') {
    // 趴着被戳 → 懒洋洋扭一下，或者干脆翻个身，不会一下子蹦起来
    const r = Math.random()
    if (r < 0.45) playAccent('squish')
    else if (r < 0.7) playAccent('sway')
    else if (r < 0.85) enterState('sleep', true)
    else enterState('stand', true)
  } else {
    const r = Math.random()
    if (r < 0.4) playAccent('squish')
    else if (r < 0.66) playAccent('hop')
    else if (r < 0.78) playAccent('sway')
    else if (r < 0.9) playAccent('roll')
    else enterState(weightedNext([['prone', 2], ['supine', 1], ['stretch', 2], ['crawl', 1]]), true)
  }

  if (Math.random() < 0.3) say('hello')
})

// ── 缩放：像手机那样，滚轮 / 双指捏合直接缩放，不用找按钮 ──
let scaleSaveTimer = null
function setScale(v, save) {
  const k = Math.max(0.55, Math.min(2.0, Math.round(v * 100) / 100))
  if (Math.abs(k - curScale) < 0.005) return
  applyScale(k)
  // 改大小的瞬间窗口会重排、Windows 会先报一次失焦；不压住的话
  // 拖一下滑杆面板就自己关了（看起来像「调大小把面板弄没了」）
  openedAt = Date.now()
  if (save !== false) {
    clearTimeout(scaleSaveTimer)
    scaleSaveTimer = setTimeout(() => window.pet.setConfig({ scale: k }), 60)
  }
}

// 滚轮直接缩放：在角色上滚动就是缩放，和手机双指捏合一个手感。
// 触摸板捏合在 Electron 里就是 ctrl+wheel，所以两种都收。
let wheelAcc = 0
whaleWrap.addEventListener('wheel', (e) => {
  e.preventDefault()
  const dy = Math.abs(e.deltaY) > 0 ? e.deltaY : e.deltaX
  // 触控板的高频小 delta 累加后再缩放，避免一次捏合被拆成几十级
  wheelAcc += dy
  if (Math.abs(wheelAcc) < 24) return
  const step = wheelAcc > 0 ? -0.04 : 0.04
  wheelAcc = 0
  setScale(curScale + step)
}, { passive: false })

// 面板里的无级滑杆：拖动时舞台立刻变，窗口尺寸随后跟上（180ms 内的多次拖动合并成一次）
if (sizeRange) {
  sizeRange.addEventListener('input', () => setScale(Number(sizeRange.value) / 100))
  sizeRange.addEventListener('change', () => setScale(Number(sizeRange.value) / 100))
}
document.getElementById('sizeMinus').addEventListener('click', () => { setScale(curScale - 0.05); resumeIdle() })
document.getElementById('sizePlus').addEventListener('click', () => { setScale(curScale + 0.05); resumeIdle() })

// 右键角色 → 快捷菜单
whaleWrap.addEventListener('contextmenu', (e) => {
  e.preventDefault()
  window.pet.showMenu()
})

// 气泡上点空白不误触
bubble.addEventListener('mousedown', (e) => e.stopPropagation())
detail.addEventListener('mousedown', (e) => e.stopPropagation())

// ── 待机小动作：隔一会儿自己动一下 ──────────────────────
// 注意这里故意不监听 mousemove：
// 以前把「鼠标动一下」也算交互，结果你只要把鼠标挪向它，
// 静默计时就一次次被刷新，它永远不敢换姿势 —— 越盯着看越不动。
// 真正的交互只有按下、滚轮、触摸。
let lastInteractAt = Date.now()
;['mousedown', 'wheel', 'touchstart'].forEach((ev) => {
  window.addEventListener(ev, () => { lastInteractAt = Date.now() }, { passive: true })
})

function scheduleIdleAction() {
  const wait = 16000 + Math.random() * 24000
  setTimeout(() => {
    if (!bubbleOpen && Date.now() - lastInteractAt > 12000) {
      // 站着才抖一下；趴着/躺着/睡着就安安稳稳待着，别一直抽（一直在抽最假）
      if (curState === 'stand') {
        // 累了优先：打哈欠 / 揉眼睛（疲劳来自真实工作量，不来自余额）
        const tiredDue = fatigue.v >= 0.50 &&
          performance.now() - fatigue.lastNudgeAt > FATIGUE_WINDOW_MS
        // 站着发呆时的下意识小动作：张望 / 踮脚 / 挠头 / 晃 / 蹦 / 说话 / 伸懒腰
        const r = Math.random()
        if (tiredDue && r < 0.32) {
          fatigue.lastNudgeAt = performance.now()
          playAccent(fatigue.v > 0.72 ? 'rubEyes' : 'yawn')
          if (Math.random() < 0.65) say('tired')
        } else if (r < 0.26) playAccent('glance')
        else if (r < 0.44) playAccent('tiptoe')
        else if (r < 0.58) playAccent('scratch')
        else if (r < 0.72) playAccent('sway')
        else if (r < 0.82) playAccent('hop')
        else if (r < 0.93) say('lazy')
        else enterState('stretch', true)
      } else if (curState === 'supine' && Math.random() < 0.35) {
        playAccent('roll')            // 躺着翻个身，但姿势不变
      } else if (curState === 'prone' && Math.random() < 0.5) {
        enterState('sleep', true)     // 趴久了会睡着
      }
    }
    scheduleIdleAction()
  }, wait)
}

// 主进程每 90ms 报一次全局光标位置：鼠标在桌面上任何地方，它都能转头看着你。
// 自检会把「光标在哪」钉死来验转头方向，可这 90ms 一报就会把钉的值冲掉
// （以前这条断言时红时绿，就是因为真实鼠标碰巧在它左边还是右边）——
// 自检期间用 cursorLocked 把通道关上。
window.pet.onCursor((p) => {
  if (cursorLocked) return
  if (!p || !isFinite(p.x) || !isFinite(p.y)) return
  cursorPt = p
  // 光标回到它身上的「复活」通道。
  // 窗口一旦变成穿透，就再也收不到自己的 mousemove（forward 在这个 Electron 版本
  // 里实测不生效），只能靠主进程每 90ms 广播的全局光标把穿透收回来 ——
  // 少了这一句，穿透一次就永远点不动它了。
  if (lastIgnore === true && !dragging && !pressing) {
    syncHitTest({ clientX: p.x - (window.screenX || 0), clientY: p.y - (window.screenY || 0) })
  }
})

/**
 * 键鼠静默秒数变了。
 * 只在这里做两件事：记住数（其余逻辑在读的时候取），和抓两个边沿
 * （「你走了」/「你回来了」各说一次，中间不啰嗦）。
 */
function applyIdle(sec) {
  const prev = sysIdle
  sysIdle = sec
  // 第一次收到：只记数，不判边沿 —— 否则一开机就「你回来了」，明显是假的
  if (prev < 0) return
  const wasAway = prev >= AWAY_SEC
  const isAway = sec >= AWAY_SEC
  if (!wasAway && isAway) {
    // 你走开了：它就不装了，从桌前站起来去趴着
    // （只掐这一种：正在走/正在睡就别打扰它自己那套节奏）
    if (!quietMode && curState === 'work') enterState('prone', false)
  } else if (wasAway && sec < 25) {
    // 你回来了：打个招呼，并且顺着光标看过去（回来的第一眼要看人）
    if (cfg.say) {
      try { showSpeech(fill(pick(pool('return'))), 'happy') } catch { /* 界面还没准备好 */ }
    }
  }
}

window.pet.onIdle((p) => {
  if (idleLocked) return
  if (p && isFinite(p.sec)) applyIdle(Number(p.sec))
})

// 走到显示器边缘 → 转身往回走，别贴着边不动
window.pet.onWalkEnd((info) => {
  // 窗口停了就是「没在移动」了，帧要从侧身走路换回原地爬。
  // notify=false：主进程刚说完，不用再回它一句 walk-stop。
  walking = false
  walkDeadline = 0
  lastWalkEnd = info || null
  if (info && info.edge && curState === 'crawl') {
    // 贴着哪一边：主进程会报，报得不清楚就按「离屏幕中线哪边远」自己判
    const midX = Math.round((screen.availWidth || window.screen.width) / 2)
    peekSide = (info.side === 'left' || info.side === 'right')
      ? info.side
      : ((window.screenX + 130) > midX ? 'right' : 'left')
    setTimeout(() => {
      if (curState !== 'crawl' || bubbleOpen || cfg.roam === false) return
      // 撞到边先扶着往外看几秒 —— 不是每次都看，每回都看就成循环动画了
      if (Math.random() < peekChance) { enterState('peek', true); return }
      // 否则老规矩：往屏幕里侧掉头继续爬
      crawlDir = peekSide === 'right' ? -1 : 1
      beginWalk(crawlDir, 2000 + Math.random() * 2200)
    }, 600)
  }
})

// ── 右键菜单「让它做点什么」 ────────────────────────────
// 它自己也会切姿势，但那是等它想起来；这里是你直接指挥。
window.pet.onDo((what) => {
  // 「去走两圈」和「爬」是同一件事：换个说法而已
  if (what === 'walk' || what === 'crawl') {
    // 先停一下再走：正在走的时候重复调 walk 会被 walkStart 的防重入挡掉
    stopWalking()
    setTimeout(() => {
      crawlDir = Math.random() < 0.5 ? -1 : 1
      // 专注模式是「别自己乱跑」；你亲口让它走，那就放行这一次，专注本身不取消
      walkForceOnce = true
      enterState('crawl', true)
      walkForceOnce = false
    }, 240)
    return
  }
  if (['stretch', 'supine', 'prone', 'sleep', 'stand', 'work', 'back'].includes(what)) {
    if (bubbleOpen) setBubble(false)     // 面板挡在它前面，动作就白做了
    enterState(what, true)
  }
})

window.pet.onOpenSkins(() => {
  const b = document.getElementById('btnSkin')
  if (b) b.click()
})

// ── 皮套 UI ─────────────────────────────────────────────
const btnSkin = document.getElementById('btnSkin')
const elSkinName = document.getElementById('skinName')
const skinPicker = document.getElementById('skinPicker')
const skinListEl = document.getElementById('skinList')
const btnSkinImport = document.getElementById('btnSkinImport')
const btnSkinFolder = document.getElementById('btnSkinFolder')

let skinPickerOpen = false

/** 把当前皮套名同步到按钮上 */
function reflectSkinUI() {
  if (!elSkinName) return
  elSkinName.textContent = (skinMeta && skinMeta.name) || '默认'
}

async function openSkinPicker() {
  if (!skinPicker) return
  skinPickerOpen = true
  skinPicker.classList.remove('hidden')
  if (btnSkin) btnSkin.classList.add('open')
  await renderSkinList()
  relayout()
}

function closeSkinPicker() {
  if (!skinPicker) return
  skinPickerOpen = false
  skinPicker.classList.add('hidden')
  if (btnSkin) btnSkin.classList.remove('open')
  relayout()
}

async function renderSkinList() {
  if (!skinListEl) return
  let list = []
  try { list = await window.pet.skinList() } catch { list = [] }
  skinListEl.innerHTML = ''
  if (!Array.isArray(list) || !list.length) {
    const d = document.createElement('div')
    d.className = 'skin-thumb empty'
    d.style.gridColumn = '1 / -1'
    d.style.height = '36px'
    d.textContent = '没找到皮套'
    skinListEl.appendChild(d)
    return
  }
  const curId = (skinMeta && skinMeta.id) || ''
  for (const s of list) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'skin-item' + (s.id === curId ? ' on' : '')
    b.title = [s.desc, s.author].filter(Boolean).join(' · ') || s.name

    if (s.thumb) {
      const im = document.createElement('img')
      im.className = 'skin-thumb'
      im.src = s.thumb
      im.alt = s.name
      // 缩略图是主进程缩的，没有皮套配色；用同样的 CSS filter 让它和实体一致，
      // 否则会出现「预览是蓝的、点下去变青的」这种错位。
      const f = buildTintFilter(s.tint)
      if (f) im.style.filter = f
      b.appendChild(im)
    } else {
      const d = document.createElement('div')
      d.className = 'skin-thumb empty'
      d.textContent = '无图'
      b.appendChild(d)
    }

    const n = document.createElement('span')
    n.className = 'skin-item-name'
    n.textContent = s.name || s.id
    b.appendChild(n)

    if (s.multi) {
      const t = document.createElement('span')
      t.className = 'skin-item-tag'
      t.textContent = '多帧'
      b.appendChild(t)
    }

    b.addEventListener('click', (e) => {
      e.stopPropagation()
      pickSkin(s.id)
    })
    skinListEl.appendChild(b)
  }
}

async function pickSkin(id) {
  if (!id || (skinMeta && skinMeta.id === id)) return
  const r = await window.pet.skinSet(id)
  if (!r || !r.ok) { showSpeech('这个皮套打不开…'); return }
  const ok = await applySkin(id)
  if (ok) {
    sound.happy()
    playAccent('joy')
    showSpeech('换好', 'love')
  } else {
    showSpeech('这皮套的图读不出来…')
  }
  await renderSkinList()
}

if (btnSkin) {
  btnSkin.addEventListener('click', (e) => {
    e.stopPropagation()
    if (skinPickerOpen) closeSkinPicker()
    else openSkinPicker()
  })
}

if (btnSkinImport) {
  btnSkinImport.addEventListener('click', async (e) => {
    e.stopPropagation()
    const r = await window.pet.skinImport()
    if (!r || r.canceled) return
    if (!r.ok) {
      showSpeech('导入失败：' + (r.error || '未知原因'))
      return
    }
    const ok = await applySkin(r.id)
    if (ok) { sound.happy(); playAccent('joy'); showSpeech('换上新的了') }
    await renderSkinList()
  })
}

if (btnSkinFolder) {
  btnSkinFolder.addEventListener('click', (e) => {
    e.stopPropagation()
    window.pet.skinOpenFolder()
  })
}

// ── 启动 ────────────────────────────────────────────────
async function boot() {
  cfg = await window.pet.getConfig()
  applyLang()                                   // 台词语言：跟系统或按配置
  await loadMood()                              // 先认人，再决定用什么脸色对你
  applyScale(cfg.scale)
  await applySkin(cfg.skin || 'whale-maid')     // 先装皮套，后面 enterState 才有帧可切
  dsh = await window.pet.getDshSettings()
  syncAgentUI()
  syncDshUI()

  const data = await window.pet.getData()
  render(data)

  // 无聊是「没人理」攒出来的，不摸它也会变，所以定时落盘一次
  setInterval(() => {
    try { window.pet.saveMood({ pet: mood.pet, annoy: mood.annoy, bore: mood.bore, pats: mood.pats }) } catch { /* 忽略 */ }
  }, 20000)

  // 22 点小结：每分钟看一眼（坐久提醒走帧循环累计，不需要定时器）
  setInterval(() => maybeSummary(), 60000)
  setTimeout(() => maybeSummary(), 4000)

  // 拿了昨天/今天已经用掉多少 AI 额度（关着就是 0）
  window.pet.aiState().then((s) => {
    aiStateCache = s
    aiSpent = s.spent || 0
    aiCalls = s.calls || 0
    refreshTip()
  }).catch(() => { /* 拿不到就不显示，不编数字 */ })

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
  requestAnimationFrame((t) => { lastFrameT = t; tick(t) })   // 动画引擎跑起来
}

// 调试用：外部可调它展开（截图/自检用）
window.__petOpen = () => setBubble(true)
window.__petClose = () => setBubble(false)
window.__petDebug = async () => {
  const c = await window.pet.getConfig()
  return { roam: cfg.roam, mainRoam: c.roam, mainKeys: Object.keys(c).join(','), bubbleOpen, state: curState }
}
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
// 部位判定：自检要确认「头顶 / 脸 / 手 / 脚」真的分开，而不是只有头和非头
window.__petZone = (x, y) => hitZone(x, y)
// 情绪：自检要看得到 pet / annoy / bore 三个量在动
window.__petMood = () => ({ mood: curMood, pet: mood.pet, annoy: mood.annoy, bore: mood.bore, pats: mood.pats, level: petLevel(), struggled: mood.struggled })
window.__petLastAccent = () => ({ name: lastAccent.name, at: lastAccent.at })
// 视线：自检要确认「鼠标在右边 → 它往右转」，以及姿态安全阀有没有生效
window.__petGaze = () => ({ gazeX, gazeY, ry: P.ry, rx: P.rx, cursor: cursorPt, clamps: poseClampCount })

// 疲惫层：自检要能直接读、直接设，也要能验证「余额不影响疲惫」
window.__petFatigue = () => ({
  v: fatigue.v, target: fatigue.target, dutySec: fatigue.dutySec,
  fromData: fatigueTargetOf(lastSnapshot)
})
window.__petSetFatigue = (v) => {
  fatigue.v = clamp01(Number(v) || 0)
  fatigue.target = fatigue.v
  return { v: fatigue.v }
}
window.__petFatigueOf = (snap) => fatigueTargetOf(snap)
// 自检用：直接走「摸到某个部位」的记账路径，省得去猜像素坐标
window.__petBump = (zone) => { touchMood(zone); return { v: fatigue.v, target: fatigue.target } }

// 上班状态：自检要能看「高峰才上班、谷时收牌子」，所以要能临时改峰谷标记
window.__petWork = () => ({
  urge: workUrge(),
  state: curState,
  clip: curClipName,
  barHidden: workBar.classList.contains('hidden'),
  rest: workBar.classList.contains('rest'),
  label: workLabel.textContent,
  pct: workPct.textContent,
  width: workFill.style.width,
  bottom: workBar.style.bottom,
  showLeft: Math.max(0, Math.round((barShowUntil - Date.now()) / 100) / 10)
})
// 自检要能「原地重放一条快照」，验「谷时数据到达会不会踢掉上班」——
// 拿真实那条快照改两个字段最稳，手搓一个半成品容易在 render 里撞空
window.__petSnap = () => (lastSnapshot ? { ...lastSnapshot } : null)
window.__petSetPeak = (v) => {
  if (!lastSnapshot) lastSnapshot = { peak: !!v }
  else lastSnapshot.peak = !!v
  // 自检要验「条子按时间走」，所以得能直接把班次起止钉死，
  // 否则只能真实等到 9 点，或者在测试里改系统时间
  if (v) {
    shift.peak = true
    if (!(shift.end > shift.start)) {
      shift.start = Date.now() - 30 * 60000
      shift.end = Date.now() + 150 * 60000
    }
  } else {
    shift.peak = false
    shift.start = 0
    shift.end = 0
    if (!shift.valleyKind) shift.valleyKind = 'lunch'
  }
  paintWorkBar(true)
  return workUrge()
}
// 自检用：直接指定「这一班过了多少分钟 / 还剩多少分钟」，验进度和「快下班了」
window.__petShift = (minsElapsed, minsLeft) => {
  shift.peak = true
  shift.start = Date.now() - minsElapsed * 60000
  shift.end = Date.now() + minsLeft * 60000
  barShowUntil = Date.now() + BAR_SHOW_MS      // 相当于「刚报过时」，好让自检读得到
  paintWorkBar(true)
  return { pct: workPct.textContent, width: workFill.style.width, label: workLabel.textContent }
}
// 自检用：手动触发一次「整点报时」（不用真的等到 18:00）
window.__petBarReport = () => { barReport(); return window.__petWork() }
// 自检用：在岗计时 / 每日小结 / 亲密度 —— 都是「得等一小时」的东西，必须能注入
window.__petDutyState = () => ({ sec: Math.round(duty.sec), fired: duty.fired, day: duty.day, every: dutyEverySec(), max: DUTY_MAX_PER_DAY })
window.__petDutyTick = (sec) => { stepDuty(Number(sec) || 0); return window.__petDutyState() }
window.__petDutyReset = () => { duty.sec = 0; duty.fired = 0; duty.day = ''; return window.__petDutyState() }
// 自检用：专注模式（不改磁盘配置，只在内存里把这扇窗开/关）
window.__petFocus = (ms) => {
  const saved = cfg.focusUntil
  if (ms === undefined) return { on: focusOn(), left: Math.max(0, Number(cfg.focusUntil) - Date.now()) || 0, seen: focusSeen }
  cfg = { ...cfg, focusUntil: ms === 0 ? 0 : Date.now() + Number(ms) }
  if (ms === 0) focusSeen = false
  return { on: focusOn(), left: Math.max(0, Number(cfg.focusUntil) - Date.now()) || 0 }
}
window.__petFocusRestore = (v) => { cfg = { ...cfg, focusUntil: v || 0 }; focusSeen = false; return focusOn() }
window.__petSummary = (hour, reset, snap) => {
  if (reset) summaryDay = ''
  const saved = lastSnapshot
  if (snap) lastSnapshot = { ...(saved || {}), ...snap }
  const before = summaryDay
  maybeSummary(hour == null ? 22 : hour)
  lastSnapshot = saved
  return { day: summaryDay, spoke: summaryDay !== before, speech: !speech.classList.contains('hidden') ? speech.textContent : null }
}
window.__petPats = (n) => {
  mood.pats = Math.max(0, Number(n) || 0)
  refreshLevelTag()
  return { pats: mood.pats, level: petLevel(), tag: lvTag ? lvTag.textContent : '' }
}
window.__petNotePat = () => { notePat(); return { pats: mood.pats, level: petLevel(), tag: lvTag ? lvTag.textContent : '' } }
window.__petAi = () => ({
  ai: !!cfg.ai,
  hasKey: !!cfg.apiKey,
  badge: aiBadge ? aiBadge.textContent : '',
  box: aiBox ? !aiBox.classList.contains('hidden') : false,
  keyRow: keyRow ? !keyRow.classList.contains('hidden') : false,
  modelRow: aiModelRow ? !aiModelRow.classList.contains('hidden') : false,
  baseRow: aiBaseRow ? !aiBaseRow.classList.contains('hidden') : false,
  testRow: aiTestRow ? !aiTestRow.classList.contains('hidden') : false,
  chatRow: chatRow ? !chatRow.classList.contains('hidden') : false,
  chatOut: chatOut ? chatOut.textContent : '',
  chatOutBad: chatOut ? chatOut.classList.contains('bad') : false,
  model: cfg.aiModel || '',
  base: cfg.aiBaseUrl || '',
  testOut: aiTestOut ? aiTestOut.textContent : '',
  hint: aiHint ? aiHint.textContent : ''
})
// 自检用：「一起第 N 天」怎么算的（不靠看界面猜）
window.__petDays = () => ({ metAt: Number(cfg.metAt) || 0, days: daysTogether(), tag: dayTag ? dayTag.textContent : '' })
// 自检用：把报时窗口直接关掉，验「平时它是收着的」
window.__petBarHide = () => { barShowUntil = 0; paintWorkBar(true); return window.__petWork() }
// 自检用：直接把「光标在哪」钉死，验证左右转头方向对不对（不用真的动你的鼠标）
// 自检用：暂停待机小动作 + 立刻结束正在播的那个。
// 视线跟随在播小动作时是被压掉的（`!action` 守卫），不静音的话那条断言
// 会随「恰好赶上它在打哈欠」时红时绿。
window.__petQuiet = (on) => {
  quietMode = !!on
  if (on) {
    pauseIdle()
    action = null
    clearTimeout(stateTimer)                    // 已经排上的那一拍也撤掉
  } else {
    resumeIdle()
    scheduleNext()                              // 放开后重新排，别让它从此不动
  }
  return { busy: !!action, quiet: quietMode }
}
window.__petCursor = (x, y) => { cursorPt = { x, y }; return cursorPt }
window.__petCenter = petCenter
// 自检用：关掉主进程的光标上报，让 __petCursor 钉的值能留住
window.__petCursorLock = (v) => { cursorLocked = !!v; return cursorLocked }
// 自检用：钉住「键鼠静默了多少秒」。真实系统那一报会把钉的值冲掉，所以连通道一起关
window.__petSysIdle = (sec) => {
  if (sec === null) { sysIdle = -1; return sysIdle }
  applyIdle(Number(sec))
  return sysIdle
}
window.__petIdleLock = (v) => { idleLocked = !!v; return idleLocked }
window.__petIdleInfo = () => ({
  sysIdle,
  away: sysIdle >= AWAY_SEC,
  urge: workUrge(),
  awaySec: AWAY_SEC
})
// 自检用：往弹簧里灌一个极端冲量，验证安全阀真的会拦住（复现「压成一坨」那条路）
window.__petPoseKick = (sqY, sqX) => { V.sqY += sqY; V.sqX += sqX; return { vSqY: V.sqY, vSqX: V.sqX } }
// 自检用：走动的状态与租约（验「通知没来也会自己收回站姿」）
// 顺带把三道闸的状态一起报出来：走不动的时候要一眼看出是哪一道挡的
window.__petWalkState = () => ({
  walking,
  left: walkDeadline ? Math.max(0, Math.round(walkDeadline - Date.now())) : 0,
  clip: curClipName,
  state: curState,
  starts: walkStarts,
  gates: { roam: cfg.roam !== false, bubble: !!bubbleOpen, focus: focusOn() }
})
// 自检用：伪造一次「已经开始走、但永远收不到 walk-end」的卡死现场
window.__petWalkForce = (ms) => {
  walking = true
  walkDeadline = Date.now() + Math.max(1, Number(ms) || 60)
  return window.__petWalkState()
}
// 自检用：不改磁盘配置，只看「选了某个常用动作」之后的候选权重和上班意愿
window.__petFavPeek = (v, state) => {
  const saved = cfg.favAction
  cfg = { ...cfg, favAction: v }
  const opts = nextOptions(state || 'stand')
  const urge = workUrge()
  const fav = favAction()
  cfg = { ...cfg, favAction: saved }
  return { fav, opts, urge }
}
// 自检用：只在内存里钉住当前的常用动作（不写盘），让「谷时不该有上班欲望」
// 这类断言不会因为用户自己把常用动作设成了「坐桌前」而变红
window.__petFavSet = (v) => { cfg = { ...cfg, favAction: v || 'auto' }; return favAction() }
// 自检用：读当前的动静档，以及它实际算出来的停留系数 / 爬行权重
window.__petTemper = () => {
  const name = temperOf()
  const tp = TEMPER[name]
  const pairs = nextOptions('stand')
  const hit = pairs.find(([n]) => n === 'crawl')
  return { name, dwell: tp.dwell, crawl: tp.crawl, crawlWeight: hit ? hit[1] : 0 }
}
// 自检用：只在内存里钉住档位（不写盘）
window.__petTemperSet = (v) => { cfg = { ...cfg, temper: v || 'normal' }; return temperOf() }
// 自检用：扶边探头——贴着哪一边、用了哪组帧、最近一次 walk-end 收到了什么
window.__petPeek = () => ({
  side: peekSide,
  state: curState,
  clip: curClipName,
  lastWalkEnd
})
window.__petPeekSide = (v) => { peekSide = v === 'left' ? 'left' : 'right'; return peekSide }
// 自检用：钉住「撞边后去不去探头」。设 0 = 只测走动收尾，不掺探头
window.__petPeekChance = (v) => { peekChance = Math.max(0, Math.min(1, Number(v) || 0)); return peekChance }
// 自检要看情绪存档能不能往返，以及离线衰减算得对不对
window.__petMoodSet = (m) => {
  mood.pet = Number(m && m.pet) || 0
  mood.annoy = Number(m && m.annoy) || 0
  mood.bore = Number(m && m.bore) || 0
  evalMood()
  // 调试口要能立刻落盘（自检等着读回来），不走 saveMoodSoon 那 2 秒缓冲
  try { window.pet.saveMood({ pet: mood.pet, annoy: mood.annoy, bore: mood.bore, pats: mood.pats }) } catch { /* 忽略 */ }
  return { ...window.__petMood() }
}
window.__petMoodDecay = (saved) => decayOffline(saved)
// 自检 / 截图要验「拎起来会不会换悬空帧」，但合成鼠标事件拖不出真拖拽（会真的挪窗口）
window.__petLift = (v) => {
  liftHold = !!v
  lifting = !!v
  liftY = v ? 17 : 0
  liftV = 0
  return { lifting, liftY }
}
// 直接改朝向：验证朝左时换的是朝左那套帧（走动的实际位移在主进程，测试里不重复发起）
window.__petSetDir = (d) => { crawlDir = d < 0 ? -1 : 1; return crawlDir }
// 清掉拖拽/悬空残留（自检里上一个用例可能没收到 mouseup）
window.__petResetDrag = () => {
  try { finishDrag(true) } catch { /* 忽略 */ }
  liftHold = false
  lifting = false
  liftY = 0
  liftV = 0
  pressing = false
  dragging = false
  return true
}
// 自检用合成点击时临时关掉「幽灵抓握」保护：合成事件不带真实按键状态，
// 旁边真实鼠标一动就会被判成「松手了」，把点击吃掉（偶发失败的真因）
window.__petGhostGuard = (v) => { ghostGuard = !!v; return ghostGuard }
// 三套语言的台词都能取到（缺翻译会回落中文，但不能整组缺失）
window.__petLangs = () => Object.keys(I18N)
window.__petPool = (lang, kind) => {
  const t = I18N[lang]
  if (!t) return []
  const v = t[kind] !== undefined ? t[kind] : (t.state ? t.state[kind] : undefined)
  if (Array.isArray(v)) return v.slice()
  if (v && typeof v === 'object') return Object.keys(v)   // state 这一组是对象，返回它有哪些姿势
  return []
}
window.__petHearts = (n) => { spawnHearts(n || 3); return hearts.children.length }
window.__petSay = (kind) => {
  const arr = pool(kind)
  showSpeech(fill(pick(arr.length ? arr : pool('hello'))))
  return true
}
window.__petSound = () => {
  try { sound.tone(440, 0.05, 'sine', 0.02); return true } catch { return false }
}
window.__petBubbles = (n) => { spawnBubbles(n || 5); return bubbles.children.length }
window.__petUnit = () => (lastSnapshot && lastSnapshot.unit) || 'cny'
window.__petDragState = () => ({ pressing: pressing, dragging: dragging })
// 抛掷：自检要能看见「现在是在飞、还是摊在地上」，以及倾斜角
window.__petThrow = () => ({
  flying, splat: Math.max(0, splatUntil - Date.now()), tilt: Math.round(throwTilt * 10) / 10,
  clip: throwClip()
})
// 皮套相关：自检要确认「换皮是真的换了图」，不是只改了个名字
window.__petSkin = () => ({
  id: skinMeta && skinMeta.id,
  name: skinMeta && skinMeta.name,
  clips: Object.keys(skinClips),
  frames: Object.fromEntries(Object.entries(skinClips).map(([k, v]) => [k, v.length])),
  tint: tintFilter,
  clip: curClipName,
  frame: clipFrame,
  max: { w: skinMax.w, h: skinMax.h },
  sprite: sprite ? { w: spriteW, h: spriteH } : null
})
window.__petApplySkin = (id) => applySkin(id)
window.__petSkinList = () => window.pet.skinList()
/** 采样画布上不透明像素，确认角色真的画出来了（-1 = 读不了） */
window.__petInk = () => {
  try {
    const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let n = 0
    for (let i = 3; i < d.length; i += 4 * 41) if (d[i] > 12) n++
    return n
  } catch { return -1 }
}
/**
 * 不透明像素的包围盒（设备像素）。自检用它证明「趴下是换了张趴着的画」，
 * 而不是「把站着的画压扁」——压扁的包围盒是同一个宽度变矮，真帧是变宽变矮。
 */
window.__petInkBox = () => {
  try {
    const W = canvas.width, H = canvas.height
    const d = ctx.getImageData(0, 0, W, H).data
    let x0 = W, y0 = H, x1 = -1, y1 = -1
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (d[(y * W + x) * 4 + 3] > 20) {
          if (x < x0) x0 = x
          if (x > x1) x1 = x
          if (y < y0) y0 = y
          if (y > y1) y1 = y
        }
      }
    }
    if (x1 < 0) return null
    return { w: x1 - x0 + 1, h: y1 - y0 + 1, x: x0, y: y0, cw: W, ch: H }
  } catch { return null }
}
/** 当前皮套哪些姿势用的是「真帧」 */
window.__petArt = () => ({
  clips: Object.keys(artPoses),
  frame: clipFrame,
  clip: curClipName,
  pose: { sqX: P.sqX, sqY: P.sqY, lean: P.lean }
})
window.__petSoundAll = () => {
  try {
    ;['click', 'open', 'close', 'happy', 'plop', 'wake', 'crawl', 'roll'].forEach((k) => sound[k]())
    return true
  } catch { return false }
}

window.pet.onConfig((next) => {
  const skinChanged = !!next.skin && next.skin !== (cfg.skin || '')
  const langChanged = (next.lang || 'auto') !== (cfg.lang || 'auto')
  const agentsChanged = JSON.stringify(next.profiles || []) !== JSON.stringify(cfg.profiles || []) ||
    next.activeProfile !== cfg.activeProfile
  const wasFocus = focusOn()
  const prevFav = (cfg && cfg.favAction) || 'auto'
  const prevActive = cfg && cfg.activeProfile
  cfg = next
  /**
   * 切档要「立刻」看得见。WB 档的积分要靠网络接口取（慢的时候好几秒），
   * 不先切单位的话面板会挂着上一家的 ¥ 和「余额」两个字 —— 看起来像点了没反应，
   * 甚至像切到了别的档。所以先把「单位 / 手填入口」按新档摆好，余额先显示「—」，
   * 等真数据回来再填。
   */
  if (agentsChanged && next.activeProfile && next.activeProfile !== prevActive) {
    const p = (next.profiles || []).find((x) => x.id === next.activeProfile) || {}
    render({
      ...(lastSnapshot || {}),
      profile: next.activeProfile,          // 盖上 NEW 档的章，否则会被上面那道「旧快照」闸拦掉
      unit: p.unit === 'credit' ? 'credit' : 'cny',
      balance: null,
      todayUsage: null,
      lastTurn: null,
      source: 'loading',
      manualEditable: p.kind !== 'dsh',
      profileKind: p.kind || 'dsh',
      hasApiKey: !!next.apiKey
    })
  }
  // 刚被设成专注：说一句，别让人以为它卡住了
  if (!wasFocus && focusOn()) {
    focusSeen = true
    if (cfg.say !== false && !bubbleOpen) showSpeech('好，我不乱跑了，你专心干活', '')
  }
  // 常用动作被改成了具体某一项 —— 你要它这会儿做，那就立刻做，别让你等它下一轮（45~100 秒）
  const favNext = (next.favAction && POSES[next.favAction]) ? next.favAction : 'auto'
  if (favNext !== 'auto' && favNext !== prevFav) {
    clearTimeout(stateTimer)
    if (bubbleOpen) setBubble(false)          // 面板挡在前头就白做了
    if (favNext === 'crawl') walkForceOnce = true   // 明确指令，专注模式也放行
    enterState(favNext, true)
    walkForceOnce = false
    scheduleNext()
  } else if (favNext === 'auto' && prevFav !== 'auto') {
    scheduleNext()                             // 交回给它自己，立刻按新规则排下一轮
  }
  refreshAiUi()                              // 托盘里改了「让它说话」，面板上的徽标要跟上
  refreshDayTag()                            // 第一次运行的日期变了（换机器/导入配置），天数要跟着重算
  if (langChanged) applyLang()              // 台词语言换了，下一句就用新语言
  if (agentsChanged) syncAgentUI()          // 托盘/另一处改了 Agent 列表也要跟上
  applyScale(next.scale)
  relayout()
  if (skinChanged) applySkin(next.skin)      // 别处（托盘/另一处 UI）改了皮套也要跟上
})

// 右键菜单里点「看余额明细」
window.pet.onOpenPanel(() => setBubble(true))
// 右键菜单里点「跟它说句话…」：展开面板 + 把对话输入框亮出来并聚焦
window.pet.onOpenChat(() => {
  if (!cfg.apiKey) {
    setBubble(true)
    openAiBox()
    aiHint.textContent = '要先填一个 API Key 才能对话（每句都会花钱）。'
    return
  }
  openChat()
})

// 显示器变了 / 刚从休眠醒来。
// 休眠时 rAF 是停的，醒来第一帧的 dt 会被钳到 50ms（不会一次跳好几个状态），
// 但走姿和「上一次交互时间」还是旧的 —— 不收拾就会僵在侧身帧上。
window.pet.onResume((p) => {
  try {
    if (walking) stopWalking(false)      // 主进程那边已经把走动的定时器停了
    walkDeadline = 0
    lastFrameT = performance.now()       // 帧时钟对齐，别拿休眠前的时间戳继续算
    lastInteractAt = Date.now()          // 刚回来，别立刻判「你很久没理我」而背过身去
    if (p && p.reason === 'resume' && cfg.say !== false && !bubbleOpen) {
      showSpeech('回来了？我还在这儿', '')
    }
  } catch { /* 收拾失败也不能让帧循环停掉 */ }
})

window.pet.onSayOnce((p) => {
  if (!p || !p.text) return
  showSpeech(p.text, '')
})

window.pet.onData((data) => {
  lastSnapshot = data
  // 无论面板开没开都要刷：胶囊上的数字、单位（¥ / 积分）也得跟着变
  render(data)
  if (!bubbleOpen && typeof data.balance === 'number' &&
      typeof data.lowBalanceWarn === 'number' &&
      data.balance <= data.lowBalanceWarn && Math.random() < 0.25) {
    say('low')      // 余额低的时候偶尔提醒一句，不打扰
  }
})

boot()
