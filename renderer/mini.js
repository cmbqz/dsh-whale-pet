/**
 * 「跟随的那只」——第二只小鲸鱼的渲染器。
 *
 * 为什么不复用 renderer.js：那是一个完整的桌宠（状态机、情绪、余额、面板、走动、
 * 自检钩子全在里面）。为了「多一只」去改它，风险全压在最贵的那份代码上。
 * 这里只做三件事：把帧图画出来、按主宠的状态换帧、跟着窗口走。
 * 它没有自己的脑子 —— 所以永远不会跟主宠打架（两只各走各的会立刻露馅）。
 */

const canvas = document.getElementById('mini')
const ctx = canvas.getContext('2d')

let pack = null          // { meta, frames }
let imgs = {}            // clip -> [Image]
let clip = 'stand'
let clipSince = performance.now()
let fps = 8
let tint = ''
let ready = false
let scale = 0.78         // 相对主宠的缩放（由主宠那边传过来）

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
  const dpr = window.devicePixelRatio || 1
  canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr))
  canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr))
}

function frameOf(name) {
  const arr = imgs[name] || imgs.stand
  if (!arr || !arr.length) return null
  const i = Math.floor((performance.now() - clipSince) / 1000 * fps)
  return arr[((i % arr.length) + arr.length) % arr.length]
}

function draw(now) {
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  const img = frameOf(clip)
  if (!img || !img.complete || !img.naturalWidth) return

  // 底部对齐、按高度装进画布，留一点呼吸空间
  const boxH = canvas.height * 0.96
  const boxW = canvas.width * 0.96
  const k = Math.min(boxH / img.naturalHeight, boxW / img.naturalWidth)
  const w = img.naturalWidth * k
  const h = img.naturalHeight * k
  const x = (canvas.width - w) / 2
  const y = canvas.height - h

  // 呼吸 / 重心：跟主宠同频的轻浮动，不做骨骼
  const t = now / 1000
  const bob = Math.sin(t * 2.1) * canvas.height * 0.006
  const sq = 1 + Math.sin(t * 2.1 + 1.1) * 0.012

  ctx.save()
  if (tint) ctx.filter = tint
  ctx.translate(x + w / 2, y + h + bob)
  ctx.scale(1, sq)
  ctx.drawImage(img, -w / 2, -h, w, h)
  ctx.restore()
}

function tick(now) {
  if (!ready) return
  draw(now)
  requestAnimationFrame(tick)
}

// 主宠换姿势 → 这边跟着换（不自己排程，也就不会乱动）
if (window.pet && window.pet.onMirror) {
  window.pet.onMirror((s) => {
    if (!s || typeof s !== 'object') return
    if (typeof s.scale === 'number' && s.scale > 0) scale = s.scale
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

boot()
