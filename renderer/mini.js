/**
 * 「跟随的那只」——第二只小鲸鱼的渲染器。
 *
 * 为什么不复用 renderer.js：那是一个完整的桌宠（状态机、情绪、余额、面板、走动、
 * 自检钩子全在里面）。为了「多一只」去改它，风险全压在最贵的那份代码上。
 * 这里只做四件事：把帧图画出来、按主宠的状态换帧、跟着窗口走、被你摸的时候有反应。
 *
 * 它没有自己的脑子 —— 不记账、不连 Agent、不调模型，所以永远不会跟主宠打架，
 * 也永远不会偷偷花你的钱。摸它的反应全是本地画出来的。
 */

const canvas = document.getElementById('mini')
const ctx = canvas.getContext('2d')
const sayEl = document.getElementById('say')

let pack = null          // { meta, frames }
let imgs = {}            // clip -> [Image]
let clip = 'stand'
let clipSince = performance.now()
let fps = 8
let tint = ''
let ready = false
let scale = 0.78         // 相对主宠的缩放（由主宠那边传过来）

// ── 命中 / 鼠标闸 ────────────────────────────────────────
// 窗口默认整块穿透（第二只绝不能挡住你点桌面）。
// 「光标压没压在它身上」靠主进程每 90ms 广播的全局光标判断：
// setIgnoreMouseEvents 的 forward 在这个 Electron 版本里实测收不到事件，
// 只能走 IPC —— 详见下面 onCursor 那段。
let ignoring = true
let hitAt = 0
let hitCache = false
let hitX = -1
let hitY = -1
let box = { x: 0, y: 0, w: 0, h: 0 }      // 上一次画在哪（CSS px）
let dpr = 1

// ── 本地反应（都不涉及主宠、不涉及网络）────────────────────
let pressing = false
let pressAt = 0
let holdTimer = null
let holdFired = false
let lastClickAt = 0
let localUntil = 0       // 这段时间内不接受主宠的换帧，免得「正摸着它突然跟着趴下」
let lastCursor = null    // 主进程报来的全局光标（屏幕坐标）
let lastWinX = null      // 上次判命中时窗口在哪：窗口动了要重判
let lastWinY = null
let recheckAt = 0
let offY = 0             // 跳起来的位移（负数向上）
let velY = 0
let grounded = true
let spinT0 = 0           // 转圈的起始时刻（0 = 没在转）
let pressAmp = 0         // 被按住时的压缩量
let pats = 0             // 自检用：一共被摸了几下
const hearts = []

const PAT_LINES = ['嗯…', '好舒服', '再摸一下', '呼…', '嘿嘿']
const CLICK_LINES = ['干嘛呀', '在呢', '喵？', '嗯？']

function buildImages(frames) {
  const out = {}
  for (const [name, urls] of Object.entries(frames || {})) {
    out[name] = urls.map((u) => {
      const im = new Image()
      im.src = u
      return im
    })
  }
  return out
}

async function boot() {
  const id = new URLSearchParams(location.search).get('skin') || 'whale-maid'
  try {
    pack = await window.pet.skinLoad(id)
  } catch { pack = null }
  if (!pack || !pack.frames || !pack.frames.stand) { return }
  imgs = buildImages(pack.frames)
  fps = Number(pack.meta && pack.meta.fps) || 8
  const t = pack.meta && pack.meta.tint
  if (t && typeof t === 'object') {
    const parts = []
    if (isFinite(t.hue) && t.hue) parts.push('hue-rotate(' + t.hue + 'deg)')
    if (isFinite(t.sat) && t.sat !== 1) parts.push('saturate(' + t.sat + ')')
    if (isFinite(t.bright) && t.bright !== 1) parts.push('brightness(' + t.bright + ')')
    tint = parts.join(' ')
  }
  resize()
  ready = true
  requestAnimationFrame(tick)
}

function resize() {
  dpr = window.devicePixelRatio || 1
  canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr))
  canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr))
}

function frameOf(name, now) {
  const arr = imgs[name] || imgs.stand
  if (!arr || !arr.length) return null
  const i = Math.floor((now - clipSince) / 1000 * fps)
  return arr[((i % arr.length) + arr.length) % arr.length]
}

/**
 * 像素级命中：整块窗口都算可点的话，点它脑袋上方的空气也会被当成「摸到了」，
 * 而且穿透关掉的矩形会明显比它本人宽一圈。取画布 1x1 alpha，30ms 节流。
 */
function overSprite(cx, cy) {
  const b = box
  if (!b.w || !b.h) return false
  if (cx < b.x || cy < b.y || cx > b.x + b.w || cy > b.y + b.h) {
    hitX = -1; hitY = -1
    return false
  }
  const sx = Math.max(0, Math.min(canvas.width - 1, Math.floor(cx * dpr)))
  const sy = Math.max(0, Math.min(canvas.height - 1, Math.floor(cy * dpr)))
  const now = performance.now()
  // 缓存必须**跟着像素走**：只按时间节流的话，光标刚从一个透明处移过来，
  // 头 30 毫秒会拿到「上一个像素」的结论 —— 表现就是「明明压在它身上却没反应」。
  if (sx === hitX && sy === hitY && now - hitAt < 30) return hitCache
  if (now - hitAt < 8) return hitCache        // 不同像素也别把 getImageData 刷爆
  hitAt = now
  hitX = sx
  hitY = sy
  try {
    hitCache = ctx.getImageData(sx, sy, 1, 1).data[3] > 20
  } catch {
    hitCache = true
  }
  return hitCache
}

function setIgnore(next) {
  if (next === ignoring) return
  ignoring = next
  try { window.pet.miniIgnore && window.pet.miniIgnore(ignoring) } catch { /* 忽略 */ }
}

function draw(now) {
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, canvas.width, canvas.height)

  const img = frameOf(clip, now)
  if (!img || !img.complete || !img.naturalWidth) return

  const cw = canvas.clientWidth
  const ch = canvas.clientHeight
  // 底部对齐、按高度装进画布，顶部留出「跳起来」的余量
  const boxH = ch * 0.90
  const boxW = cw * 0.94
  const k = Math.min(boxH / img.naturalHeight, boxW / img.naturalWidth)
  const w = img.naturalWidth * k
  const h = img.naturalHeight * k
  const x = (cw - w) / 2
  const y = ch - h
  box = { x, y, w, h }

  // 呼吸 / 重心：跟主宠同频的轻浮动，不做骨骼
  const t = now / 1000
  const bob = Math.sin(t * 2.1) * ch * 0.006
  const breathe = 1 + Math.sin(t * 2.1 + 1.1) * 0.012
  // 被按住时压一下（就是「捏到肉了」的那点反馈）
  const pinch = 1 - pressAmp * 0.06
  const sqY = breathe * pinch
  const sqX = 1 + pressAmp * 0.05

  const angle = spinAngle(now)

  ctx.save()
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  if (tint) ctx.filter = tint
  // 旋转中心放在脚底偏上，转起来才不像被插在棍子上
  ctx.translate(x + w / 2, y + h + bob + offY)
  if (angle) ctx.rotate(angle * Math.PI / 180)
  ctx.scale(sqX, sqY)
  ctx.drawImage(img, -w / 2, -h, w, h)
  ctx.restore()

  drawHearts(now)
}

/** 转一圈：520ms 线性转 360°，结束自动归零（不做「转回去」） */
function spinAngle(now) {
  if (!spinT0) return 0
  const k = (now - spinT0) / 520
  if (k >= 1) { spinT0 = 0; return 0 }
  return 360 * k
}

function drawHearts(now) {
  if (!hearts.length) return
  ctx.save()
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  for (let i = hearts.length - 1; i >= 0; i--) {
    const p = hearts[i]
    p.y -= p.v * 0.016
    p.life -= 0.016
    if (p.life <= 0) { hearts.splice(i, 1); continue }
    const a = Math.max(0, Math.min(1, p.life * 1.6))
    ctx.globalAlpha = a
    ctx.fillStyle = '#ff7fa5'
    const s = p.s
    ctx.beginPath()
    ctx.moveTo(p.x, p.y + s * 0.35)
    ctx.bezierCurveTo(p.x - s, p.y - s * 0.45, p.x - s * 0.45, p.y - s * 1.1, p.x, p.y - s * 0.45)
    ctx.bezierCurveTo(p.x + s * 0.45, p.y - s * 1.1, p.x + s, p.y - s * 0.45, p.x, p.y + s * 0.35)
    ctx.fill()
  }
  ctx.restore()
}

function spawnHearts(n) {
  const cw = canvas.clientWidth
  const ch = canvas.clientHeight
  for (let i = 0; i < n; i++) {
    hearts.push({
      x: box.x + box.w * (0.3 + Math.random() * 0.4),
      y: ch * 0.34 + Math.random() * 8,
      v: 26 + Math.random() * 22,
      s: 4 + Math.random() * 3,
      life: 1.4 + Math.random() * 0.6
    })
  }
  if (hearts.length > 26) hearts.splice(0, hearts.length - 26)
}

let sayTimer = null
function say(text) {
  if (!sayEl || !text) return
  sayEl.textContent = text
  sayEl.classList.add('on')
  clearTimeout(sayTimer)
  sayTimer = setTimeout(() => sayEl.classList.remove('on'), 1900)
}

function pick(arr) { return arr[Math.floor(Math.random() * arr.length)] }

/** 摸头：爱心 + 一句话 + 压一下。这才是「第二只也能摸」的正经反应 */
function pat() {
  pats++
  localUntil = Date.now() + 1400
  pressAmp = 1
  spawnHearts(5)
  say(pick(PAT_LINES))
}

/** 单击：小跳一下 */
function hop() {
  localUntil = Date.now() + 900
  if (grounded) { grounded = false; velY = -230 }
  pressAmp = 0.8
}

// ── 鼠标 ────────────────────────────────────────────────
// 注意：这里**不做拖拽**。第二只是「跟着你的那只」，能拖走就变成第三套
// 位置记忆（主宠锚点、跟随偏移、拖拽偏移），互相打架是迟早的事。
canvas.addEventListener('mousemove', (e) => {
  const over = overSprite(e.clientX, e.clientY)
  if (!pressing) setIgnore(!over)
})

canvas.addEventListener('mouseleave', () => {
  if (!pressing) setIgnore(true)
})

/**
 * 光标位置的唯一可靠来源。
 * 为什么不用自己的 mousemove：窗口一旦变成穿透，就收不到事件了
 * （setIgnoreMouseEvents 的 forward 在这个 Electron 版本里实测不生效，
 * 用一个同样的探针窗口复现过：穿透之后一条 mousemove 都收不到）。
 * 主进程每 90ms 广播一次全局光标，用窗口位置换算成窗口内坐标再判命中 —— 这条路稳。
 */
if (window.pet.onCursor) {
  window.pet.onCursor((p) => {
    if (!p || !isFinite(p.x) || !isFinite(p.y)) return
    lastCursor = p
    evaluateCursor()
  })
}

/** 用「最近一次光标位置 + 当前窗口位置」重算命中。窗口跟着主宠走，这一步会反复用到 */
function evaluateCursor() {
  if (pressing || !lastCursor) return
  const cx = lastCursor.x - (window.screenX || 0)
  const cy = lastCursor.y - (window.screenY || 0)
  const inside = cx >= 0 && cy >= 0 && cx <= canvas.clientWidth && cy <= canvas.clientHeight
  setIgnore(!(inside && overSprite(cx, cy)))
}

canvas.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return
  if (!overSprite(e.clientX, e.clientY)) return
  e.preventDefault()
  pressing = true
  pressAt = Date.now()
  holdFired = false
  pressAmp = 1
  try { window.pet.miniHold && window.pet.miniHold(true) } catch { /* 忽略 */ }
  clearTimeout(holdTimer)
  holdTimer = setTimeout(() => {
    if (!pressing) return
    holdFired = true
    pat()
  }, 500)
})

function releasePress() {
  if (!pressing) return
  const held = Date.now() - pressAt
  pressing = false
  clearTimeout(holdTimer)
  try { window.pet.miniHold && window.pet.miniHold(false) } catch { /* 忽略 */ }
  if (holdFired) { holdFired = false; return }

  // 短按：一下跳。320ms 内第二下 → 转个圈（跟主宠双击的「撒爱心」区分开）
  const now = Date.now()
  if (now - lastClickAt < 320) {
    lastClickAt = 0
    spinT0 = now
    localUntil = now + 900
    spawnHearts(2)
    return
  }
  lastClickAt = now
  hop()
  if (Math.random() < 0.45) say(pick(CLICK_LINES))
  if (held > 260) pat()      // 按住不到 0.5 秒也算摸了摸，只是没爱心那么多
}

window.addEventListener('mouseup', (e) => { if (e.button === 0) releasePress() })
window.addEventListener('blur', () => releasePress())
// 鼠标抬在窗口外：主进程照旧走兜底，这里也自己收一下
document.addEventListener('visibilitychange', () => { if (document.hidden) releasePress() })

function stepLocal(dt) {
  if (pressAmp > 0) pressAmp = Math.max(0, pressAmp - dt * 3.2)
  if (!grounded) {
    velY += 1500 * dt
    offY += velY * dt
    if (offY >= 0) { offY = 0; velY = 0; grounded = true }
  }
}

function tick(now) {
  if (!ready) return
  const dt = Math.min(0.05, (now - (tick.last || now)) / 1000)
  tick.last = now
  stepLocal(dt)
  draw(now)
  // 窗口跟着主宠在走、而你的鼠标没动：也必须重判一次命中。
  // 否则「光标明明压在它身上，却一直是穿透的」—— 用户看到的就是「摸不到」。
  if (lastCursor && (window.screenX !== lastWinX || window.screenY !== lastWinY) && now - recheckAt > 60) {
    lastWinX = window.screenX
    lastWinY = window.screenY
    recheckAt = now
    evaluateCursor()
  }
  requestAnimationFrame(tick)
}

// 主宠换姿势 → 这边跟着换（不自己排程，也就不会乱动）
if (window.pet && window.pet.onMirror) {
  window.pet.onMirror((s) => {
    if (!s || typeof s !== 'object') return
    if (typeof s.scale === 'number' && s.scale > 0) scale = s.scale
    // 正在被摸 / 正在摊着：先别跟着换，不然摸到一半突然跟着主宠趴下
    if (Date.now() < localUntil) return
    if (s.clip && s.clip !== clip) {
      clip = s.clip
      clipSince = performance.now()
    }
  })
}

window.addEventListener('resize', () => { resize() })
window.__miniClip = () => clip
window.__miniReady = () => ready && !!pack
window.__miniScale = (v) => { if (typeof v === 'number' && v > 0) scale = v; return scale }
// 自检：不靠真鼠标也能验证「摸得到、摸完有反应」
window.__miniState = () => ({
  ignoring, pressing, pats, hearts: hearts.length, clip,
  say: sayEl && sayEl.classList.contains('on') ? sayEl.textContent : '',
  box: { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h) }
})
/** 从某个横坐标往下找第一个实体像素（CSS y）。自检要一个「一定压在肉上」的点 */
function firstOpaqueY(cx) {
  const sx = Math.max(0, Math.min(canvas.width - 1, Math.floor(cx * dpr)))
  const top = Math.max(0, Math.floor(box.y * dpr))
  const bot = Math.min(canvas.height - 1, Math.ceil((box.y + box.h) * dpr))
  for (let y = top; y <= bot; y++) {
    try {
      if (ctx.getImageData(sx, y, 1, 1).data[3] > 20) return y / dpr
    } catch { return box.y + box.h * 0.5 }
  }
  return box.y + box.h * 0.5
}

/** 摸它身上「一定有的那块」：从头顶往下 24px。趴着/站着/躺着都成立 */
function bodyPoint() {
  const cx = box.x + box.w / 2
  const cy = Math.min(box.y + box.h - 4, firstOpaqueY(cx) + 24)
  return { cx, cy }
}

window.__miniPoke = (zone) => {
  // 不能写死 0.3 那种比例：趴着的时候上半截本来就是空的，
  // 写死的点会测出「正确判成没碰到」—— 那是测错了，不是代码错了。
  const p = bodyPoint()
  const cx = p.cx
  const cy = zone === 'leg' ? firstOpaqueY(cx) + box.h * 0.28 : p.cy
  canvas.dispatchEvent(new MouseEvent('mousemove', { clientX: cx, clientY: cy, bubbles: true }))
  hitAt = 0                    // 自检要一次确定的读数，不吃节流缓存
  return { cx: Math.round(cx), cy: Math.round(cy), over: overSprite(cx, cy) }
}
window.__miniPress = (ms) => {
  const p = bodyPoint()
  const cx = p.cx
  const cy = p.cy
  canvas.dispatchEvent(new MouseEvent('mousedown', { clientX: cx, clientY: cy, button: 0, bubbles: true, cancelable: true }))
  return new Promise((resolve) => {
    setTimeout(() => {
      window.dispatchEvent(new MouseEvent('mouseup', { clientX: cx, clientY: cy, button: 0, bubbles: true }))
      resolve(true)
    }, ms || 620)
  })
}

boot()
