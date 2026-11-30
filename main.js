/**
 * DSH 鲸鱼桌面桌宠 —— 主进程
 *
 * 设计原则（重要）：
 *   1. 全程不调用任何模型。本文件只有「读本地文件」「写本地配置」和「查余额 HTTP 接口」三类行为，
 *      不存在任何 chat/completions 调用，所以挂着不消耗 token。
 *   2. 余额来源三级，自动降级：
 *      a) 用 DSH 存的账号凭据直连 platform.deepseek.com 取钱包（真·实时，DSH 关着也准）
 *         凭据每次刷新都重新读文件，DSH 自己续期后这里自动跟上
 *      b) 若用户另外填了 API key，退一级用 api.deepseek.com/user/balance
 *      c) 都拿不到，读 DSH 插件写的账本 ~/.dsh/.dshw-usage.json（DSH 关着时是最后的值）
 *   3. 不缓存错误、不编数字：读不到就显示「—」，并说明原因。
 *   4. 改 DSH 的配置文件前一定先备份，且提供一键还原（托盘菜单）。
 */

const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, shell, screen, dialog, powerMonitor } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { spawn } = require('node:child_process')

// ── 单实例探针（只由自检拉起，不参与正常启动）────────────────
// 自检要证明「已经有桌宠在跑时，第二个实例真的拿不到锁」，光看代码不算数。
// 这个分支在其余一切之前：拿一次锁、把结果写给自检、立刻退出，全程不开窗口。
if (process.env.PET_LOCK_PROBE) {
  let got = false
  try { got = app.requestSingleInstanceLock() } catch { got = false }
  try { fs.writeFileSync(process.env.PET_LOCK_PROBE, got ? 'got' : 'blocked', 'utf8') } catch { /* 自检自己会超时 */ }
  app.exit(0)
}

// ── 路径常量 ────────────────────────────────────────────────
const HOME = os.homedir()
const DSH_HOME = path.join(HOME, '.dsh')
const LEDGER_FILE = path.join(DSH_HOME, '.dshw-usage.json')   // 小鲸鱼插件写的账本
const CRED_FILE = path.join(DSH_HOME, '.credentials.yaml')    // DSH 存的账号凭据
const PATCH_FILE = path.join(DSH_HOME, 'profiles', 'desktop', 'cordis.patch.yml')
const PATCH_BACKUP = PATCH_FILE + '.pet-backup'               // 桌宠改动前的原始备份
// 配置放用户目录，不放在程序目录：打包后程序可能装在只读位置（Program Files），
// 往自己目录里写文件会失败，也不符合 Windows 习惯。
const LEGACY_CONFIG = path.join(__dirname, 'config.json')
let CONFIG_FILE = null
function configPath() {
  if (!CONFIG_FILE) {
    try { CONFIG_FILE = path.join(app.getPath('userData'), 'config.json') }
    catch { CONFIG_FILE = path.join(HOME, '.dsh-whale-pet', 'config.json') }
  }
  return CONFIG_FILE
}

const DSH_EXE = 'D:\\dsh\\DeepSeek Harness.exe'
const WORKBUDDY_EXE = 'D:\\AI\\WorkBuddy\\WorkBuddy.exe'

// 窗口两档尺寸：收起时只有角色，展开时向左上长出气泡区域。
// 两种尺寸都以「右下角」为锚点，所以切换时角色纹丝不动。
const PET_W = 262            // 收起态基准宽（未缩放）
const PET_H = 340            // 收起态基准高：要给台词气泡留出空间，否则会被窗口切一半
const PANEL_W = 344          // 展开态基准宽
const PANEL_BASE_H = 288     // 展开态 = 气泡底边距(272) + 顶部留白(16) + 气泡实测高度
const REFRESH_MS = 25 * 1000

// ── 连接目标（Agent）────────────────────────────────────────
/**
 * 以前这里是写死的 target: 'dsh' | 'wb'，只能二选一。
 * 现在是一张列表：想连几个就几个，每个有自己的名字和 exe。
 *
 * kind 决定「余额怎么读」：
 *   dsh    → 读 DeepSeek 账本 / 账号直连 / API Key
 *   wb     → 读 WorkBuddy 积分（官方没开放接口，读不到就手填）
 *   custom → 没有可读来源，只用你手填的那个数
 */
const KINDS = ['dsh', 'wb', 'custom']
const MAX_PROFILES = 8

const BUILTIN_PROFILES = [
  { id: 'dsh', name: 'DSH', kind: 'dsh', exe: DSH_EXE },
  { id: 'wb', name: 'WorkBuddy', kind: 'wb', exe: WORKBUDDY_EXE }
]

/**
 * 把外部来的 profile 列表收拾干净：补 id、去重、限制条数、字段类型收窄。
 * 配置是用户能手改的，这里不能假设它一定规整。
 */
function normalizeProfiles(list) {
  const out = []
  if (Array.isArray(list)) {
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue
      const kind = KINDS.includes(raw.kind) ? raw.kind : 'custom'
      let id = typeof raw.id === 'string' ? raw.id.trim() : ''
      if (!id) id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
      if (out.some((p) => p.id === id)) continue          // id 撞了就直接丢，别产生两个同 id
      let exe = typeof raw.exe === 'string' ? raw.exe.trim() : ''
      if (!exe && kind === 'dsh') exe = DSH_EXE
      if (!exe && kind === 'wb') exe = WORKBUDDY_EXE
      const fallbackName = kind === 'dsh' ? 'DSH' : kind === 'wb' ? 'WorkBuddy' : 'Agent'
      const manual = raw.manual && typeof raw.manual === 'object'
        ? { v: Number(raw.manual.v), at: Number(raw.manual.at) || 0 }
        : null
      out.push({
        id,
        name: (typeof raw.name === 'string' && raw.name.trim()) || fallbackName,
        kind,
        exe,
        unit: raw.unit === 'credit' ? 'credit' : 'cny',
        manual: manual && isFinite(manual.v) ? manual : null
      })
      if (out.length >= MAX_PROFILES) break
    }
  }
  if (!out.length) return BUILTIN_PROFILES.map((p) => ({ ...p, unit: 'cny', manual: null }))
  return out
}

// ── 配置 ────────────────────────────────────────────────────
const DEFAULT_CONFIG = {
  ax: null,                // 窗口右下角锚点（null = 首次自动放右下角）
  ay: null,
  apiKey: '',              // 可选：填了就用它直连查余额
  lowBalanceWarn: 2,       // 余额低于此值 → 变红提醒
  dailyBudget: 5,          // 当日花费超过此值 → 变红提醒
  showBubble: true,
  alwaysOnTop: true,
  profiles: BUILTIN_PROFILES.map((p) => ({ ...p, unit: 'cny', manual: null })),
  activeProfile: 'dsh',    // 当前连的是列表里的哪一个（id）
  sound: true,             // 点击/展开的音效（本地合成，不联网）
  say: true,               // 角色会不会冒出小台词
  remind: true,            // 到点提个醒：连着坐满 50 分钟喊你起身喝水；每天 22 点报一句今日小结
  remindEvery: 50,         // 坐多久提醒一次（分钟），托盘里可改
  focusUntil: 0,           // 专注模式截止时间戳：这段时间它不乱跑、不自己换姿势
  scale: 1,                // 角色大小（0.55 ~ 2.0 连续可调，窗口按同一比例缩放）
  roam: true,              // 允许它自己在桌面底部走动（是真的在移动窗口，不是原地抖动）
  // 常用动作：auto = 随它自己；其余值是它「更爱做」的那个姿势。
  // 只在权重上加一档偏好，不是锁死成一个循环——它还是会有别的动作。
  favAction: 'auto',
  // 动静程度：quiet（安静）/ normal（正常）/ lively（活泼）。
  // 要的是「一档管住整体节奏」——写东西时嫌它晃，切安静；闲着想看它折腾，切活泼。
  // 它跟「专注」不重复：专注是「接下来半小时别动」，这个是长期的性格设定。
  temper: 'normal',
  wbCredits: null,         // WorkBuddy 积分：官方没有开放余额接口，读不到时由用户手填
  wbCreditsAt: 0,          // 手填时间
  petName: '小鲸鱼',
  skin: 'whale-maid',      // 当前皮套 id（见 skins/<id>/skin.json）
  lang: 'auto',            // 台词语言：auto（跟系统）/ zh / en / ja
  // ── 让它说话（会花钱的那个功能，默认关）──
  ai: false,               // 关着的时候一句模型都不调，仍然是零 token
  aiDailyLimit: 200,       // 每天最多说多少句（每句 = 一次 API 调用）
  aiCalls: 0,              // 今天已调用次数
  aiSpent: 0,              // 今天它自己花掉的 ¥（按 usage 估，只对官方域名估）
  aiDay: '',               // 上面两个数属于哪一天，跨天自动清零
  aiChats: 0,              // 今天聊了几句（跟台词分开算，台词是它自己说，聊天是你说的）
  // 接口和模型都可以换：只要对方是 OpenAI 兼容的 /chat/completions 就能用
  // （硅基流动、Moonshot、本机 Ollama 的 http://127.0.0.1:11434/v1 都行）。
  aiBaseUrl: 'https://api.deepseek.com',
  aiModel: 'deepseek-chat',
  metAt: 0,                // 第一次运行的时间戳：面板上「一起第 N 天」就靠它
  mini: false              // 再来一只（跟随的小鲸鱼）。默认关：第二只窗口是额外的内存开销
}

const TEMPER_KEYS = ['quiet', 'normal', 'lively']

let config = { ...DEFAULT_CONFIG }

function loadConfig() {
  let migrated = false
  const target = configPath()
  // 第一次启动新版本：把老的、放在程序目录里的配置搬过来
  if (!fs.existsSync(target) && fs.existsSync(LEGACY_CONFIG)) {
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.copyFileSync(LEGACY_CONFIG, target)
      migrated = true
    } catch { /* 搬不过来就用默认值 */ }
  }
  try {
    const raw = JSON.parse(fs.readFileSync(target, 'utf8'))
    config = { ...DEFAULT_CONFIG, ...raw }
    // 兼容旧版存的是左上角坐标 x/y
    if (typeof config.ax !== 'number' && typeof raw.x === 'number' && typeof raw.y === 'number') {
      config.ax = raw.x + PET_W
      config.ay = raw.y + PET_H
      migrated = true
    }
    delete config.x
    delete config.y

    // 旧版只有一个 target: 'dsh' | 'wb' —— 迁成列表，保留用户原来的选择
    const hadTarget = 'target' in raw
    if (!Array.isArray(raw.profiles) || !raw.profiles.length) {
      config.profiles = BUILTIN_PROFILES.map((p) => ({
        ...p,
        unit: 'cny',
        manual: null,
        // 旧版手填的积分只有一个槽，迁到 WorkBuddy 那一档上
        ...(p.kind === 'wb' && raw.wbCredits !== null && raw.wbCredits !== undefined && raw.wbCredits !== ''
          ? { manual: { v: Number(raw.wbCredits), at: Number(raw.wbCreditsAt) || 0 } }
          : {})
      }))
      config.activeProfile = raw.target === 'wb' ? 'wb' : 'dsh'
      migrated = true
    }
    if (hadTarget) { delete config.target; migrated = true }

    config.profiles = normalizeProfiles(config.profiles)
    if (!config.profiles.some((p) => p.id === config.activeProfile)) {
      config.activeProfile = config.profiles[0].id
      migrated = true
    }

    // 旧版本「屏幕滑动没实现」那阵子写进磁盘的 roam:false 是残留，不是用户选的。
    // 只有用户真的自己关过（roamSet=true）才保留 false，否则一律放开走动。
    if (config.roam === false && !raw.roamSet) {
      config.roam = true
      migrated = true
    }

    // 常用动作砍了两项（stretch / supine）：旧配置里存着的话回退成 auto，
    // 不然 UI 上「当前：」会显示成第一个选项，实际选的却是个不存在的动作
    if (config.favAction && !FAV_KEYS.includes(config.favAction)) {
      config.favAction = 'auto'
      migrated = true
    }
    // 动静程度：老配置没有这个字段，默认正常；手改坏了也收回来
    if (!TEMPER_KEYS.includes(config.temper)) { config.temper = 'normal'; if ('temper' in raw) migrated = true }

    // 「一起第 N 天」的起点：老配置里没这个字段，第一次读到就记下这次启动
    if (!Number(config.metAt)) { config.metAt = Date.now(); migrated = true }
    // 配置文件是可以手改的，进来先收拾一遍，别让拼出来的地址是坏的
    const nb = normalizeAiBase(config.aiBaseUrl)
    config.aiBaseUrl = nb || AI_BASE_DEFAULT
    config.aiModel = String(config.aiModel || '').trim().slice(0, 60) || AI_MODEL_DEFAULT
    if (nb !== raw.aiBaseUrl && raw.aiBaseUrl !== undefined) migrated = true
  } catch {
    config = { ...DEFAULT_CONFIG }
  }
  if (migrated) saveConfig()

  // 自检被强杀（超时 / Ctrl+C）时来不及恢复，会在用户目录留下一个回滚点。
  // 这里把它兑现，免得用户下次打开看到一片「—」（停在 WorkBuddy 档上）。
  try {
    const rb = path.join(path.dirname(target), 'selftest-rollback.json')
    if (fs.existsSync(rb)) {
      try {
        const snap = JSON.parse(fs.readFileSync(rb, 'utf8'))
        if (snap && snap.activeProfile && config.profiles.some((p) => p.id === snap.activeProfile) &&
          config.activeProfile !== snap.activeProfile) {
          config.activeProfile = snap.activeProfile
          saveConfig()
        }
      } finally {
        fs.unlinkSync(rb)      // 不管内容好坏，都只兑现一次
      }
    }
  } catch { /* 回滚点坏了就当没有 */ }
}

function saveConfig() {
  try {
    const f = configPath()
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, JSON.stringify(config, null, 2), 'utf8')
  } catch { /* 配置写不进去不影响主流程 */ }
}

// ── 情绪存档 ────────────────────────────────────────────────
// 单独一个文件，不塞进 config.json：情绪几十秒就变一次，走 updateConfig 会
// 连带广播 config:changed（重排窗口、重刷菜单），纯属浪费。
// 只存三个量和时间戳，读的时候按离线时长衰减 —— 关掉一晚上再打开，
// 它不该还记着昨天被你摸了多少次。
const MOOD_FILE = () => path.join(path.dirname(configPath()), 'mood.json')
let moodSaveTimer = null
let moodPending = null

function readMood() {
  try {
    const raw = JSON.parse(fs.readFileSync(MOOD_FILE(), 'utf8'))
    return {
      pet: Number(raw.pet) || 0,
      annoy: Number(raw.annoy) || 0,
      bore: Number(raw.bore) || 0,
      // 累计摸头次数：只增不减，用来算亲密度等级。
      // 它跟情绪不一样 —— 情绪过一夜会淡，这个是你真的摸过多少下。
      pats: Math.max(0, Math.floor(Number(raw.pats) || 0)),
      at: Number(raw.at) || 0
    }
  } catch {
    return null
  }
}

function writeMood(m) {
  moodPending = m
  clearTimeout(moodSaveTimer)
  // 拖动/抚摸是高频事件，攒 3 秒再落盘
  moodSaveTimer = setTimeout(() => {
    const data = moodPending
    moodPending = null
    if (!data) return
    try {
      const f = MOOD_FILE()
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, JSON.stringify({ ...data, at: Date.now() }), 'utf8')
    } catch { /* 写不进去不影响主流程 */ }
  }, 3000)
}

/** 托盘里改设置：存盘 + 刷新菜单 + 通知界面 */
function updateConfig(patch) {
  const focusChanged = patch && 'focusUntil' in patch && Number(patch.focusUntil) !== Number(config.focusUntil)
  const scaleChanged = patch && 'scale' in patch && Number(patch.scale) !== Number(config.scale)
  config = { ...config, ...patch }
  saveConfig()
  if (tray) tray.setContextMenu(buildTrayMenu())
  if (focusChanged) scheduleFocusMenuRefresh()
  if (win && !win.isDestroyed()) {
    try { win.webContents.send('config:changed', { ...config }) } catch { /* 忽略 */ }
    applyBounds(expanded)      // 改了大小立刻按新尺寸重排，不用等下次切换
  }
  // 第二只跟着主宠一起放大缩小，别出现「大的旁边站个小的」那种错位感
  if (scaleChanged && miniWin && !miniWin.isDestroyed()) {
    const sz = miniSize()
    try { miniWin.setSize(sz.w, sz.h, false) } catch { /* 忽略 */ }
  }
}

// 托盘那行「专注中 · 还剩 X 分」是拼死的字符串，不刷新就一直是旧数字。
// 不搞每秒滴答，只在「到点」和「中途几个整点」各刷一次，够用了。
let focusRefreshTimer = null
function scheduleFocusMenuRefresh() {
  if (focusRefreshTimer) { clearTimeout(focusRefreshTimer); focusRefreshTimer = null }
  const left = focusLeftMs()
  if (left <= 0) return
  // 到点那次必须刷（标签要从「专注中」变回「别乱跑」）；
  // 中途每 5 分钟刷一次，让「还剩几分钟」大致跟得上。
  const next = left > 5 * 60000 ? 5 * 60000 : left + 50
  focusRefreshTimer = setTimeout(() => {
    focusRefreshTimer = null
    if (tray && !tray.isDestroyed()) { try { tray.setContextMenu(buildTrayMenu()) } catch { /* 忽略 */ } }
    if (focusLeftMs() > 0) scheduleFocusMenuRefresh()
  }, next)
  focusRefreshTimer.unref?.()
}

// ── 皮套（skin pack）────────────────────────────────────────
/**
 * 一个皮套 = 一个目录 + 一份 skin.json + 若干姿势帧图。
 * 目录放两处：
 *   - 程序自带的 skins/（随包分发，只读）
 *   - 用户目录 ~/.dsh-whale-pet/skins/（用户自己丢进来就能用，优先级更高）
 *
 * skin.json 的 clips 是「姿势名 → 帧文件数组」：
 *   只给一张帧 = 单图皮套，动作靠渲染层的分段变形做（兼容旧素材）；
 *   给多张     = 序列帧皮套，按 fps 循环播放，这才是真姿势。
 *
 * 图不直接用 file:// 交给页面：用户皮套在 %APPDATA% 下，跟页面不同目录，
 * 会被 CSP 挡掉。所以主进程读成 data URL 再传过去。
 */
const SKIN_BUILTIN_DIR = path.join(__dirname, 'skins')
const SKIN_USER_DIR = path.join(HOME, '.dsh-whale-pet', 'skins')
const SKIN_FILE_MAX = 12 * 1024 * 1024     // 单张图上限，避免有人丢个百兆图进来卡死

function skinRoots() {
  return [
    { dir: SKIN_BUILTIN_DIR, builtin: true },
    { dir: SKIN_USER_DIR, builtin: false }
  ]
}

function readSkinAt(dir) {
  const f = path.join(dir, 'skin.json')
  try {
    if (!fs.existsSync(f)) return null
    const m = JSON.parse(fs.readFileSync(f, 'utf8'))
    if (!m || typeof m !== 'object') return null
    // 「派生皮套」可以不写 clips，只写 base + tint，帧文件从基座皮套借
    const base = typeof m.base === 'string' && m.base ? m.base : null
    if (!base && (!m.clips || typeof m.clips !== 'object' || !m.clips.stand)) return null
    return {
      id: String(m.id || path.basename(dir)),
      name: String(m.name || m.id || path.basename(dir)),
      author: String(m.author || ''),
      desc: String(m.desc || ''),
      fps: Number(m.fps) > 0 ? Math.min(30, Number(m.fps)) : 8,
      crop: m.crop !== false,
      tint: m.tint && typeof m.tint === 'object' ? m.tint : null,
      touch: m.touch && typeof m.touch === 'object' ? m.touch : null,
      clips: m.clips && typeof m.clips === 'object' ? m.clips : null,
      base,
      dir,
      builtin: false
    }
  } catch { return null }
}

/** 扫两个目录。用户目录的同 id 皮套覆盖内置的，方便本地改一版先试 */
function listSkins() {
  const seen = new Map()
  for (const root of skinRoots()) {
    let entries = []
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true })
    } catch { continue }
    for (const e of entries) {
      if (!e.isDirectory()) continue
      const m = readSkinAt(path.join(root.dir, e.name))
      if (!m) continue
      m.builtin = root.builtin
      if (!seen.has(m.id) || !root.builtin) seen.set(m.id, m)
    }
  }
  const all = [...seen.values()]
  // 派生皮套：帧文件、目录都从基座借，自己只负责配色和名字。
  // 这样「换个配色」不用把几十兆帧图复制一遍。
  for (const s of all) {
    if (!s.base || (s.clips && s.clips.stand)) continue
    const src = all.find(b => b.id === s.base && b !== s)
    if (!src) continue
    s.clips = src.clips
    s.dir = src.dir
    s.fps = s.fps || src.fps
  }
  return all
}

function findSkin(id) {
  const all = listSkins()
  return all.find(s => s.id === id) || all.find(s => s.builtin) || all[0] || null
}

/** 帧列表兼容三种写法：[...]、{frames:[...]}、'a.png' */
function clipFrames(clip) {
  if (Array.isArray(clip)) return clip
  if (clip && Array.isArray(clip.frames)) return clip.frames
  if (typeof clip === 'string') return [clip]
  return []
}

function toDataUrl(file) {
  try {
    const st = fs.statSync(file)
    if (!st.isFile() || st.size > SKIN_FILE_MAX || st.size === 0) return null
    const ext = path.extname(file).toLowerCase()
    const mime = (ext === '.jpg' || ext === '.jpeg') ? 'image/jpeg'
      : ext === '.webp' ? 'image/webp'
        : ext === '.gif' ? 'image/gif'
          : 'image/png'
    return 'data:' + mime + ';base64,' + fs.readFileSync(file).toString('base64')
  } catch { return null }
}

/** 列表用的缩略图：先缩到 96px 再转，别把整张大图搬进面板 */
function skinThumb(meta) {
  try {
    const first = clipFrames(meta.clips.stand)[0]
    if (!first) return null
    const p = path.join(meta.dir, first)
    if (!fs.existsSync(p)) return null
    const img = nativeImage.createFromPath(p)
    if (img.isEmpty()) return null
    return img.resize({ width: 96, quality: 'good' }).toDataURL()
  } catch { return null }
}

/** 读一整个皮套：元数据 + 每个姿势的帧图。缺的姿势回落 stand */
function loadSkinPack(id) {
  const meta = findSkin(id)
  if (!meta) return null
  const frames = {}
  const missing = []
  for (const [clip, raw] of Object.entries(meta.clips)) {
    const urls = clipFrames(raw)
      .map(f => toDataUrl(path.resolve(meta.dir, f)))
      .filter(Boolean)
    if (urls.length) frames[clip] = urls
    else missing.push(clip)
  }
  if (!frames.stand) return null
  for (const clip of Object.keys(meta.clips)) {
    if (!frames[clip]) frames[clip] = frames.stand
  }
  const { clips, dir, base, ...clean } = meta
  return { meta: clean, frames, missing }
}

ipcMain.handle('skin:list', () => listSkins().map(s => {
  // 「多帧」= 任意一个姿势真的给了多张图，才是序列帧皮套
  let maxFrames = 0
  for (const c of Object.values(s.clips)) maxFrames = Math.max(maxFrames, clipFrames(c).length)
  return {
    id: s.id, name: s.name, author: s.author, desc: s.desc,
    builtin: s.builtin, multi: maxFrames > 1, frames: maxFrames,
    tint: s.tint, thumb: skinThumb(s)
  }
}))

ipcMain.handle('skin:load', (_e, id) => {
  try { return loadSkinPack(typeof id === 'string' && id ? id : config.skin) }
  catch (err) { console.error('皮套加载失败', err); return null }
})

ipcMain.handle('skin:set', (_e, id) => {
  const meta = findSkin(String(id || ''))
  if (!meta) return { ok: false, error: '找不到这个皮套' }
  updateConfig({ skin: meta.id })
  return { ok: true, id: meta.id, name: meta.name }
})

ipcMain.on('skin:open-folder', () => {
  try {
    fs.mkdirSync(SKIN_USER_DIR, { recursive: true })
    shell.openPath(SKIN_USER_DIR)
  } catch { /* 打不开就算了，不影响主流程 */ }
})

/** 导入一张图当快速皮套：建目录、存图、写一份单帧 skin.json */
ipcMain.handle('skin:import', async () => {
  let picked = null
  try {
    const r = await dialog.showOpenDialog({
      title: '选一张角色图（背景透明或纯白都行）',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['png', 'webp', 'jpg', 'jpeg'] }]
    })
    if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true }
    picked = r.filePaths[0]
  } catch { return { ok: false, error: '打不开文件选择框' } }

  try {
    const st = fs.statSync(picked)
    if (st.size > SKIN_FILE_MAX) return { ok: false, error: '图太大了（超过 12MB）' }
    const base = path.basename(picked, path.extname(picked)).replace(/[\\/:*?"<>|]/g, '_').slice(0, 24) || '自选'
    const id = 'user-' + Date.now().toString(36)
    const dir = path.join(SKIN_USER_DIR, id)
    fs.mkdirSync(dir, { recursive: true })
    const ext = path.extname(picked).toLowerCase() || '.png'
    fs.copyFileSync(picked, path.join(dir, 'stand' + ext))
    const clip = ['stand' + ext]
    const manifest = {
      id,
      name: base,
      author: '我',
      version: '1.0.0',
      desc: '导入的图片',
      fps: 8,
      crop: true,
      touch: { head: [0.28, 0.0, 0.44, 0.26], body: [0.26, 0.28, 0.48, 0.42] },
      clips: {
        stand: clip, prone: clip, supine: clip, sleep: clip, crawl: clip, lift: clip
      }
    }
    fs.writeFileSync(path.join(dir, 'skin.json'), JSON.stringify(manifest, null, 2), 'utf8')
    updateConfig({ skin: id })
    return { ok: true, id, name: base }
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) }
  }
})

// ── 北京时间与峰谷价 ────────────────────────────────────────
// 规则（与 DSH 官方鲸鱼插件 dsh-whale-widget 同源，均出自官方定价页
// https://api-docs.deepseek.com/zh-cn/quick_start/pricing）：
//   高峰：北京时间 周一至周五（不含中国法定节假日）9:00-12:00、14:00-18:00
//   其余：包括周末、调休上班的周末、以及法定节假日全天 —— 一律按空闲（谷）价
// 时间线：2026-08-17 峰谷定价实施 → 08-23 周末全天谷价 → 09-19 补充「法定节假日全天谷价」
const PEAK_WINDOWS = [[9, 12], [14, 18]]

// 法定节假日（放假的日期）。只列「放假」的日子，调休上班日都落在周末，
// 按「周末也算谷价」的规则天然成立，不用单列。
// 依据：《国务院办公厅关于 2026 年部分节假日安排的通知》（国办发明电〔2025〕7 号）
// ⚠️ 每年 11 月国务院发布次年安排后，这里必须补上下一年的日期。
//    表里没有的年份不判节假日（退回「周末 + 时段」的默认规则），
//    宁可少算一点谷价，也不会把「工作日放假」误报成高峰。
const HOLIDAY_VALLEY = {
  '2026-01-01': 1, '2026-01-02': 1, '2026-01-03': 1, // 元旦 1/1-1/3（1/4 周日上班）
  '2026-02-15': 1, '2026-02-16': 1, '2026-02-17': 1, // 春节 2/15-2/23
  '2026-02-18': 1, '2026-02-19': 1, '2026-02-20': 1,
  '2026-02-21': 1, '2026-02-22': 1, '2026-02-23': 1,
  '2026-04-04': 1, '2026-04-05': 1, '2026-04-06': 1, // 清明
  '2026-05-01': 1, '2026-05-02': 1, '2026-05-03': 1, // 劳动节 5/1-5/5（5/9 周六上班）
  '2026-05-04': 1, '2026-05-05': 1,
  '2026-06-19': 1, '2026-06-20': 1, '2026-06-21': 1, // 端午
  '2026-09-25': 1, '2026-09-26': 1, '2026-09-27': 1, // 中秋
  '2026-10-01': 1, '2026-10-02': 1, '2026-10-03': 1, // 国庆 10/1-10/7
  '2026-10-04': 1, '2026-10-05': 1, '2026-10-06': 1, '2026-10-07': 1
  // 2027 年安排发布后在此追加，格式同上
}

function beijingNow(now = new Date()) {
  return new Date(now.getTime() + (now.getTimezoneOffset() + 480) * 60000)
}

/** 北京时间的 YYYY-MM-DD（用来查节假日表） */
function bjDayKey(bj) {
  return bj.getFullYear() + '-' + pad2(bj.getMonth() + 1) + '-' + pad2(bj.getDate())
}

function isPeakAt(bj) {
  // 法定节假日全天按谷价（含工作日放假）
  if (HOLIDAY_VALLEY[bjDayKey(bj)]) return false
  const day = bj.getDay()
  if (day === 0 || day === 6) return false
  const h = bj.getHours() + bj.getMinutes() / 60
  return PEAK_WINDOWS.some(([from, to]) => h >= from && h < to)
}

function minutesToSwitch(now = new Date()) {
  const startPeak = isPeakAt(beijingNow(now))
  for (let m = 1; m <= 60 * 24 * 8; m++) {
    const t = new Date(now.getTime() + m * 60000)
    if (isPeakAt(beijingNow(t)) !== startPeak) return m
  }
  return 0
}

/**
 * 北京墙上时间 → 真实 epoch。
 * bj 是「本地字段正好等于北京墙上时间」的 Date，反推真实时刻要减掉那段平移量。
 * 用 t.getTimezoneOffset() 而不是 now 的，是为了跨夏令时边界时也对得上。
 */
function bjWallToEpoch(bj, h, mi) {
  const t = new Date(bj.getFullYear(), bj.getMonth(), bj.getDate(), h, mi, 0, 0)
  return t.getTime() - (t.getTimezoneOffset() + 480) * 60000
}

/** 谷时到底是哪一种「不上班」——胶囊上写「午休 / 下班了 / 周末休息」全靠它 */
function valleyKindAt(bj) {
  if (HOLIDAY_VALLEY[bjDayKey(bj)]) return 'holiday'
  const day = bj.getDay()
  if (day === 0 || day === 6) return 'weekend'
  const h = bj.getHours() + bj.getMinutes() / 60
  if (h < 7) return 'night'      // 凌晨：它在睡觉，不是在「等上班」
  if (h < 9) return 'before'
  if (h < 14) return 'lunch'     // 只有 12:00-14:00 会走到这里
  return 'after'                 // 18:00 之后
}

function pricingState(now = new Date()) {
  const bj = beijingNow(now)
  const peak = isPeakAt(bj)
  const out = {
    peak,
    minutesToSwitch: minutesToSwitch(now),
    // 谷时才有意义；峰时段是 null
    valleyKind: peak ? null : valleyKindAt(bj)
  }
  // 当前这一班的起止时刻：渲染层拿它自己按 Date.now() 算进度，
  // 不必等下一次轮询才动，条子才能一秒一格地走
  if (peak) {
    const h = bj.getHours() + bj.getMinutes() / 60
    for (const [from, to] of PEAK_WINDOWS) {
      if (h >= from && h < to) {
        out.shiftStart = bjWallToEpoch(bj, from, 0)
        out.shiftEnd = bjWallToEpoch(bj, to, 0)
        break
      }
    }
  }
  return out
}

// ── 账本读取 ────────────────────────────────────────────────
const pad2 = (n) => String(n).padStart(2, '0')
const dayKey = (d) => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())

/** 纯函数：给定账本事件，算其中落在高峰时段的花费。
 *  口径只写这一份 —— 面板上的「峰时贵了多少」和自检用的是同一段逻辑。 */
function peakSpendOf(events) {
  let sum = 0
  for (const e of (Array.isArray(events) ? events : [])) {
    const ts = Number(e && e.ts)
    if (ts > 0 && isPeakAt(beijingNow(new Date(ts)))) sum += Number(e.cost) || 0
  }
  return sum
}

function readLedger() {
  try {
    const raw = JSON.parse(fs.readFileSync(LEDGER_FILE, 'utf8'))
    const stat = fs.statSync(LEDGER_FILE)
    const ageSec = Math.round((Date.now() - stat.mtimeMs) / 1000)

    const events = Array.isArray(raw.events) ? raw.events : []
    const today = raw.date || null
    const todayEvents = events.filter((e) => e.day === today)
    const last = events.length ? events[events.length - 1] : null

    // 今日按模型拆分（谁在花我的钱）
    const acc = new Map()
    for (const e of todayEvents) {
      const key = e.model || '未知模型'
      const row = acc.get(key) || { model: key, tokens: 0, cost: 0, count: 0 }
      row.tokens += Number(e.tokens || 0)
      row.cost += Number(e.cost || 0)
      row.count += 1
      acc.set(key, row)
    }
    const todayByModel = [...acc.values()].sort((a, b) => b.cost - a.cost)

    // 峰时到底花了多少：账本每条记录都带 ts，按它反推当时是峰还是谷。
    // 峰价正好是谷价的 2 倍（输入/输出/命中三档都是），所以「这部分挪到谷时」
    // 省下的钱就是它的一半 —— 这是算出来的，不是估的。
    const peakCost = peakSpendOf(todayEvents)

    // 近 7 天趋势
    const history = (raw.history && typeof raw.history === 'object') ? raw.history : {}
    const week = []
    for (let i = 6; i >= 0; i--) {
      const d = new Date()
      d.setDate(d.getDate() - i)
      const k = dayKey(d)
      week.push({ day: k, label: k.slice(5).replace('-', '/'), cost: Number(history[k] || 0) })
    }

    return {
      balance: typeof raw.lastBalance === 'number' ? raw.lastBalance : null,
      todayUsage: typeof raw.todayUsage === 'number' ? raw.todayUsage : null,
      day: today,
      lastTurnTokens: last ? Number(last.tokens || 0) : null,
      lastTurn: last
        ? { tokens: Number(last.tokens || 0), cost: Number(last.cost || 0), model: last.model || '未知', at: Number(last.ts || 0) }
        : null,
      turnCount: todayEvents.length,
      todayByModel,
      // 今日高峰时段花掉的钱，以及「挪到谷时能省多少」= 一半
      peakCost,
      peakSaving: peakCost / 2,
      recentEvents: events.slice(-8).reverse().map((e) => ({
        ts: Number(e.ts || 0),
        model: e.model || '未知',
        tokens: Number(e.tokens || 0),
        cost: Number(e.cost || 0)
      })),
      week,
      source: 'ledger',
      ageSec,
      stale: ageSec > 600
    }
  } catch {
    return {
      balance: null, todayUsage: null, source: 'none',
      lastTurn: null, turnCount: 0, todayByModel: [], recentEvents: [], week: [],
      peakCost: 0, peakSaving: 0,
      error: '还没读到 DSH 的账本（DSH 没跑过或插件没装）'
    }
  }
}

// ── 账号凭据直连平台（真·实时，不依赖 DSH 在运行）──────────
/**
 * 从 DSH 的凭据文件里取出账号 token。
 * 注意：这是 DSH 自己的登录态，只在本机内存里用，绝不写日志、绝不外发，
 * 请求目标被硬编码为 platform.deepseek.com 一个域名。
 * 每次刷新都重读文件，DSH 续期后这里自然拿到新 token。
 */
function readAccountToken() {
  let text
  try { text = fs.readFileSync(CRED_FILE, 'utf8') } catch { return null }

  const lines = text.split(/\r?\n/)
  let inBlock = false
  let blockIndent = -1
  for (const line of lines) {
    if (!inBlock) {
      if (/^\s*deepseek-account-platform\/default:\s*$/.test(line)) {
        inBlock = true
        blockIndent = (line.match(/^\s*/) || [''])[0].length
      }
      continue
    }
    // 已经出了这个块（同级或更浅的缩进）就停
    if (line.trim() && (line.match(/^\s*/) || [''])[0].length <= blockIndent) break
    const m = line.match(/^\s*token:\s*["']?([^"'\s]+)["']?\s*$/)
    if (m) return m[1]
  }
  return null
}

const PLATFORM_SUMMARY = 'https://platform.deepseek.com/api/v0/users/get_user_summary'

/** 用账号 token 直接问平台要钱包余额。查余额不计费、不耗 token。 */
async function fetchBalanceByAccountToken() {
  const token = readAccountToken()
  if (!token) return null

  try {
    const res = await fetch(PLATFORM_SUMMARY, {
      // 关键：账号 token 用 x-dsh-auth-token 头，且不能加 Bearer 前缀。
      // 用 Authorization: Bearer 会被平台判成无效 token（40003）。
      headers: { 'x-dsh-auth-token': token, accept: 'application/json' },
      signal: AbortSignal.timeout(12000)
    })
    if (res.status === 401 || res.status === 403) {
      return { error: '账号凭据已失效，打开一次 DSH 重新登录即可' }
    }
    if (!res.ok) return { error: '平台接口 HTTP ' + res.status }

    const body = await res.json()
    if (body && body.code !== 0) {
      if (body.code === 40003) return { error: '账号凭据已失效，打开一次 DSH 重新登录即可' }
      return { error: '平台返回：' + (body.msg || ('code ' + body.code)) }
    }
    const d = body && body.data && body.data.biz_data
    if (!d) return { error: '平台没返回钱包数据' }

    const sumOf = (arr) => (Array.isArray(arr)
      ? arr.filter((w) => String(w.currency || 'CNY').toUpperCase() === 'CNY')
        .reduce((s, w) => s + Number(w.balance || 0), 0)
      : 0)

    const toppedUp = sumOf(d.normal_wallets)   // 充值余额
    const granted = sumOf(d.bonus_wallets)     // 赠送余额
    const costRow = Array.isArray(d.total_costs)
      ? d.total_costs.find((c) => String(c.currency || 'CNY').toUpperCase() === 'CNY')
      : null

    return {
      balance: toppedUp + granted,
      toppedUp,
      granted,
      totalCost: costRow ? Number(costRow.amount) : null,
      source: 'account'
    }
  } catch (err) {
    return { error: '请求失败：' + String(err.message || err).slice(0, 60) }
  }
}

async function fetchBalanceFromApi() {
  if (!config.apiKey) return null
  try {
    const res = await fetch('https://api.deepseek.com/user/balance', {
      headers: { Authorization: 'Bearer ' + config.apiKey },
      signal: AbortSignal.timeout(12000)
    })
    if (!res.ok) return { error: 'API key 无效或已过期（HTTP ' + res.status + '）' }
    const data = await res.json()
    const infos = Array.isArray(data.balance_infos) ? data.balance_infos : []
    const cny = infos.find((w) => String(w.currency).toUpperCase() === 'CNY') || infos[0]
    if (!cny) return { error: '接口没返回余额钱包' }
    return {
      balance: Number(cny.total_balance),
      toppedUp: Number(cny.topped_up_balance),
      granted: Number(cny.granted_balance),
      source: 'api'
    }
  } catch (err) {
    return { error: '请求失败：' + String(err.message || err).slice(0, 60) }
  }
}

// ── 让它说话（唯一会花钱的功能，默认关闭）──────────────────
/**
 * 这个程序原本的卖点是「零 token」。这是唯一会破坏它的功能，所以设计成：
 *   · 默认关（config.ai = false），关着一句都不调
 *   · 只能手动开、随时能关
 *   · 每天有调用上限（config.aiDailyLimit），超了就退回本地台词
 *   · 每次调用估出花了多少钱，面板上实时显示「它自己花了 ¥0.00x」
 *
 * 为什么要 API Key、不能用 DSH 的登录态（实测过，不是猜的）：
 *   DSH 存在 ~/.dsh/.credentials.yaml 里的是**平台会话 token**，只能带
 *   x-dsh-auth-token 头调 platform.deepseek.com 的网页接口（查余额）；
 *   api.deepseek.com 的 /chat/completions 只认 Bearer + API Key，
 *   拿会话 token 去调会直接被挡回来。官方没有开放「用账号身份调模型」。
 */
const AI_MODEL_DEFAULT = 'deepseek-chat'
const AI_BASE_DEFAULT = 'https://api.deepseek.com'
// DeepSeek 官方价（元 / 百万 token），[谷价, 峰价]。Flash 档：命中 0.02/0.04、未命中 1/2、输出 4/8
const AI_PRICE = { hit: [0.02, 0.04], miss: [1, 2], out: [4, 8] }

/**
 * 把用户填的接口地址收拾成「能拼 /chat/completions」的样子：
 *   api.deepseek.com                     → https://api.deepseek.com
 *   http://127.0.0.1:11434/v1/           → http://127.0.0.1:11434/v1   （本机服务保留 http）
 *   https://x.com/v1/chat/completions    → https://x.com/v1            （整条路径贴进来也认）
 * 返回空串 = 认不出来，调用方一律回退默认地址，绝不拿坏地址去发请求。
 */
function normalizeAiBase(v) {
  let s = String(v == null ? '' : v).trim().replace(/\s+/g, '')
  if (!s) return ''
  if (!/^https?:\/\//i.test(s)) {
    // 别的协议（ftp:// file:// 之类）看着像地址其实调不通，直接认不出来退回默认
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return ''
    // 本机跑的（Ollama / LM Studio / vLLM）几乎都是 http，公网按 https
    const local = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:|\/|$)/i.test(s)
    s = (local ? 'http://' : 'https://') + s
  }
  let u
  try { u = new URL(s) } catch { return '' }
  if (!/^https?:$/.test(u.protocol) || !u.hostname) return ''
  let p = u.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '')
  return (u.origin + p).replace(/\/+$/, '')
}

function aiBase() { return normalizeAiBase(config.aiBaseUrl) || AI_BASE_DEFAULT }
function aiModelName() { return String(config.aiModel || '').trim().slice(0, 60) || AI_MODEL_DEFAULT }
/** 只有官方域名才敢按官方价目表算钱；第三方 / 本机一律不估，免得报一个假数字给你 */
function aiIsOfficial() {
  try { return new URL(aiBase()).host === 'api.deepseek.com' } catch { return false }
}

// 上一次没成功的原因。摊在面板上 —— 不然你只会看到「它不说话」，不知道是 Key 错了还是网断了。
let aiLastErr = null
function aiNoteErr(msg) { aiLastErr = { msg: String(msg || '').slice(0, 120), at: Date.now() } }

// 对话历史：只放在内存里，关掉程序就没了。你说的话不该留在磁盘上。
let aiHistory = []
const AI_CHAT_TURNS = 6      // 每次只带最近 6 轮，带太多纯烧钱
let aiChatAt = 0

function aiResetIfNewDay() {
  const d = dayKey(new Date())
  if (config.aiDay === d) return
  config.aiDay = d
  config.aiCalls = 0
  config.aiSpent = 0
  config.aiChats = 0
  aiHistory.length = 0            // 跨天了，昨天聊的就不带了
  saveConfig()
}

/** 估算这一次调用花了多少钱（按 usage 的 token 数 × 当前时段单价） */
function aiCostOf(usage) {
  const peak = isPeakAt(beijingNow())
  const k = peak ? 1 : 0
  const hit = Number(usage.prompt_cache_hit_tokens || 0)
  const miss = Number(usage.prompt_cache_miss_tokens != null
    ? usage.prompt_cache_miss_tokens
    : (usage.prompt_tokens || 0) - hit)
  const out = Number(usage.completion_tokens || 0)
  const c = (hit * AI_PRICE.hit[k] + miss * AI_PRICE.miss[k] + out * AI_PRICE.out[k]) / 1e6
  return Math.max(0, c)
}

function aiTokensOf(usage) {
  const hit = Number(usage.prompt_cache_hit_tokens || 0)
  return Math.max(0, Number(usage.prompt_tokens || 0) + Number(usage.completion_tokens || 0) - hit)
}

let aiLastAt = 0

/** 人设：台词和对话共用一套，免得两处说法不一样（一处叫小鲸鱼、一处叫 AI 助手就很难看） */
function aiSystemPrompt(ctx) {
  const langName = ctx.lang === 'en' ? 'English' : ctx.lang === 'ja' ? 'Japanese' : '简体中文'
  return [
    '你是一只住在 Windows 桌面角落的鲸鱼女仆桌宠，名字叫小鲸鱼。',
    '你在帮主人盯着' + (ctx.agentName || 'DeepSeek') + '的' + (ctx.unit === 'credit' ? '积分' : '余额') + '。',
    '说话风格：慵懒、嘴硬心软、有点小脾气但不刻薄，不说敬语，不用颜文字，不解释自己是 AI。',
    '每次只回一句话，不超过 22 个汉字（英文不超过 14 个词），不加引号，不换行。',
    '语言：' + langName + '。'
  ].join('\n')
}

/** 它知道的「现场事实」：余额、今日花费、预算、时段、心情 */
function aiFacts(ctx) {
  const money = (v) => (typeof v === 'number'
    ? (ctx.unit === 'credit' ? Math.round(v) + ' 积分' : '¥' + v.toFixed(2))
    : '未知')
  return [
    '当前余额：' + money(ctx.balance),
    '今日已用：' + money(ctx.todayUsage),
    '今日预算：' + money(ctx.dailyBudget),
    '时段：' + (ctx.peak ? '高峰价' : '谷价'),
    '心情：' + (ctx.mood || 'calm'),
    '刚刚发生：' + (ctx.event || '没什么特别的事')
  ].join('\n')
}

/**
 * 让模型说一句话。
 * ctx 由渲染层给：余额、今日花费、时段、心情、刚发生了什么。
 * 失败一律返回 ok:false，调用方回落本地台词 —— 断网也不该让桌宠哑掉。
 */
async function aiAsk(payload) {
  if (!config.ai) return { ok: false, error: 'off' }
  if (!config.apiKey) { aiNoteErr('没填 API Key'); return { ok: false, error: 'no-key' } }
  aiResetIfNewDay()
  if ((config.aiCalls || 0) >= (config.aiDailyLimit || 200)) {
    return { ok: false, error: 'limit', calls: config.aiCalls, spent: config.aiSpent }
  }
  // 两次之间至少隔 12 秒：防手贱连点把额度刷光
  if (Date.now() - aiLastAt < 12000) return { ok: false, error: 'too-soon' }

  const base = aiBase()
  const model = aiModelName()
  const ctx = (payload && payload.ctx) || {}
  const scene = (payload && payload.scene) || 'idle'
  const sys = aiSystemPrompt(ctx)
  const facts = aiFacts(ctx)

  try {
    const res = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + config.apiKey
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: sys },
          { role: 'user', content: facts + '\n\n场景：' + scene + '\n用一句话回应。' }
        ],
        max_tokens: 60,
        temperature: 1.1,
        stream: false
      }),
      signal: AbortSignal.timeout(15000)
    })
    if (!res.ok) {
      const t = await res.text().catch(() => '')
      const err = 'HTTP ' + res.status + ' ' + t.replace(/\s+/g, ' ').slice(0, 80)
      aiNoteErr(err)
      return { ok: false, error: err }
    }
    const body = await res.json()
    const text = body && body.choices && body.choices[0] && body.choices[0].message
      ? String(body.choices[0].message.content || '').trim().replace(/^["'「]|["'」]$/g, '')
      : ''
    if (!text) { aiNoteErr('模型返回空内容'); return { ok: false, error: 'empty' } }

    // 第三方接口不知道价目表 → 不估钱（cost:null），只报 token，界面照实说
    const official = aiIsOfficial()
    const cost = official ? aiCostOf(body.usage || {}) : null
    const tokens = aiTokensOf(body.usage || {})
    config.aiCalls = (config.aiCalls || 0) + 1
    if (cost != null) config.aiSpent = Number(((config.aiSpent || 0) + cost).toFixed(6))
    saveConfig()
    aiLastAt = Date.now()
    aiLastErr = null
    return { ok: true, text: text.slice(0, 80), cost, official, tokens, calls: config.aiCalls, spent: config.aiSpent }
  } catch (err) {
    const msg = String(err && err.message || err).slice(0, 80)
    aiNoteErr(msg)
    return { ok: false, error: msg }
  }
}

/**
 * 「试一下」：真发一次最小请求（max_tokens 4，十几个 token），当场告诉你通没通、多快、错在哪。
 * 不计进每天 200 句里、也不累加「它自己花了多少」—— 这是你手动点的诊断，不是它自己浪。
 * 它仍然是真实调用，所以真的会花掉几分钱（十几个 token，约 ¥0.0000x）。
 */
async function aiProbe() {
  if (!config.apiKey) { aiNoteErr('没填 API Key'); return { ok: false, error: 'no-key' } }
  const base = aiBase()
  const model = aiModelName()
  const t0 = Date.now()
  try {
    const res = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.apiKey },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 4,
        temperature: 0,
        stream: false
      }),
      signal: AbortSignal.timeout(12000)
    })
    const ms = Date.now() - t0
    if (!res.ok) {
      const t = await res.text().catch(() => '')
      const err = 'HTTP ' + res.status + ' ' + t.replace(/\s+/g, ' ').slice(0, 90)
      aiNoteErr(err)
      return { ok: false, error: err, ms, base, model }
    }
    const body = await res.json().catch(() => null)
    aiLastErr = null
    return {
      ok: true, ms, base, model,
      tokens: aiTokensOf((body && body.usage) || {}),
      text: String(body && body.choices && body.choices[0] && body.choices[0].message
        ? body.choices[0].message.content || '' : '').trim().slice(0, 40)
    }
  } catch (err) {
    const msg = String(err && err.message || err).slice(0, 90)
    aiNoteErr(msg)
    return { ok: false, error: msg, ms: Date.now() - t0, base, model }
  }
}

/**
 * 跟它说句话：你打一句，它回一句。
 *
 * 跟「让它说话」是两件事：
 *   · 台词是它自己嘀咕，由场景触发，关着就一句不调（零 token 承诺）
 *   · 对话是你主动开口，每次都是你点的那一下 —— 所以不要求先开「让它说话」，只要求有 Key
 *   · 但它仍然会花钱，所以要限速、限句数，并且花的钱照样记在 aiSpent 里
 *
 * 历史只存内存：关掉程序就没了。会说的、说错的都不落盘。
 */
async function aiChat(payload) {
  const text = String((payload && payload.text) || '').trim().slice(0, 200)
  if (!text) return { ok: false, error: 'empty' }
  if (!config.apiKey) { aiNoteErr('没填 API Key'); return { ok: false, error: 'no-key' } }
  aiResetIfNewDay()
  if ((config.aiChats || 0) >= (config.aiDailyLimit || 200)) {
    return { ok: false, error: 'limit', chats: config.aiChats }
  }
  // 一句一句来：2.5 秒内不许再发，防手贱把额度刷光
  if (Date.now() - aiChatAt < 2500) return { ok: false, error: 'too-soon' }

  const base = aiBase()
  const model = aiModelName()
  const ctx = (payload && payload.ctx) || {}
  const sys = aiSystemPrompt(ctx) + '\n\n现在是在跟主人对话：可以说得比自言自语长一点，但不超过 60 个汉字，只回一句话。'

  const hist = aiHistory.slice(-AI_CHAT_TURNS * 2).map((m) => ({ role: m.role, content: m.content }))
  const messages = [
    { role: 'system', content: sys },
    { role: 'system', content: '现场情况：\n' + aiFacts(ctx) },
    ...hist,
    { role: 'user', content: text }
  ]

  try {
    const res = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.apiKey },
      body: JSON.stringify({ model, messages, max_tokens: 160, temperature: 1.0, stream: false }),
      signal: AbortSignal.timeout(20000)
    })
    if (!res.ok) {
      const t = await res.text().catch(() => '')
      const err = 'HTTP ' + res.status + ' ' + t.replace(/\s+/g, ' ').slice(0, 90)
      aiNoteErr(err)
      return { ok: false, error: err }
    }
    const body = await res.json()
    const reply = body && body.choices && body.choices[0] && body.choices[0].message
      ? String(body.choices[0].message.content || '').trim().replace(/^["'「]|["'」]$/g, '')
      : ''
    if (!reply) { aiNoteErr('模型返回空内容'); return { ok: false, error: 'empty' } }

    aiHistory.push({ role: 'user', content: text })
    aiHistory.push({ role: 'assistant', content: reply })
    if (aiHistory.length > AI_CHAT_TURNS * 2) aiHistory.splice(0, aiHistory.length - AI_CHAT_TURNS * 2)

    const official = aiIsOfficial()
    const cost = official ? aiCostOf(body.usage || {}) : null
    config.aiChats = (config.aiChats || 0) + 1
    if (cost != null) config.aiSpent = Number(((config.aiSpent || 0) + cost).toFixed(6))
    saveConfig()
    aiChatAt = Date.now()
    aiLastErr = null
    return {
      ok: true, text: reply.slice(0, 300), cost, official,
      tokens: aiTokensOf(body.usage || {}), chats: config.aiChats, spent: config.aiSpent
    }
  } catch (err) {
    const msg = String(err && err.message || err).slice(0, 90)
    aiNoteErr(msg)
    return { ok: false, error: msg }
  }
}

ipcMain.handle('ai:say', (_e, payload) => aiAsk(payload))
ipcMain.handle('ai:chat', (_e, payload) => aiChat(payload))
ipcMain.handle('ai:test', () => aiProbe())
ipcMain.handle('ai:state', () => {
  aiResetIfNewDay()
  return {
    on: !!config.ai,
    hasKey: !!config.apiKey,
    calls: config.aiCalls || 0,
    chats: config.aiChats || 0,
    limit: config.aiDailyLimit || 200,
    spent: config.aiSpent || 0,
    model: aiModelName(),
    base: aiBase(),
    official: aiIsOfficial(),
    lastError: aiLastErr
  }
})

// ── WorkBuddy 积分 ──────────────────────────────────────────
/**
 * 现实情况（必须说清楚，不能编数）：
 *   WorkBuddy 没有开放「查积分余额」的公开接口。客户端自己走的是内部计量网关，
 *   本机会话里的 accessToken 直接拿去调会被网关 401 挡回来（我实测过）。
 * 所以这里做两件事：
 *   1. 仍然尝试用本机会话去请求积分摘要，能通就显示真实数字（将来接口放开就自动生效）；
 *   2. 通不了就用手填的积分，并在界面上明确标注「手动」，绝不拿 DeepSeek 的钱冒充积分。
 * 全部数据只来自本机，绝不上传：别人下载这个程序，看到的是他自己机器上的数。
 */
const WB_SESSION_CANDIDATES = [
  path.join(process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local'),
    'CodeBuddyExtension', 'Data', 'Public', 'auth', 'workbuddy-desktop.info'),
  path.join(HOME, 'Library', 'Application Support', 'CodeBuddyExtension', 'Data', 'Public', 'auth', 'workbuddy-desktop.info')
]
const WB_CREDIT_ENDPOINTS = [
  'https://www.workbuddy.cn/v2/billing/meter/get-user-resource-summary',
  'https://copilot.tencent.com/v2/billing/meter/get-user-resource-summary'
]

function readWorkBuddySession() {
  const file = WB_SESSION_CANDIDATES.find((p) => { try { return fs.existsSync(p) } catch { return false } })
  if (!file) return null
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'))
    const auth = s.auth || {}
    const acc = s.account || {}
    if (!auth.accessToken || !acc.uid) return null
    return { token: auth.accessToken, uid: acc.uid, domain: auth.domain || '', enterpriseId: acc.enterpriseId || '' }
  } catch { return null }
}

/** 从各种可能的返回结构里把「剩余积分」抠出来，抠不到就返回 null */
function pickCreditNumber(obj) {
  if (!obj || typeof obj !== 'object') return null
  const keys = ['remainCredit', 'remain_credit', 'remainPoints', 'creditBalance', 'credit_balance',
    'totalCredit', 'total_credit', 'balance', 'remain', 'available', 'availableCredit', 'credit']
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === 'number' && isFinite(v)) return v
    if (typeof v === 'string' && v.trim() !== '' && isFinite(Number(v))) return Number(v)
  }
  return null
}

async function fetchWorkBuddyCredits() {
  const s = readWorkBuddySession()
  if (!s) return { error: '这台机器上没找到 WorkBuddy 登录信息' }
  const headers = {
    accept: 'application/json',
    'content-type': 'application/json',
    authorization: 'Bearer ' + s.token,
    'x-user-id': s.uid,
    'x-product': 'WorkBuddy',
    'x-product-code': 'workbuddy',
    'x-source': 'workbuddy'
  }
  if (s.domain) headers['x-domain'] = s.domain
  if (s.enterpriseId) {
    headers['x-enterprise-id'] = s.enterpriseId
    headers['x-tenant-id'] = s.enterpriseId
  }

  for (const url of WB_CREDIT_ENDPOINTS) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: '{}',
        signal: AbortSignal.timeout(9000)
      })
      if (!res.ok) continue
      const body = await res.json().catch(() => null)
      if (!body) continue
      const bag = body.data || body.result || body
      let n = pickCreditNumber(bag)
      if (n === null && Array.isArray(bag.packages)) {
        n = bag.packages.reduce((sum, p) => sum + (pickCreditNumber(p) || 0), 0)
      }
      if (typeof n === 'number' && isFinite(n)) {
        return { balance: n, source: 'account', at: Date.now() }
      }
    } catch { /* 换下一个端点 */ }
  }
  return { error: 'WorkBuddy 积分接口没对外开放（客户端内部网关要额外签名）' }
}

async function getWorkBuddySnapshot(profile) {
  const out = {
    target: 'wb',
    unit: 'credit',
    balance: null,
    todayUsage: null,
    source: 'none',
    manualEditable: true,
    lowBalanceWarn: config.lowBalanceWarn,
    dailyBudget: config.dailyBudget,
    hasApiKey: false,
    peak: false,
    updatedAt: new Date().toISOString(),
    week: [],
    todayByModel: [],
    recentEvents: [],
    turnCount: 0,
    lastTurn: null
  }

  const live = await fetchWorkBuddyCredits()
  if (live && typeof live.balance === 'number') {
    out.balance = live.balance
    out.source = 'account'
    out.ageSec = 0
    out.stale = false
    return out
  }

  // 手填的数挂在 profile 上，这样两个 WorkBuddy 档可以各填各的
  const own = profile && profile.manual && isFinite(profile.manual.v) ? profile.manual : null
  const legacy = Number(config.wbCredits)
  const hasLegacy = config.wbCredits !== null && config.wbCredits !== '' && isFinite(legacy)
  if (own || hasLegacy) {
    out.balance = own ? Number(own.v) : legacy
    out.source = 'manual'
    const at = own ? own.at : config.wbCreditsAt
    out.ageSec = at ? Math.max(0, Math.floor((Date.now() - at) / 1000)) : null
    out.stale = false
    out.note = '手动填写的积分'
    return out
  }

  out.error = 'WorkBuddy 积分没有开放接口，点「填」手动记一下当前积分'
  out.source = 'none'
  return out
}

/**
 * 自定义 Agent：没有可读的余额来源，只能靠手填。
 * 留着 unit 字段是为了让界面能按「积分」还是「金额」显示。
 */
function getCustomSnapshot(profile) {
  const out = {
    target: 'custom',
    unit: profile.unit === 'credit' ? 'credit' : 'cny',
    balance: null,
    todayUsage: null,
    source: 'none',
    manualEditable: true,
    lowBalanceWarn: config.lowBalanceWarn,
    dailyBudget: config.dailyBudget,
    hasApiKey: false,
    peak: false,
    updatedAt: new Date().toISOString(),
    week: [],
    todayByModel: [],
    recentEvents: [],
    turnCount: 0,
    lastTurn: null
  }
  if (profile.manual && isFinite(profile.manual.v)) {
    out.balance = Number(profile.manual.v)
    out.source = 'manual'
    out.ageSec = profile.manual.at ? Math.max(0, Math.floor((Date.now() - profile.manual.at) / 1000)) : null
    out.stale = false
    out.note = '手动填写的数'
    return out
  }
  out.error = profile.name + ' 没有可读的余额接口，点「填」记一个当前数'
  return out
}

/** 当前连的是哪个 profile（配置被手改坏也要能兜住） */
function activeProfile() {
  const list = Array.isArray(config.profiles) && config.profiles.length
    ? config.profiles
    : BUILTIN_PROFILES
  return list.find((p) => p.id === config.activeProfile) || list[0]
}

/** 按 id 找 profile；传 'dsh'/'wb' 也能用（老代码和老自检还在这么调） */
function resolveProfile(id) {
  const list = Array.isArray(config.profiles) ? config.profiles : []
  if (!id) return activeProfile()
  return list.find((p) => p.id === id)
    || list.find((p) => p.kind === id)
    || (id === 'dsh' || id === 'wb' ? { id, name: id === 'dsh' ? 'DSH' : 'WorkBuddy', kind: id, exe: id === 'dsh' ? DSH_EXE : WORKBUDDY_EXE } : null)
}

async function getSnapshot() {
  const p = activeProfile()
  const stamp = { profile: p.id, profileName: p.name, profileKind: p.kind }
  // 峰谷是「时钟事实」，跟读的是哪个账本无关：桌宠的作息和面板的倒计时都要它。
  // （原来只有 DSH 档带 peak，WB / 自定义档永远显示「谷」，疲惫层也就永远不涨）
  const clock = pricingState()

  if (p.kind === 'wb') return { ...(await getWorkBuddySnapshot(p)), ...clock, ...stamp }
  if (p.kind === 'custom') return { ...getCustomSnapshot(p), ...clock, ...stamp }
  return { ...(await getDshSnapshot()), ...clock, ...stamp }
}

async function getDshSnapshot() {
  const ledger = readLedger()
  const direct = await fetchBalanceByAccountToken()

  const out = {
    ...ledger,
    ...pricingState(),
    target: 'dsh',
    unit: 'cny',
    hasApiKey: !!config.apiKey,
    manualEditable: false,        // DSH 的余额是真读出来的，不需要手填那一行
    lowBalanceWarn: config.lowBalanceWarn,
    dailyBudget: config.dailyBudget,
    updatedAt: new Date().toISOString()
  }

  if (direct && typeof direct.balance === 'number') {
    // 一级：账号凭据直连，最准最新，今日已用仍取账本（平台汇总接口不给当日）
    out.balance = direct.balance
    out.toppedUp = direct.toppedUp
    out.granted = direct.granted
    out.totalCost = direct.totalCost
    out.source = 'account'
    out.stale = false
    out.ageSec = 0
    out.at = Date.now()
    out.todayUsage = ledger.todayUsage
    return out
  }

  if (direct && direct.error) out.directError = direct.error

  // 二级：用户自己填过 API key 的话用它
  if (config.apiKey) {
    const api = await fetchBalanceFromApi()
    if (api && typeof api.balance === 'number') {
      out.balance = api.balance
      out.toppedUp = api.toppedUp
      out.granted = api.granted
      out.source = 'api'
      out.stale = false
      out.ageSec = 0
      out.todayUsage = ledger.todayUsage
    } else if (api && api.error) {
      out.apiError = api.error
    }
  }

  // 三级：留在 readLedger() 的结果上（本地账本，可能不新鲜）
  return out
}

// ── 窗口 ────────────────────────────────────────────────────
let win = null
let tray = null
let expanded = false

function defaultAnchor() {
  const { workArea } = screen.getPrimaryDisplay()
  return {
    ax: workArea.x + workArea.width - 12,
    ay: workArea.y + workArea.height - 12
  }
}

let panelContentH = 0        // 渲染层量出来的气泡实际高度（未缩放）

/** 缩放系数：连续可调，55% ~ 200% */
function scaleFactor() {
  const k = Number(config.scale)
  return (isFinite(k) && k >= 0.55 && k <= 2.0) ? k : 1
}

/** 当前该用多大的窗口。两档尺寸都乘同一个缩放系数。 */
function dimsFor(next) {
  const k = scaleFactor()
  const w = next ? PANEL_W : PET_W
  const baseH = next ? (PANEL_BASE_H + (panelContentH > 0 ? panelContentH : 300)) : PET_H
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(baseH * k)) }
}

/**
 * 自检时把「想要的」和「系统实际给的」都记进文件。
 * 光 console.log 不行：Windows 上 GUI 进程的 stdout 回不到调用方，日志会全丢。
 * 顺带记下走的是哪条路径（applyBounds / dragEnd），否则尺寸不对时没法判断是谁干的。
 */
function logBounds(tag, next, want) {
  if (!process.env.PET_SELFTEST) return
  try {
    const got = win && !win.isDestroyed() ? win.getBounds() : { width: 0, height: 0 }
    fs.appendFileSync(path.join(app.getPath('temp'), 'pet-bounds.log'), JSON.stringify({
      tag, next,
      want: { w: want.w, h: want.h },
      got: { w: got.width, h: got.height },
      k: scaleFactor(),
      panelContentH
    }) + '\n')
  } catch { /* 记不下来不影响主流程 */ }
}

function applyBounds(next) {
  if (!win) return
  expanded = next
  const { w, h } = dimsFor(next)
  const def = defaultAnchor()
  const ax = typeof config.ax === 'number' ? config.ax : def.ax
  const ay = typeof config.ay === 'number' ? config.ay : def.ay

  let x = Math.round(ax - w)
  let y = Math.round(ay - h)

  const display = screen.getDisplayNearestPoint({ x: Math.round(ax - 1), y: Math.round(ay - 1) })
  const wa = display.workArea
  x = Math.min(Math.max(x, wa.x), wa.x + wa.width - w)
  y = Math.min(Math.max(y, wa.y), wa.y + wa.height - h)

  if (process.env.PET_SELFTEST) console.log('AB ' + JSON.stringify({ next, w, h, k: scaleFactor(), ax, ay, x, y }))
  win.setBounds({ x, y, width: w, height: h })
  logBounds('applyBounds', next, { w, h })
}

function createWindow() {
  const def = defaultAnchor()
  const ax = typeof config.ax === 'number' ? config.ax : def.ax
  const ay = typeof config.ay === 'number' ? config.ay : def.ay

  const init = dimsFor(false)
  win = new BrowserWindow({
    width: init.w,
    height: init.h,
    x: Math.round(ax - init.w),
    y: Math.round(ay - init.h),
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    skipTaskbar: true,
    alwaysOnTop: config.alwaysOnTop,
    hasShadow: false,
    focusable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // 需要让 canvas 读取本地图片像素（抠白底用），file:// 下必须放开
      webSecurity: false,
      // 窗口被别人盖住 / 程序在后台时，Chromium 默认把定时器和动画帧降频到 1fps，
      // 表现就是「桌宠被挡住一会儿，再露出来时它还停在上一帧」。
      // 桌宠本来就该一直在动，这里关掉降频。（自检里那条「走动时切到侧身帧」也一直被它害得偶发假红）
      backgroundThrottling: false
    }
  })

  win.setAlwaysOnTop(config.alwaysOnTop, 'screen-saver')
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'))
  win.on('closed', () => { win = null; trace('window-closed', '窗口被关闭（win=null）'); closeMini() })
  win.on('hide', () => trace('window-hide', '窗口被隐藏'))
  win.on('unresponsive', () => trace('window-unresponsive', '窗口无响应'))
  win.webContents.on('render-process-gone', (_e, d) => handleRendererGone(d))

  // 点到桌面其他地方 → 自动收起气泡（省得挂在屏幕上挡视线）
  // 自检期间关掉：跑测试的时候你在旁边点一下别的窗口，窗口一失焦面板就自己收起来，
  // 「点明细」「再点胶囊收起」这些断言会整片变红 —— 那是你的手，不是它的 bug。
  win.on('blur', () => {
    if (process.env.PET_SELFTEST) return
    if (expanded && win && !win.isDestroyed()) {
      try { win.webContents.send('ui:collapse') } catch { /* 忽略 */ }
    }
  })

  if (process.env.PET_SELFTEST) {
    win.webContents.once('did-finish-load', () => {
      const runSelfTest = require('./debug-selftest')
      runSelfTest(win, {
        app, LEDGER_FILE, pricingState, peakSpendOf, beijingNow, isPeakAt,
        // 稳定性四修的探针：单实例守卫 / 重排 / 崩溃重建的状态，自检要能读到
        env: {
          singleLockEnabled: SINGLE_LOCK_ENABLED,
          singleLockHeld: singleLockOk,
          focusExisting,
          relayoutNow,
          crashInfo: () => ({ rebuilds: rebuildCount, crashes: crashTimes.length }),
          // 抛掷物理：自检得能读到「这一下飞了多远、落地没落地」
          throwInfo: () => (throwInfo ? { ...throwInfo } : null),
          throwNow: (vx, vy) => { startThrow({ vx, vy }); return true },
          // 第二只：自检要能投喂点击、也要知道它此刻是不是吃鼠标
          miniWindow: () => miniWin,
          miniIgnore: () => miniIgnore,
          // 菜单结构要能断言：菜单是做减法的地方，改坏了不会报错、只会难用，
          // 所以让它变成可测的（一级几项、有没有那三组、二级有没有膨胀）
          trayMenu: () => buildTrayMenu(),
          quickMenu: () => buildQuickMenu()
        }
      }).catch((e) => {
        console.error('自检异常:', e)
        app.quit()
      })
    })
  }

  // 调试：PET_EVAL='<一段 js>' 加载完执行一次并打印结果（查界面状态比反复改自检快）
  if (process.env.PET_EVAL) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const r = await win.webContents.executeJavaScript(process.env.PET_EVAL)
          console.log('EVAL-OK ' + JSON.stringify(r))
        } catch (err) {
          console.log('EVAL-ERR ' + (err && err.message))
        }
        setTimeout(() => app.quit(), 400)
      }, 2600)
    })
  }

  // 单个动作的姿态截图：用来确认「趴/躺/爬/滚」不会被窗口裁掉
  // 诊断：把窗口真实状态打到 stdout（PET_DIAG=1）。只在排查「看不见」时用。
  if (process.env.PET_DIAG) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        const b = win.getBounds()
        const d = screen.getDisplayNearestPoint({ x: b.x + b.width / 2, y: b.y + b.height / 2 })
        console.log('DIAG ' + JSON.stringify({
          bounds: b,
          visible: win.isVisible(),
          opacity: win.getOpacity(),
          alwaysOnTop: win.isAlwaysOnTop(),
          destroyed: win.isDestroyed(),
          display: { bounds: d.bounds, workArea: d.workArea, scaleFactor: d.scaleFactor },
          allDisplays: screen.getAllDisplays().map((x) => x.bounds),
          anchor: { ax: config.ax, ay: config.ay },
          loaded: win.webContents.getURL(),
          bodySize: '见下'
        }))
        win.webContents.executeJavaScript('({ w: innerWidth, h: innerHeight, bg: getComputedStyle(document.body).backgroundColor, opacity: getComputedStyle(document.body).opacity, stage: document.getElementById("stage") ? getComputedStyle(document.getElementById("stage")).transform : "no-stage" })')
          .then((r) => console.log('DIAG-DOM ' + JSON.stringify(r)))
          .catch((e) => console.log('DIAG-DOM-ERR ' + e.message))
          .finally(() => setTimeout(() => app.quit(), 300))
      }, 2500)
    })
  }

  if (process.env.PET_POSE) {
    win.webContents.once('did-finish-load', () => {
      const pose = process.env.PET_POSE
      const waitMid = { prone: 900, supine: 900, crawl: 1100, roll: 480, spin: 380, hop: 260 }[pose] || 900
      setTimeout(async () => {
        try {
          await win.webContents.executeJavaScript(`window.__petAction(${JSON.stringify(pose)})`)
          await new Promise((r) => setTimeout(r, waitMid))
          const image = await win.webContents.capturePage()
          const probe = await win.webContents.executeJavaScript(`(() => {
            const c = document.getElementById('chip')
            const r = c.getBoundingClientRect()
            const cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2)
            const top = document.elementFromPoint(cx, cy)
            return { rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], topAtChip: top ? (top.id || top.className || top.tagName) : 'null', ih: innerHeight, iw: innerWidth }
          })()`)
          console.log('胶囊探测:', JSON.stringify(probe))
          fs.writeFileSync(path.join(__dirname, 'pose-' + pose + '.png'), image.toPNG())
          console.log('姿态截图完成:', pose)
        } catch (e) {
          console.error('姿态截图失败:', e)
        }
        app.quit()
      }, 2600)
    })
  }

  // ── 全局光标：让它能「看着你」──────────────────────────
  // 渲染层只能拿到窗口内的 mousemove，鼠标一离开窗口就断了。
  // 想看哪儿看哪儿，只能主进程问系统要坐标，压缩到 90ms 一次（只有 2 个整数）。
  let lastCursor = null
  setInterval(() => {
    if (!win || win.isDestroyed() || !win.isVisible()) return
    const c = screen.getCursorScreenPoint()
    if (lastCursor && c.x === lastCursor.x && c.y === lastCursor.y) return
    lastCursor = c
    try { win.webContents.send('pet:cursor', { x: c.x, y: c.y }) } catch { /* 窗口正在销毁 */ }
    // 第二只也要知道光标在哪：它靠这个判断「光标是不是压在我身上」。
    // 不能指望 setIgnoreMouseEvents(forward) —— 实测这个 Electron 版本里穿透时
    // 转发过来的 mousemove 一条都收不到（探针窗口复现），只能走 IPC 广播。
    if (miniWin && !miniWin.isDestroyed()) {
      try { miniWin.webContents.send('pet:cursor', { x: c.x, y: c.y }) } catch { /* 忽略 */ }
    }
  }, 90)

  if (process.env.PET_SHOT) {
    win.webContents.once('did-finish-load', () => {
      const mode = process.env.PET_SHOT
      const wantOpen = mode === 'open' || mode === 'detail' || mode === 'skins' || mode === 'agent' || mode === 'ai'
      // PET_SHOT=prone|crawl|sleep|supine 可以指定姿势截图，用来核对真帧效果
      const poseShot = ['stand', 'prone', 'crawl', 'sleep', 'supine', 'stretch', 'work', 'back', 'peek'].includes(mode)
      setTimeout(async () => {
        try {
          if (poseShot) {
            await win.webContents.executeJavaScript(`window.__petSetState('${mode}')`)
            await new Promise((r) => setTimeout(r, 1200))
            // 胶囊平时是收着的（只在整点报 6 秒），截图得手动触发一次才拍得到。
            // 上班那张还要钉住班次时间，否则周六截图会拍到「坐在桌前却写着周末休息」
            if (mode === 'work') {
              await win.webContents.executeJavaScript(`window.__petSetPeak(true); window.__petShift(45, 135)`)
            } else {
              await win.webContents.executeJavaScript(`window.__petBarReport()`)
            }
            await new Promise((r) => setTimeout(r, 150))
          }
          // 朝左走 / 被拎起来：这两个状态帧不一样，单独截来核对
          if (mode === 'walkleft') {
            await win.webContents.executeJavaScript(`window.__petSetState('crawl'); window.__petSetDir(-1)`)
            await new Promise((r) => setTimeout(r, 1000))
          }
          if (mode === 'lift') {
            await win.webContents.executeJavaScript(`(async () => {
              window.__petSetState('stand')
              await new Promise((r) => setTimeout(r, 500))
              window.__petLift(true)
            })()`)
            await new Promise((r) => setTimeout(r, 800))
          }
          // 翻跟头：转到一半时截图，专门看会不会切进桌面 / 有没有穿模
          if (mode === 'roll') {
            await win.webContents.executeJavaScript(`window.__petAction('roll')`)
            await new Promise((r) => setTimeout(r, 500))
          }
          // 疲惫动作：截中间帧，核对「打哈欠 / 揉眼睛」有没有把身体拧变形
          if (mode === 'yawn' || mode === 'rubEyes') {
            await win.webContents.executeJavaScript(
              `window.__petSetFatigue(0.9); window.__petAction('${mode}')`)
            await new Promise((r) => setTimeout(r, 900))
          }
          if (wantOpen) {
            const fn = mode === 'detail' ? '__petOpenDetail' : '__petOpen'
            await win.webContents.executeJavaScript(`window.${fn} && window.${fn}()`)
            await new Promise((r) => setTimeout(r, 1100))
            // 皮套截图：面板打开后还要再点开皮套选择器
            // Agent 编辑弹层截图：点第一行右边的「改」
            if (mode === 'agent') {
              await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.agent-item .agent-edit'); if (b) b.click(); return !!b })()`)
              await new Promise((r) => setTimeout(r, 700))
            }
            if (mode === 'skins') {
              await win.webContents.executeJavaScript(`(() => { const b = document.getElementById('btnSkin'); if (b) b.click(); return !!b })()`)
              await new Promise((r) => setTimeout(r, 800))
            }
            // 智能那一块：展开「填 Key」才看得到模型 / 接口 / 连通三行
            if (mode === 'ai') {
              await win.webContents.executeJavaScript(`(() => { const b = document.getElementById('btnAiKey'); if (b) b.click(); return !!b })()`)
              await new Promise((r) => setTimeout(r, 900))
            }
          }
          // 第二只：单独截一张，用来核对它画得对不对（主窗口那张截不到它）
          if (mode === 'mini') {
            await win.webContents.executeJavaScript(`window.pet.miniSet(true)`)
            await new Promise((r) => setTimeout(r, 1900))
            if (miniWin && !miniWin.isDestroyed()) {
              const shot2 = await miniWin.webContents.capturePage()
              fs.writeFileSync(path.join(__dirname, 'shot-mini.png'), shot2.toPNG())
            }
          }
          const alpha = await win.webContents.executeJavaScript(`(() => {
            const c = document.getElementById('whale')
            const x = c.getContext('2d')
            const pick = (px, py) => Array.from(x.getImageData(px, py, 1, 1).data)
            return { 左上: pick(1, 1), 右上: pick(c.width - 2, 1), 左下: pick(1, c.height - 2), 中心: pick(c.width >> 1, c.height >> 1) }
          })()`)
          console.log('画布像素 RGBA:', JSON.stringify(alpha))
          const image = await win.webContents.capturePage()
          const shotName = mode === 'detail' ? 'shot-detail.png'
            : mode === 'skins' ? 'shot-skins.png'
              : mode === 'agent' ? 'shot-agent.png'
              : mode === 'ai' ? 'shot-ai.png'
              : (poseShot || mode === 'walkleft' || mode === 'lift' || mode === 'roll') ? 'shot-' + mode + '.png'
                : wantOpen ? 'shot-open.png' : 'shot.png'
          fs.writeFileSync(path.join(__dirname, shotName), image.toPNG())
          console.log('截图已保存:', shotName)
        } catch (e) {
          console.error('截图失败:', e)
        }
        app.quit()
      }, 2600)
    })
  }
}


// ── 跟随的那只（多宠物同屏）────────────────────────────────
/**
 * 它就是主宠的镜子：主宠换什么姿势，它跟着换；主宠走到哪，它跟着挪。
 * 故意不做第二套状态机 —— 两只各自乱动会立刻看起来像 bug（一只在走、一只在睡）。
 * 渲染用单独的小页面（renderer/mini.html），主宠那份代码不用为了它改一行。
 */
let miniWin = null
let miniFollowTimer = null
let miniIgnore = true        // 第二只此刻是不是整块穿透（压到它身上时才变成 false）
let miniHoldUntil = 0        // 你正在摸它：这段时间先别跟着主宠移窗口，免得摸到一半跑了

/** 贴在主宠左后方，且不出屏幕 */
function miniBounds() {
  if (!win || win.isDestroyed() || !miniWin || miniWin.isDestroyed()) return null
  const b = win.getBounds()
  const m = miniWin.getBounds()
  let x = b.x - Math.round(m.width * 0.62)
  const y = b.y + b.height - m.height
  const d = screen.getDisplayNearestPoint({ x: b.x + Math.round(b.width / 2), y: b.y + Math.round(b.height / 2) })
  const wa = d.workArea
  if (x < wa.x + 2) x = wa.x + 2
  if (x + m.width > wa.x + wa.width - 2) x = wa.x + wa.width - m.width - 2
  const yy = Math.max(wa.y + 2, Math.min(wa.y + wa.height - m.height - 2, y))
  return { x: Math.round(x), y: Math.round(yy) }
}

function miniSize() {
  const w = Math.max(110, Math.round(190 * scaleFactor()))
  return { w, h: Math.round(w / 0.66) }
}

function openMini() {
  if (miniWin && !miniWin.isDestroyed()) return miniWin
  if (!win || win.isDestroyed()) return null
  const { w, h } = miniSize()
  miniWin = new BrowserWindow({
    width: w,
    height: h,
    frame: false,
    transparent: true,
    resizable: false,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    alwaysOnTop: config.alwaysOnTop,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false,
      backgroundThrottling: false      // 被挡住也得继续动，理由同主窗口
    }
  })
  miniWin.setAlwaysOnTop(config.alwaysOnTop, 'screen-saver')
  // 默认整块鼠标穿透（第二只绝不能挡住你点桌面）。
  // 「光标压没压在它身上」由主进程广播的全局光标判断（见下面 pet:cursor 那段）：
  // setIgnoreMouseEvents 的 forward 在这个 Electron 版本里实测收不到 mousemove
  // （用同款探针窗口复现过：穿透之后一条转发事件都没有），不能指望它。
  miniWin.setIgnoreMouseEvents(true, { forward: true })
  miniIgnore = true
  miniWin.loadFile(path.join(__dirname, 'renderer', 'mini.html'),
    { query: { skin: config.skin || 'whale-maid' } })
  miniWin.webContents.once('did-finish-load', () => {
    const p = miniBounds()
    if (p) miniWin.setPosition(p.x, p.y, false)
    // 刚开出来的第二只要「立刻就是主宠现在的样子」。
    // 不等下一次换姿势再同步 —— 中间那段会显示站姿，看着像两只不同步。
    setTimeout(async () => {
      if (!miniWin || miniWin.isDestroyed() || !win || win.isDestroyed()) return
      try {
        const clip = await win.webContents.executeJavaScript('(window.__petSkin && window.__petSkin().clip) || ""')
        if (clip) miniWin.webContents.send('mirror:state', { clip })
      } catch { /* 主宠还没准备好就等它自己推 */ }
    }, 320)
  })
  miniWin.on('closed', () => { miniWin = null })
  // 第二只是一块独立的渲染进程，崩了不能只留个透明黑块在那儿
  miniWin.webContents.on('render-process-gone', (_e, d) => {
    if (d && d.reason === 'clean-exit') return
    trace('mini-gone', '第二只渲染进程挂了（' + (d && d.reason) + '），重开一个')
    setTimeout(() => {
      if (!config.mini) return
      closeMini()
      setTimeout(() => openMini(), 500)
    }, 300)
  })
  if (miniFollowTimer) clearInterval(miniFollowTimer)
  // 主宠走动 / 拖拽 / 换大小都是在挪窗口，跟着它的 bounds 走最省事，
  // 也不用在走动那条热路径里插一句「顺便搬一下第二只」。
  miniFollowTimer = setInterval(() => {
    if (Date.now() < miniHoldUntil) return     // 正在被你摸，别挪
    const p = miniBounds()
    if (!p) return
    const cur = miniWin.getBounds()
    if (cur.x !== p.x || cur.y !== p.y) miniWin.setPosition(p.x, p.y, false)
  }, 70)
  miniFollowTimer.unref?.()
  return miniWin
}

function closeMini() {
  if (miniFollowTimer) { clearInterval(miniFollowTimer); miniFollowTimer = null }
  miniIgnore = true
  miniHoldUntil = 0
  if (miniWin && !miniWin.isDestroyed()) {
    try { miniWin.close() } catch { /* 忽略 */ }
  }
  miniWin = null
}

ipcMain.handle('mini:set', (_e, on) => {
  const want = !!on
  updateConfig({ mini: want })
  if (want) openMini(); else closeMini()
  return { ok: true, mini: want, windows: miniWin && !miniWin.isDestroyed() }
})

/**
 * 第二只的鼠标闸。只有「光标真的压在它身上」才关穿透，其余一律穿透。
 * 关穿透时不能带 forward —— 那是 ignore=true 才有的选项。
 */
ipcMain.on('mini:ignore', (_e, ignore) => {
  if (!miniWin || miniWin.isDestroyed()) return
  const want = !!ignore
  if (want === miniIgnore) return
  miniIgnore = want
  try {
    if (want) miniWin.setIgnoreMouseEvents(true, { forward: true })
    else miniWin.setIgnoreMouseEvents(false)
  } catch { /* 窗口刚好在关：忽略 */ }
})

/** 你按住它的时候先别跟位；松手后再等 600ms，给点击/松手留出余量 */
ipcMain.on('mini:hold', (_e, on) => {
  miniHoldUntil = on ? Date.now() + 60000 : Date.now() + 600
})

ipcMain.on('mirror:push', (_e, s) => {
  if (!miniWin || miniWin.isDestroyed() || !s) return
  try { miniWin.webContents.send('mirror:state', s) } catch { /* 忽略 */ }
})

ipcMain.on('window:set-ignore-mouse', (_e, ignore) => {
  if (!win) return
  // 拖拽期间绝不允许穿透：一旦穿透就收不到 mouseup，窗口会一直黏在光标上
  if (dragOffset) ignore = false
  if (ignore) win.setIgnoreMouseEvents(true, { forward: true })
  else win.setIgnoreMouseEvents(false)
})

ipcMain.on('window:set-expanded', (_e, next) => {
  const open = !!next
  const was = expanded
  applyBounds(open)
  // 「面板开不开」的唯一真相在渲染层（气泡在它那儿）。外面只让主进程收起时，
  // 渲染层的气泡还开着，它每 1.2 秒一次的尺寸对账会按 open=true 把窗口重新撑回去，
  // 两边打架 → 窗口在收起尺寸和展开尺寸之间来回跳（实测能在 394 和 516 之间飘好几秒）。
  // 所以这里补一句，让渲染层跟着收起。它收到后已经是收起态，不会回环。
  if (!open && was && win && !win.isDestroyed()) {
    collapseGraceUntil = Date.now() + 900
    try { win.webContents.send('ui:collapse') } catch { /* 忽略 */ }
  }
})

// 渲染层把气泡实际高度报上来：面板高度跟着内容长，永远不会把气泡裁一半
ipcMain.on('ui:panel-height', (_e, h) => {
  const v = Math.round(Number(h) || 0)
  if (!(v > 0) || Math.abs(v - panelContentH) < 4) return
  panelContentH = v
  if (expanded) applyBounds(true)
})

/**
 * 渲染层发现「窗口尺寸 ≠ 面板需要的尺寸」时来对账（它每 1.2s 自查一次）。
 * 典型现场：面板已经展开，窗口却还停在收起尺寸 → 气泡左边连同描边的框
 * 被窗口边缘切掉，看着像「框框直接没了」。这里以右下角为锚点补齐尺寸。
 * 加了两道闸：连续 3 次设不成（比如屏幕本身就装不下）就停 60s，防止反复重排抖动。
 */
let syncStuck = 0
let syncIgnoreUntil = 0
// 主进程强制收起后的短暂宽限：渲染层每 1.2 秒报一次「我这儿开着吗」，
// 收起的那一瞬间路上可能正带着一条「开着」的旧消息，到了就会把窗口又撑回去。
// 这 900ms 里，凡是「说开着、但主进程已经收起」的对账一律当旧的丢掉。
let collapseGraceUntil = 0
ipcMain.on('ui:sync-bounds', (_e, p) => {
  if (!win || win.isDestroyed() || Date.now() < syncIgnoreUntil) return
  const v = Math.round(Number(p && p.contentH) || 0)
  if (v > 0 && Math.abs(v - panelContentH) >= 4) panelContentH = v
  const open = !!(p && p.open)
  if (open && !expanded && Date.now() < collapseGraceUntil) return
  const { w, h } = dimsFor(open)
  const b = win.getBounds()
  expanded = open
  if (Math.abs(b.width - w) <= 1 && Math.abs(b.height - h) <= 1) { syncStuck = 0; return }
  config.ax = b.x + b.width
  config.ay = b.y + b.height
  applyBounds(open)
  const nb = win.getBounds()
  if (Math.abs(nb.width - w) > 1 || Math.abs(nb.height - h) > 1) {
    // 连着 3 次设不成（比如屏幕真的装不下）就先停一会儿，别在那儿反复重排抖动。
    // 停 15 秒而不是 60 秒：真卡住时用户要等一分钟窗口才回正，那太久了。
    if (++syncStuck >= 3) { syncStuck = 0; syncIgnoreUntil = Date.now() + 15 * 1000 }
  } else syncStuck = 0
})

// 角色上右键 → 快捷菜单
ipcMain.on('ui:show-menu', () => {
  if (!win) return
  buildQuickMenu().popup({ window: win })
})

// ── 拖拽（主进程轮询光标，避免鼠标移出窗口后丢事件）──────
/**
 * 这里踩过一个很坑的坑（用户现场反馈「卡住了，一直跟着鼠标动，放也放不下」）：
 *   窗口跟着光标跑 → 光标相对窗口的位置变了 → 渲染层的命中检测判定「光标不在角色上」
 *   → 打开鼠标穿透 → 页面再也收不到 mouseup → drag 定时器永远停不下来。
 * 所以现在有三道保险：
 *   ① 拖拽期间，主进程直接拒掉穿透请求（渲染层写错也穿不了）
 *   ② 渲染层每帧发心跳，超过 700ms 没心跳说明事件链断了，主进程自己收尾
 *   ③ 每帧都 clamp 到显示器工作区内，怎么甩都不会被拖到屏幕外面去
 */
let dragTimer = null
let dragOffset = null
let dragLastBeat = 0
// 拖拽轨迹：抛掷速度就靠它算。
// 为什么不读渲染层报的 screenX：那只在窗口内有效、事件还可能被合成；
// 主进程每 16ms 亲手问一次真实光标，才是「你手甩得多快」。
let dragTrail = []

/** 把窗口夹在显示器工作区内：至少留 35% 可见，防止「拖丢了」 */
function clampToScreen(x, y) {
  if (!win || win.isDestroyed()) return { x, y }
  const b = win.getBounds()
  const display = screen.getDisplayNearestPoint({
    x: Math.round(x + b.width / 2),
    y: Math.round(y + b.height / 2)
  })
  const wa = display.workArea
  const keepX = Math.round(b.width * 0.35)
  const keepY = Math.round(b.height * 0.45)
  return {
    x: Math.max(wa.x - b.width + keepX, Math.min(wa.x + wa.width - keepX, Math.round(x))),
    y: Math.max(wa.y, Math.min(wa.y + wa.height - keepY, Math.round(y)))
  }
}

/** 结束拖拽：不传 cancel 就是用户正常松手 */
function endDrag(cancel, vel) {
  const wasDragging = !!dragOffset
  if (dragTimer) { clearInterval(dragTimer); dragTimer = null }
  dragOffset = null
  dragTrail = []
  if (!win || win.isDestroyed()) return

  const b = win.getBounds()
  let ax = b.x + b.width      // 记住右下角，切换两档尺寸时位置不会漂
  let ay = b.y + b.height

  // 甩出去：松手那一下够快就真的扔出去（抛物线 + 撞墙反弹 + 落地滑停）。
  // 这里必须直接 return —— 贴边吸附会把刚攒起来的速度吃掉，
  // 表现就是「甩了它一下，它却规规矩矩贴到边上」。
  const v = cancel ? null : throwVelocity(vel)
  if (v) {
    config.ax = ax
    config.ay = ay
    saveConfig()
    startThrow(v)
    return
  }

  // 贴边吸附：松手时离屏幕边缘够近就吸过去，省得每次都要对准
  const display = screen.getDisplayNearestPoint({ x: Math.round(ax - 1), y: Math.round(ay - 1) })
  const wa = display.workArea
  const SNAP = 14
  if (Math.abs(ax - (wa.x + wa.width)) <= SNAP) ax = wa.x + wa.width
  else if (Math.abs(b.x - wa.x) <= SNAP) ax = wa.x + b.width
  if (Math.abs(ay - (wa.y + wa.height)) <= SNAP) ay = wa.y + wa.height
  else if (Math.abs(b.y - wa.y) <= SNAP) ay = wa.y + b.height

  config.ax = ax
  config.ay = ay
  saveConfig()

  // 只挪位置，**不要**在这里 setBounds 改尺寸。
  // 拖拽刚结束就重建窗口尺寸（透明窗口 + 无边框），在 Windows 上很容易
  // 让窗口整块消失甚至带走进程 —— 这正是「捏一下就没了」的怀疑点之一。
  const { w, h } = dimsFor(expanded)
  const display2 = screen.getDisplayNearestPoint({ x: Math.round(ax - 1), y: Math.round(ay - 1) })
  const wa2 = display2.workArea
  const nx = Math.min(Math.max(Math.round(ax - w), wa2.x), wa2.x + wa2.width - w)
  const ny = Math.min(Math.max(Math.round(ay - h), wa2.y), wa2.y + wa2.height - h)
  const cur = win.getBounds()
  if (Math.abs(cur.width - w) > 1 || Math.abs(cur.height - h) > 1) {
    // 尺寸本身不对（比如刚改过缩放）才补齐，同级尺寸只 move
    win.setBounds({ x: nx, y: ny, width: w, height: h })
    logBounds('dragEnd', expanded, { w, h })
  } else {
    win.setPosition(nx, ny)
  }

  // 事件链断了才需要通知渲染层把 dragging 状态清掉，不然它会以为还捏在手里
  if (cancel && wasDragging) {
    try { win.webContents.send('pet:drag-cancel') } catch { /* 忽略 */ }
  }
}

ipcMain.on('drag:start', () => {
  if (!win) return
  const cursor = screen.getCursorScreenPoint()
  const [wx, wy] = win.getPosition()
  dragOffset = { dx: cursor.x - wx, dy: cursor.y - wy }
  dragLastBeat = Date.now()
  dragTrail = [{ t: Date.now(), x: cursor.x, y: cursor.y }]
  if (throwTimer) endThrow('drag')        // 正在飞就被你重新拎起来：立刻停，别抢窗口
  if (walkTimer) walkStop(false)          // 拎起来就别自己走了
  if (dragTimer) clearInterval(dragTimer)
  dragTimer = setInterval(() => {
    if (!win || win.isDestroyed() || !dragOffset) return
    if (Date.now() - dragLastBeat > 900) { endDrag(true); return }   // ② 兜底收尾
    const c = screen.getCursorScreenPoint()
    dragTrail.push({ t: Date.now(), x: c.x, y: c.y })
    if (dragTrail.length > 10) dragTrail.shift()
    const pos = clampToScreen(c.x - dragOffset.dx, c.y - dragOffset.dy)  // ③ 不许拖出屏幕
    win.setPosition(pos.x, pos.y)
  }, 16)
})

// 渲染层的心跳：只要还在拖，每来一次事件就续命
ipcMain.on('drag:beat', () => { if (dragOffset) dragLastBeat = Date.now() })

ipcMain.on('drag:end', (_e, p) => endDrag(false, p))

// ── 抛掷：松手快就是真的「扔出去」──────────────────────────
/**
 * 一个只会在桌面上走的小人，你拎着它甩一下、松手，它却原地放下 —— 那一下就露馅了。
 * 所以这里补一条最简单的物理：抛物线 + 撞墙反弹 + 落地滑停。
 *
 * 三条取舍：
 *   ① 只做二维刚体，不做旋转的角动量 —— 窗口一转，里面的透明边就会露出直角，
 *      在桌面上会看到一块方形阴影。翻转交给渲染层画（俯视帧 + 倾斜），窗口不转。
 *   ② 一律以「窗口底边 = 脚底」当地面，所以落地的判定和工作区底边对齐，
 *      不会掉到任务栏底下，也不会半悬在空中。
 *   ③ 最多飞 6 秒、落地后横向速度低于 40px/s 就收尾 —— 失控的动画比没有更糟。
 */
const THROW_G = 3400          // 重力（px/s²）：比现实重一点，小体型看着才对
const THROW_MIN_SPEED = 900   // 手甩到 900px/s 以上才算「扔」，否则老实放下
let throwTimer = null
let throwInfo = null          // 自检要能读到「刚才那一下飞到哪了」

/** 松手速度：优先用渲染层报的（可被自检注入），否则用主进程自己量的真实光标 */
function throwVelocity(vel) {
  let vx = 0, vy = 0
  if (vel && isFinite(vel.vx) && isFinite(vel.vy) && (Math.abs(vel.vx) + Math.abs(vel.vy)) > 0) {
    vx = Number(vel.vx)
    vy = Number(vel.vy)
  } else {
    const now = Date.now()
    const recent = dragTrail.filter((p) => now - p.t <= 140)
    if (recent.length >= 2) {
      const a = recent[0]
      const z = recent[recent.length - 1]
      const dt = (z.t - a.t) / 1000
      if (dt >= 0.02) {
        vx = (z.x - a.x) / dt
        vy = (z.y - a.y) / dt
      }
    }
  }
  const speed = Math.hypot(vx, vy)
  if (!isFinite(speed) || speed < THROW_MIN_SPEED) return null
  // 上限：甩得再猛也不许一帧飞出三屏（窗口会瞬移，看着像丢了）
  const cap = 3000
  const k = speed > cap ? cap / speed : 1
  return { vx: vx * k, vy: vy * k }
}

function startThrow(v) {
  if (!win || win.isDestroyed()) return
  const b = win.getBounds()
  const d = screen.getDisplayNearestPoint({
    x: b.x + Math.round(b.width / 2), y: b.y + Math.round(b.height / 2)
  })
  const wa = d.workArea
  const w = b.width, h = b.height
  const floorY = wa.y + wa.height - h
  if (walkTimer) walkStop(false)

  let x = b.x, y = Math.min(b.y, floorY)
  let vx = v.vx, vy = v.vy
  let last = Date.now()
  const t0 = last
  let landed = false, bounced = 0
  throwInfo = {
    flying: true, at: t0, from: { x: b.x, y: b.y }, to: null,
    peakY: y, bounces: 0, v0: { vx: Math.round(vx), vy: Math.round(vy) }, done: false
  }
  const notify = (phase, extra) => {
    try { win.webContents.send('pet:thrown', { phase, ...(extra || {}) }) } catch { /* 忽略 */ }
  }
  notify('fly', { vx, vy })

  if (throwTimer) clearInterval(throwTimer)
  throwTimer = setInterval(() => {
    if (!win || win.isDestroyed()) { endThrow('gone'); return }
    // 面板忽然展开 / 窗口被藏起来：先停，别在半空改尺寸
    if (expanded) { endThrow('expanded'); return }
    const now = Date.now()
    const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000))
    last = now

    vy += THROW_G * dt
    x += vx * dt
    y += vy * dt

    // 左右墙：弹回来，横向速度按 0.55 衰减
    if (x < wa.x) { x = wa.x; vx = Math.abs(vx) * 0.55; bounced++ }
    if (x + w > wa.x + wa.width) { x = wa.x + wa.width - w; vx = -Math.abs(vx) * 0.55; bounced++ }
    // 天花板（贴着屏幕顶飞出去）：顶一下就落回来
    if (y < wa.y) { y = wa.y; vy = Math.abs(vy) * 0.35 }

    // 地面：每帧按「当前窗口高度」重算。窗口高度偶尔会被面板对账改掉几像素，
    // 用起飞那一刻的高度一路算到底，落地就会比工作区底边多沉十几像素（脚被切掉）。
    const floorNow = wa.y + wa.height - (win.getBounds().height || h)
    if (y >= floorNow) {
      y = floorNow
      if (vy > 320) {
        vy = -vy * 0.34
        bounced++
        if (throwInfo) throwInfo.bounces = bounced
        notify('hit', { bounces: bounced, impact: Math.round(Math.abs(vy)) })
      } else {
        vy = 0
        if (!landed) { landed = true; throwInfo && (throwInfo.bounces = bounced); notify('hit', { bounces: bounced, impact: 0 }) }
      }
      vx *= landed ? Math.exp(-5.2 * dt) : 0.74
    }
    if (throwInfo && y < throwInfo.peakY) throwInfo.peakY = Math.round(y)

    win.setPosition(Math.round(x), Math.round(y))

    if (landed && Math.abs(vx) < 40) { endThrow('settled'); return }
    if (now - t0 > 6000) { endThrow('timeout'); return }
  }, 16)
}

/** 菜单/自检用的「替我扔一下」：不用真的去甩鼠标，也能看它飞 */
function throwFun() {
  if (!win || win.isDestroyed() || expanded) return false
  if (throwTimer) return false
  const dir = Math.random() < 0.5 ? -1 : 1
  startThrow({ vx: dir * (900 + Math.random() * 700), vy: -(650 + Math.random() * 350) })
  return true
}
ipcMain.on('pet:throw', (_e, p) => {
  const v = p && typeof p === 'object' ? p : null
  if (v && isFinite(v.vx) && isFinite(v.vy)) startThrow({ vx: Number(v.vx), vy: Number(v.vy) })
  else throwFun()
})

/** 收尾：存锚点、通知渲染层换回站姿。reason 只用于排查（自检也读它） */
function endThrow(reason) {
  const was = !!throwTimer
  if (throwTimer) { clearInterval(throwTimer); throwTimer = null }
  if (!win || win.isDestroyed()) return
  if (throwInfo) {
    throwInfo.flying = false
    throwInfo.done = true
    throwInfo.reason = reason
    throwInfo.to = win.getPosition()
    throwInfo.ms = Date.now() - throwInfo.at
  }
  if (!was) return
  // 落地/滑停之后的位置就是它以后该待的地方，别让下次启动跳回旧锚点
  try {
    // 最后再夹一次：不管飞行途中高度有没有被改过，收尾时都必须完整落在工作区里。
    // 少了这一句，「飞完沉到任务栏底下、脚被切掉」这种问题只会在某些缩放比例下出现。
    const nb = win.getBounds()
    const nd = screen.getDisplayNearestPoint({
      x: nb.x + Math.round(nb.width / 2), y: nb.y + Math.round(nb.height / 2)
    })
    const nwa = nd.workArea
    const fx = Math.max(nwa.x, Math.min(nwa.x + nwa.width - nb.width, nb.x))
    const fy = Math.max(nwa.y, Math.min(nwa.y + nwa.height - nb.height, nb.y))
    if (fx !== nb.x || fy !== nb.y) win.setPosition(fx, fy)
    const b = win.getBounds()
    config.ax = b.x + b.width
    config.ay = b.y + b.height
    saveConfig()
    win.webContents.send('pet:thrown', { phase: 'rest', reason })
  } catch { /* 忽略 */ }
}


// ── 走动：真的把窗口沿桌面底部挪过去 ──────────────────────
/**
 * 为什么要在主进程做：
 *   渲染层只能在自己那个 262×340 的小窗口里动，怎么动都出不了窗口。
 *   要让它「无聊了在屏幕上滑一段」，必须移动窗口本身。
 * 所以渲染层只负责发「往哪走、走多久」，位置动画放这里做，16ms 一帧。
 * 边界：不走出当前显示器工作区；面板展开时不走；用户一拖就停。
 */
let walkTimer = null

/**
 * 停止走动。
 * 只要是真的停下来了就要通知渲染层 —— 它要据此把侧身走路帧换回原地爬帧，
 * 不发的话窗口停了、人还在原地踏步。
 * edge=true 表示撞到屏幕边缘（渲染层会掉头继续走）。
 */
function walkStop(persist, edge, dir) {
  const wasWalking = !!walkTimer
  if (walkTimer) { clearInterval(walkTimer); walkTimer = null }
  if (persist !== false && win && !win.isDestroyed()) {
    const b = win.getBounds()
    config.ax = b.x + b.width
    config.ay = b.y + b.height
    saveConfig()
  }
  if (wasWalking && win && !win.isDestroyed()) {
    // side 是「它现在贴着哪一边」：撞右边就是靠右站着，渲染层据此选朝左/朝右的侧身帧。
    // 只说 edge:true 的话，渲染层只能靠猜，猜错就是「背对屏幕边」的怪姿势。
    const side = edge ? ((Number(dir) || 0) >= 0 ? 'right' : 'left') : null
    try { win.webContents.send('pet:walk-end', { edge: !!edge, side }) } catch { /* 忽略 */ }
  }
}

function walkStart(dir, ms) {
  if (!win || win.isDestroyed()) return
  // 还在半空飞着：这次走动不执行，照样回一句 walk-end（理由同下面面板那条）
  if (throwTimer) {
    try { win.webContents.send('pet:walk-end', { edge: false, rejected: true }) } catch { /* 忽略 */ }
    return
  }
  // 面板开着：这次走动不执行，但必须明确回一句 walk-end。
  // 以前这里是静默 return，渲染层已经把 walking 置成 true 却永远等不到通知，
  // 于是窗口不动、人一直挂在侧身走路帧上 —— 就是「老是侧着身僵在那儿」那个现象。
  if (expanded) {
    try { win.webContents.send('pet:walk-end', { edge: false, rejected: true }) } catch { /* 忽略 */ }
    return
  }
  if (walkTimer) return
  const d = dir >= 0 ? 1 : -1
  const step = 4.4 * scaleFactor()
  const until = Date.now() + Math.max(200, Math.min(12000, Number(ms) || 2000))
  walkTimer = setInterval(() => {
    if (!win || win.isDestroyed() || expanded) { walkStop(); return }
    const b = win.getBounds()
    const display = screen.getDisplayNearestPoint({ x: b.x + Math.round(b.width / 2), y: b.y + Math.round(b.height / 2) })
    const wa = display.workArea
    // 允许角色身体探出屏幕一点点，但不能整个窗口走出去
    const minX = wa.x - Math.round(b.width * 0.30)
    const maxX = wa.x + wa.width - Math.round(b.width * 0.70)
    let nx = b.x + d * step
    if (nx <= minX || nx >= maxX) {
      nx = Math.max(minX, Math.min(maxX, nx))
      win.setPosition(Math.round(nx), b.y)
      walkStop(undefined, true, d)       // 撞边：通知渲染层它贴着哪一边
      return
    }
    win.setPosition(Math.round(nx), b.y)
    if (Date.now() > until) {
      walkStop(undefined, false)         // 走完：通知渲染层换回原地姿势
    }
  }, 16)
}

ipcMain.on('pet:walk', (_e, payload) => {
  const dir = payload && typeof payload === 'object' ? payload.dir : payload
  const ms = payload && typeof payload === 'object' ? payload.ms : 2000
  walkStart(Number(dir) || 1, ms)
})
ipcMain.on('pet:walk-stop', () => walkStop())

// ── 数据 IPC ────────────────────────────────────────────────
ipcMain.handle('data:get', async () => getSnapshot())
ipcMain.handle('mood:get', () => readMood())
ipcMain.handle('mood:set', (_e, m) => {
  if (!m || typeof m !== 'object') return false
  writeMood({ pet: Number(m.pet) || 0, annoy: Number(m.annoy) || 0, bore: Number(m.bore) || 0 })
  return true
})
ipcMain.handle('config:get', () => ({ ...config }))
ipcMain.handle('config:set', (_e, patch) => {
  // profiles / activeProfile 也要过一遍收拾，别让人从界面传个半成品进来
  if (patch && typeof patch === 'object') {
    if (Array.isArray(patch.profiles)) {
      patch = { ...patch, profiles: normalizeProfiles(patch.profiles) }
      if (!patch.profiles.some((p) => p.id === (patch.activeProfile || config.activeProfile))) {
        patch.activeProfile = patch.profiles[0].id
      }
    }
  }
  // 走 updateConfig：存盘 + 刷新托盘 + 通知界面 + 按新尺寸重排窗口
  if (patch && typeof patch === 'object' && ('aiBaseUrl' in patch || 'aiModel' in patch)) {
    // 地址一律过一遍收拾：认不出来就退回官方，绝不留一个坏地址在配置里
    patch = { ...patch }
    if ('aiBaseUrl' in patch) patch.aiBaseUrl = normalizeAiBase(patch.aiBaseUrl) || AI_BASE_DEFAULT
    if ('aiModel' in patch) patch.aiModel = String(patch.aiModel || '').trim().slice(0, 60) || AI_MODEL_DEFAULT
  }
  updateConfig(patch)
  // 换连接目标 / 改手填数值 → 重新取一次数，别让面板挂着上一家的旧数字。
  // 注意：这里不能 await —— 取数要走网络，一旦等它，界面切档会卡住半秒以上。
  if (patch && ('activeProfile' in patch || 'profiles' in patch || 'wbCredits' in patch || 'wbCreditsAt' in patch || 'apiKey' in patch)) {
    setTimeout(async () => {
      if (!win || win.isDestroyed()) return
      try { win.webContents.send('data:update', await getSnapshot()) } catch { /* 忽略 */ }
    }, 0)
  }
  return { ...config }
})

// 让界面主动要一次最新快照（切目标、点刷新都用它）
ipcMain.handle('data:refresh', async () => getSnapshot())

// ── 唤起 Agent ──────────────────────────────────────────────
function launch(exe, label) {
  if (!fs.existsSync(exe)) {
    dialog.showMessageBox({ type: 'warning', message: label + ' 没找到', detail: '路径：' + exe })
    return
  }
  try {
    const child = spawn(exe, [], { detached: true, stdio: 'ignore' })
    child.unref()
  } catch (err) {
    dialog.showMessageBox({ type: 'error', message: '启动失败', detail: String(err.message || err) })
  }
}

/** 取完数再推给界面。不 await，界面不能等网络 */
function pushSnapshotLater() {
  setTimeout(async () => {
    if (!win || win.isDestroyed()) return
    try { win.webContents.send('data:update', await getSnapshot()) } catch { /* 忽略 */ }
  }, 0)
}

function newProfileId() {
  let id
  do {
    id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5)
  } while (config.profiles.some((p) => p.id === id))
  return id
}

function launchProfile(p) {
  if (!p) return
  const exe = p.exe || (p.kind === 'dsh' ? DSH_EXE : p.kind === 'wb' ? WORKBUDDY_EXE : '')
  if (!exe) {
    dialog.showMessageBox({
      type: 'warning',
      message: p.name + ' 还没设程序路径',
      detail: '在面板里点它右边的「改」，把 exe 路径填上（或者点「选」直接挑文件）。'
    })
    return
  }
  launch(exe, p.name)
}

/** 菜单里的「打开 xxx」：跟着 Agent 列表走，加了新的自动出现 */
function agentMenuItems() {
  const list = Array.isArray(config.profiles) && config.profiles.length ? config.profiles : BUILTIN_PROFILES
  return list.map((p) => ({
    label: '打开 ' + p.name + (p.id === config.activeProfile ? '（当前）' : ''),
    click: () => launchProfile(p)
  }))
}

ipcMain.on('agent:open', (_e, id) => launchProfile(resolveProfile(id)))
ipcMain.on('agent:open-dsh', () => launchProfile(resolveProfile('dsh')))
ipcMain.on('agent:open-workbuddy', () => launchProfile(resolveProfile('wb')))

// ── Agent 列表的增删改 ──────────────────────────────────────
ipcMain.handle('profile:save', (_e, raw) => {
  if (!raw || typeof raw !== 'object') return { ok: false, error: '参数不对' }
  const list = [...config.profiles]
  const id = (typeof raw.id === 'string' && raw.id.trim()) || newProfileId()
  const idx = list.findIndex((p) => p.id === id)
  const kind = KINDS.includes(raw.kind) ? raw.kind : 'custom'
  const patch = {
    name: typeof raw.name === 'string' ? raw.name.trim().slice(0, 24) : '',
    kind,
    exe: typeof raw.exe === 'string' ? raw.exe.trim() : '',
    unit: raw.unit === 'credit' ? 'credit' : 'cny'
  }
  if (idx >= 0) {
    list[idx] = { ...list[idx], ...patch }
  } else {
    if (list.length >= MAX_PROFILES) return { ok: false, error: '最多加 ' + MAX_PROFILES + ' 个' }
    list.push({ id, ...patch, manual: null })
  }
  const profiles = normalizeProfiles(list)
  // 新加的自动切过去，改现有的不动当前选择
  const activeProfile = idx >= 0 ? config.activeProfile : id
  updateConfig({ profiles, activeProfile })
  pushSnapshotLater()
  return { ok: true, profiles, activeProfile }
})

ipcMain.handle('profile:remove', (_e, id) => {
  const left = config.profiles.filter((p) => p.id !== id)
  if (!left.length) return { ok: false, error: '至少要留一个' }
  const profiles = normalizeProfiles(left)
  const activeProfile = config.activeProfile === id ? profiles[0].id : config.activeProfile
  updateConfig({ profiles, activeProfile })
  pushSnapshotLater()
  return { ok: true, profiles, activeProfile }
})

ipcMain.handle('profile:activate', (_e, id) => {
  if (!config.profiles.some((p) => p.id === id)) return { ok: false, error: '列表里没有这个' }
  updateConfig({ activeProfile: id })
  pushSnapshotLater()
  return { ok: true, activeProfile: id }
})

/** 手填数值：写到指定 profile 上（两个 WorkBuddy 档可以各填各的） */
ipcMain.handle('profile:manual', (_e, id, value) => {
  const idx = config.profiles.findIndex((p) => p.id === id)
  if (idx < 0) return { ok: false, error: '列表里没有这个' }
  const list = [...config.profiles]
  const n = value === null || value === '' ? null : Number(value)
  if (n !== null && (!isFinite(n) || n < 0)) return { ok: false, error: '要填个非负数字' }
  list[idx] = { ...list[idx], manual: n === null ? null : { v: n, at: Date.now() } }
  updateConfig({ profiles: list })
  pushSnapshotLater()
  return { ok: true, profiles: list }
})

ipcMain.handle('profile:pick-exe', async () => {
  try {
    const r = await dialog.showOpenDialog(win, {
      title: '选这个 Agent 的可执行文件',
      properties: ['openFile'],
      filters: process.platform === 'win32'
        ? [{ name: '程序', extensions: ['exe', 'bat', 'cmd', 'lnk'] }, { name: '全部', extensions: ['*'] }]
        : [{ name: '全部', extensions: ['*'] }]
    })
    if (r.canceled || !r.filePaths.length) return { ok: false }
    return { ok: true, path: r.filePaths[0] }
  } catch (err) {
    return { ok: false, error: String(err.message || err) }
  }
})

// ── DSH 配置读写（模型 / 推理档位）───────────────────────────
function readPatch() {
  try { return fs.readFileSync(PATCH_FILE, 'utf8') } catch { return null }
}

function backupOnce() {
  try {
    if (!fs.existsSync(PATCH_BACKUP) && fs.existsSync(PATCH_FILE)) {
      fs.copyFileSync(PATCH_FILE, PATCH_BACKUP)
    }
  } catch { /* 备份失败就别改文件了，下面的写入会报错 */ }
}

function readDshSettings() {
  const yml = readPatch()
  if (!yml) return { model: null, effort: null, ok: false }
  const model = (yml.match(/^\s*model:\s*(\S+)/m) || [])[1] || null
  const effort = (yml.match(/reasoningEffort:\s*(\w+)/) || [])[1] || null
  return { model, effort, ok: true }
}

/** 改 yml 里 agent-default-model 那一段，只替换目标行，其它内容原样保留 */
function patchDshSettings({ model, effort }) {
  const yml = readPatch()
  if (!yml) return { ok: false, error: '找不到 DSH 配置文件：' + PATCH_FILE }
  let out = yml

  if (model) {
    if (/^\s*model:\s*\S+/m.test(out)) {
      out = out.replace(/^(\s*)model:\s*\S+/m, (_m, sp) => sp + 'model: ' + model)
    } else {
      return { ok: false, error: '配置文件里没有 model 那一行，为避免改坏先不动' }
    }
  }
  if (effort) {
    if (/reasoningEffort:\s*\w+/.test(out)) {
      out = out.replace(/reasoningEffort:\s*\w+/, 'reasoningEffort: ' + effort)
    } else {
      out = out.replace(/^(\s*)model:\s*\S+/m, (m) => m + '\n    reasoningEffort: ' + effort)
    }
  }
  if (out === yml) return { ok: true, unchanged: true }

  try {
    backupOnce()
    fs.writeFileSync(PATCH_FILE, out, 'utf8')
    return { ok: true }
  } catch (err) {
    return { ok: false, error: String(err.message || err) }
  }
}

function restoreBackup() {
  try {
    if (!fs.existsSync(PATCH_BACKUP)) return { ok: false, error: '没有备份可还原（还没改过 DSH 配置）' }
    fs.copyFileSync(PATCH_BACKUP, PATCH_FILE)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: String(err.message || err) }
  }
}

ipcMain.handle('dsh:get-settings', () => readDshSettings())

ipcMain.handle('dsh:set-settings', (_e, patch) => {
  const clean = {}
  if (patch && typeof patch.model === 'string' && patch.model.trim()) {
    const m = patch.model.trim()
    if (!/^[A-Za-z0-9._:\/-]{2,80}$/.test(m)) return { ok: false, error: '模型名格式不对' }
    clean.model = m
  }
  if (patch && typeof patch.effort === 'string') {
    if (!['low', 'medium', 'high'].includes(patch.effort)) return { ok: false, error: '档位无效' }
    clean.effort = patch.effort
  }
  return patchDshSettings(clean)
})

ipcMain.handle('dsh:restore', () => restoreBackup())
ipcMain.handle('dsh:get-reasoning', () => readDshSettings().effort)

// ── 开机自启 ────────────────────────────────────────────────
function isAutoLaunchOn() {
  try { return app.getLoginItemSettings({ args: ['.'] }).openAtLogin } catch { return false }
}

function setAutoLaunch(on) {
  try {
    app.setLoginItemSettings({
      openAtLogin: on,
      path: process.execPath,
      args: [path.join(__dirname, 'main.js')]
    })
    return true
  } catch { return false }
}

// ── 角色上的右键快捷菜单 ────────────────────────────────────
/** 缩放：右键菜单里能一格一格按，也能点开面板拖滑杆 */
function nudgeScale(delta) {
  const cur = scaleFactor()
  const next = Math.max(0.55, Math.min(2.0, Math.round((cur + delta) * 100) / 100))
  updateConfig({ scale: next })
}

function sizeSubmenu() {
  const cur = Math.round(scaleFactor() * 100)
  return [
    { label: '放大一点  ＋5%', click: () => nudgeScale(0.05) },
    { label: '缩小一点  －5%', click: () => nudgeScale(-0.05) },
    { type: 'separator' },
    ...[0.7, 0.85, 1, 1.2, 1.45, 1.75].map((v) => ({
      label: Math.round(v * 100) + '%' + (Math.abs(scaleFactor() - v) < 0.01 ? '   ✓' : ''),
      click: () => updateConfig({ scale: v })
    })),
    { type: 'separator' },
    { label: '当前 ' + cur + '%（面板里可无级拖动）', enabled: false }
  ]
}

// ── 常用动作 ──────────────────────────────────────────────
// 「它经常做的那个动作」。auto 就是原来那套随机权重；选了别的，渲染层会把那个
// 姿势的权重抬一档（FAV_WEIGHT），它大部分时候做这个，偶尔也做点别的。
// 放在右键菜单而不是面板：面板展开后窗口已经很大，再加一行还要往上长一截。
// 2026-11-29 砍掉两项，理由不是「不好看」而是「选了会像坏了」：
//   · stretch（伸懒腰）本来只有 2 秒，当常用动作等于每隔几秒抽一下
//   · supine（躺着）和 prone（趴着）在屏幕上就是一个姿势的两个说法
// 砍了之后旧配置里存着的这两项要迁回 auto，否则会落进「列表里没有它」的空档。
const FAV_LABELS = [
  ['auto', '自动（随它自己）'],
  ['stand', '站着'],
  ['crawl', '来回走'],
  ['prone', '趴着'],
  ['sleep', '睡觉'],
  ['work', '坐桌前（上班）'],
  ['back', '背过身去']
]
const FAV_KEYS = FAV_LABELS.map(([k]) => k)

function favLabelOf(v) {
  const hit = FAV_LABELS.find(([k]) => k === (v || 'auto'))
  return hit ? hit[1] : FAV_LABELS[0][1]
}

function favSubmenu() {
  const cur = config.favAction || 'auto'
  const items = FAV_LABELS.map(([v, label]) => ({
    label,
    type: 'radio',
    checked: cur === v,
    click: () => {
      updateConfig({ favAction: v })
      // 点的是已经打勾的那一项：配置没变，渲染层收不到 onConfig，会像点了没反应。
      // 这里补一条明确指令 —— 尤其「坐桌前（上班）」常被这么点（想让它现在就坐下）。
      if (cur === v && win && !win.isDestroyed()) {
        try { win.webContents.send('ui:do', v) } catch { /* 忽略 */ }
      }
    }
  }))
  items.push({ type: 'separator' })
  // 选了同一个（radio 已经打勾）时配置没变，不会触发「换姿势」——
  // 给一条明确的重做入口，想再看一次就点它。
  if (cur !== 'auto') {
    items.push({
      label: '现在再做一次',
      click: () => {
        if (win && !win.isDestroyed()) { try { win.webContents.send('ui:do', cur) } catch { /* 忽略 */ } }
      }
    })
  }
  // 上班帧原来只认峰谷；这里说明白：把它设成常用动作，就不再受时段限制
  items.push({ label: '「坐桌前」不看峰谷，随时能看', enabled: false })
  return items
}

// ── 专注模式：接下来一段时间它不乱跑、不自己换姿势 ──────────
// 你正在写东西的时候，一只在屏幕上溜达的桌宠是干扰而不是陪伴。
// 这里只是「别动」，不等于关掉：看余额、摸头、说话都照常。
function focusLeftMs() {
  const until = Number(config.focusUntil)
  return isFinite(until) ? Math.max(0, until - Date.now()) : 0
}

function focusMenuLabel() {
  const left = focusLeftMs()
  if (left <= 0) return '别乱跑（专心干活）'
  const m = Math.ceil(left / 60000)
  return '专注中 · 还剩 ' + (m >= 60 ? Math.floor(m / 60) + ' 小时 ' + (m % 60) + ' 分' : m + ' 分钟')
}

function focusSubmenu() {
  const pick = (min) => () => updateConfig({ focusUntil: Date.now() + min * 60000 })
  return [
    { label: '专注 30 分钟', click: pick(30) },
    { label: '专注 1 小时', click: pick(60) },
    { label: '专注 2 小时', click: pick(120) },
    { type: 'separator' },
    { label: '现在就能动（取消专注）', click: () => updateConfig({ focusUntil: 0 }) }
  ]
}

function buildQuickMenu() {
  const send = (ch, payload) => {
    if (win && !win.isDestroyed()) { try { win.webContents.send(ch, payload) } catch { /* 忽略 */ } }
  }
  // 右键菜单是「随手点一下就关」的东西，越短越好。
  // 这一版把 Agent 切换、台词语言、AI 开关都挪走了（托盘和面板里都有），
  // 只留「此刻真的会想用的」：看数据、跟它说话、指挥动作、大小、再养一只、退出。
  return Menu.buildFromTemplate([
    { label: '看余额明细', click: () => send('ui:open-panel') },
    { label: '跟它说句话…', click: () => send('ui:open-chat') },
    { type: 'separator' },
    // 不用等它自己想起来：直接指挥它做点什么
    { label: '让它做点什么', submenu: [
      { label: '去走两圈', click: () => send('ui:do', 'walk') },
      { label: '伸个懒腰', click: () => send('ui:do', 'stretch') },
      { label: '趴一会儿', click: () => send('ui:do', 'prone') },
      { label: '睡一会儿', click: () => send('ui:do', 'sleep') },
      { label: '站起来', click: () => send('ui:do', 'stand') },
      { label: '背过身去', click: () => send('ui:do', 'back') },
      { label: '抛一下（看它飞）', click: () => { if (!throwFun()) send('ui:say-once', { text: '现在扔不了它（面板开着或者它已经在飞了）' }) } },
      { type: 'separator' },
      { label: '换皮套…', click: () => { send('ui:open-panel'); setTimeout(() => send('ui:open-skins'), 600) } }
    ] },
    // 常用动作：只调权重，不锁死。加在右键菜单里而不是面板里 ——
    // 面板一展开窗口就很大了，再加一行又要往上长一截，不值当。
    { label: '常用动作（当前：' + favLabelOf(config.favAction) + '）', submenu: favSubmenu() },
    { label: '动静程度（当前 ' + temperLabel() + '）', submenu: temperSubmenu() },
    { label: focusMenuLabel(), submenu: focusSubmenu() },
    // 多宠物同屏：第二只只会跟着做，不会自己乱跑
    { label: '再来一只（跟着做，也能摸）', type: 'checkbox', checked: !!config.mini, click: (item) => {
      updateConfig({ mini: item.checked })
      if (item.checked) openMini(); else closeMini()
    } },
    { type: 'separator' },
    { label: '角色大小（当前 ' + Math.round(scaleFactor() * 100) + '%）', submenu: sizeSubmenu() },
    { label: '立即刷新', click: async () => {
      if (!win || win.isDestroyed()) return
      const snap = await getSnapshot()
      send('data:update', snap)
    } },
    { type: 'separator' },
    { label: '操作说明', click: () => showHelp() },
    { label: '隐藏桌宠', click: () => { if (win) win.hide() } },
    { label: '退出', click: () => { app.isQuitting = true; app.quit() } }
  ])
}

function showHelp() {
  dialog.showMessageBox({
    type: 'info',
    message: '桌宠怎么玩',
    detail: [
      '点「¥ 胶囊」：打开/收起信息面板（唯一的数据入口）',
      '单击角色：逗它一下（看它此刻心情，随机一个反应）',
      '双击角色：连着蹦两下、撒爱心',
      '按住头顶 0.7 秒：摸头（爱心最多）',
      '按住脸 0.4 秒：捏脸，会脸红抗议',
      '按住手 0.4 秒：抓手，它会甩开',
      '按住脚 0.4 秒：戳脚，最痒',
      '按住身体 0.9 秒：趴下 / 起来',
      '拖动：拎着走，悬空超过 1 秒会挣扎、会抱怨',
      '用力甩一下再松手：真的把它扔出去（会飞、会撞墙弹、会滑一段）',
      '第二只（再来一只）：也能单独摸 —— 摸头冒爱心、点一下跳、连点两下转圈',
      'Ctrl + 滚轮（在角色上）：直接缩放',
      '右键角色：快捷菜单（让它做什么、常用动作、动静程度、大小、走动）',
      '托盘右键：分成「外观 / 行为 / 智能」三组，推理档位、提醒阈值、音效都在里面',
      '',
      '它会自己有事做：累了趴下、困了睡（冒 Zzz）、',
      '无聊了在桌面上侧身走来走去、偶尔伸个懒腰。',
      '摸太多它会烦，长时间没人理它会无聊。',
      '',
      '养成：摸头攒亲密度（面板「角色」旁边看等级），升级会撒爱心。',
      '健康：连着坐满 50 分钟它会喊你起来喝水，每天最多三次；',
      '      每天 22 点报一句今日小结（花了多少、占预算几成）。',
      '智能：面板最下面「模型」那块可以填自己的 API Key，',
      '      打开「让它说话」后台词由模型现编（默认关闭，关着不花钱）。',
      '专注：右键「别乱跑」选 30 分 / 1 小时 / 2 小时，这段时间它站着不动，',
      '      看余额、摸头、说话都照常；到点会说一句然后自己恢复。',
      '动静：「安静」它就待得久、「活泼」就多爬两圈 —— 这是长期的性格，跟专注不冲突。',
      '陪你：你在敲键盘它就坐到桌前一起干活；你走开 3 分半它自己去趴着，回来说一句。'
    ].join('\n')
  })
}

// ── 托盘 ────────────────────────────────────────────────────
/**
 * 托盘菜单：分四组，不再是一条十九项的长列表。
 *
 * 起因很实际：桌面托盘点开是一个纵向列表，项目一多就要滚轮找 —— 而托盘菜单
 * 恰恰是「想快速点一下就关掉」的东西，滚轮找一次就烦一次。
 * 分组的原则按「你要干什么」而不是按「代码里怎么实现」：
 *   外观＝它长什么样｜行为＝它怎么动｜智能＝接的模型和 Agent｜其余＝开关和退出
 * 一级保持 8 项，剩下的都进二级。
 */
function buildTrayMenu() {
  const s = readDshSettings()
  const effort = s.effort || '未知'

  const appearance = {
    label: '外观',
    submenu: [
      { label: '角色大小（当前 ' + Math.round(scaleFactor() * 100) + '%）', submenu: sizeSubmenu() },
      { label: '换个样子…', click: () => { if (win && !win.isDestroyed()) { win.show(); win.webContents.send('ui:open-panel'); setTimeout(() => { if (win && !win.isDestroyed()) win.webContents.send('ui:open-skins') }, 600) } } },
      {
        label: '再来一只（跟着做，也能摸）',
        type: 'checkbox',
        checked: !!config.mini,
        click: (item) => {
          updateConfig({ mini: item.checked })
          if (item.checked) openMini(); else closeMini()
        }
      },
      {
        label: '台词语言',
        submenu: [
          { label: '跟随系统', type: 'radio', checked: (config.lang || 'auto') === 'auto', click: () => updateConfig({ lang: 'auto' }) },
          { label: '中文', type: 'radio', checked: config.lang === 'zh', click: () => updateConfig({ lang: 'zh' }) },
          { label: 'English', type: 'radio', checked: config.lang === 'en', click: () => updateConfig({ lang: 'en' }) },
          { label: '日本語', type: 'radio', checked: config.lang === 'ja', click: () => updateConfig({ lang: 'ja' }) }
        ]
      }
    ]
  }

  const behavior = {
    label: '行为',
    submenu: [
      { label: '动静程度（当前 ' + temperLabel() + '）', submenu: temperSubmenu() },
      { label: focusMenuLabel(), submenu: focusSubmenu() },
      { label: '常用动作（当前：' + favLabelOf(config.favAction) + '）', submenu: favSubmenu() },
      { type: 'separator' },
      { label: '提醒设置', submenu: remindSubmenu() }
    ]
  }

  const smart = {
    label: '智能',
    submenu: [
      // 唯一会花钱的开关：默认关，开着的时候每句话都是一次 API 调用
      { label: '让它说话（每句都花钱）', type: 'checkbox', checked: !!config.ai, click: (item) => toggleAi(item) },
      { type: 'separator' },
      ...agentMenuItems(),
      { type: 'separator' },
      {
        label: 'DSH 推理档位（当前 ' + effort + '）',
        submenu: ['low', 'medium', 'high'].map((lv) => ({
          label: lv + (lv === effort ? '  ✓' : ''),
          click: () => {
            const r = patchDshSettings({ effort: lv })
            tray.setContextMenu(buildTrayMenu())
            dialog.showMessageBox({
              type: r.ok ? 'info' : 'error',
              message: r.ok ? '已改为 ' + lv : '改失败',
              detail: r.ok ? '重启 DeepSeek Harness 后生效。' : (r.error || '')
            })
          }
        }))
      },
      {
        label: '还原 DSH 原始配置',
        click: () => {
          const r = restoreBackup()
          tray.setContextMenu(buildTrayMenu())
          dialog.showMessageBox({
            type: r.ok ? 'info' : 'warning',
            message: r.ok ? '已还原' : '没还原',
            detail: r.ok ? '已恢复成桌宠第一次改动前的配置，重启 DSH 生效。' : (r.error || '')
          })
        }
      }
    ]
  }

  return Menu.buildFromTemplate([
    { label: '看余额明细', click: () => { if (win && !win.isDestroyed()) { win.show(); win.webContents.send('ui:open-panel') } } },
    { label: '跟它说句话…', click: () => { if (win && !win.isDestroyed()) { win.show(); win.webContents.send('ui:open-chat') } } },
    { type: 'separator' },
    appearance,
    behavior,
    smart,
    { type: 'separator' },
    {
      label: '开机自动启动',
      type: 'checkbox',
      checked: isAutoLaunchOn(),
      click: (item) => { setAutoLaunch(item.checked) }
    },
    { label: '操作说明', click: () => showHelp() },
    { label: '显示/隐藏桌宠', click: () => { if (win) win.isVisible() ? win.hide() : win.show() } },
    { label: '退出', click: () => { app.isQuitting = true; app.quit() } }
  ])
}

/** 「让它说话」的开关逻辑：托盘和右键菜单共用一份，免得两处行为不一样 */
function toggleAi(item) {
  if (item.checked && !config.apiKey) {
    item.checked = false
    dialog.showMessageBox(win || undefined, {
      type: 'info',
      message: '需要先填 API Key',
      detail: [
        'DSH 的登录态只能查余额，不能调模型 —— 官方没开放用账号身份调用 /chat/completions，',
        '所以这个功能只能用 API Key 付费，和 DSH 的钱包是分开的。',
        '',
        '面板里「API Key」那一行填自己的 sk- 开头的 key 就能开。',
        '',
        '开之前想清楚：这是这个程序唯一会花钱的功能。',
        '关着的时候一句模型都不调，仍然是零 token。'
      ].join('\n')
    })
    return
  }
  updateConfig({ ai: item.checked })
}

/** 提醒设置：余额线 / 每日预算 / 音效 / 台词 / 到点提醒 / 提醒间隔 */
function remindSubmenu() {
  return [
    {
      label: '余额低于（当前 ¥' + config.lowBalanceWarn + '）',
      submenu: [0.5, 1, 2, 5, 10].map((v) => ({
        label: '¥' + v + (config.lowBalanceWarn === v ? '   ✓' : ''),
        click: () => updateConfig({ lowBalanceWarn: v })
      }))
    },
    {
      label: '每日预算（当前 ¥' + config.dailyBudget + '）',
      submenu: [1, 2, 5, 10, 20, 50].map((v) => ({
        label: '¥' + v + (config.dailyBudget === v ? '   ✓' : ''),
        click: () => updateConfig({ dailyBudget: v })
      }))
    },
    { type: 'separator' },
    { label: '音效', type: 'checkbox', checked: !!config.sound, click: (item) => updateConfig({ sound: item.checked }) },
    { label: '随机台词', type: 'checkbox', checked: !!config.say, click: (item) => updateConfig({ say: item.checked }) },
    { label: '到点提个醒（坐久了 / 22 点小结）', type: 'checkbox', checked: config.remind !== false, click: (item) => updateConfig({ remind: item.checked }) },
    {
      label: '坐多久提醒一次（当前 ' + (config.remindEvery || 50) + ' 分钟）',
      submenu: [30, 50, 90, 120].map((v) => ({
        label: v + ' 分钟' + ((config.remindEvery || 50) === v ? '   ✓' : ''),
        click: () => updateConfig({ remindEvery: v })
      }))
    }
  ]
}

/** 动静程度的三档（quiet / normal / lively） */
const TEMPER_LABELS = [
  ['quiet', '安静（少动，待得久）'],
  ['normal', '正常'],
  ['lively', '活泼（多爬，换得勤）']
]
function temperLabel() {
  const hit = TEMPER_LABELS.find(([k]) => k === (config.temper || 'normal'))
  return hit ? hit[1] : TEMPER_LABELS[1][1]
}
function temperSubmenu() {
  const cur = config.temper || 'normal'
  const items = TEMPER_LABELS.map(([v, label]) => ({
    label,
    type: 'radio',
    checked: cur === v,
    click: () => updateConfig({ temper: v })
  }))
  // 「动不动」和「动多少」是同一件事的两端，放在一组里比拆到两个地方找更顺
  items.push({ type: 'separator' })
  items.push({
    label: '允许自己在屏幕上走动',
    type: 'checkbox',
    checked: config.roam !== false,
    click: (item) => updateConfig({ roam: item.checked, roamSet: true })
  })
  return items
}

function createTray() {
  try {
    let icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'whale-idle.png'))
    if (!icon.isEmpty()) icon = icon.resize({ width: 16, height: 16 })
    tray = new Tray(icon)
    tray.setToolTip('DSH 鲸鱼桌宠')
    tray.setContextMenu(buildTrayMenu())
    tray.on('click', () => { if (win) { win.show(); win.focus() } })
  } catch { /* 托盘失败不影响桌宠本体 */ }
}

// ── 单实例：双击两次图标不该开出两只 ────────────────────────
// 两只同时跑，会各自读一遍账本、各自往同一个 config.json 里写 —— 缩放、皮套、
// 常用动作会被另一只的旧值覆盖，表现就是「设置老是自己变回去」。
// 自检模式不退出：自检进程可能跟用户正在跑的那只撞上，撞上了也要照常跑完。
// 但要照常去「要一次锁」—— 拿到了才谈得上验证「第二个实例会被挡住」。
const SINGLE_LOCK_ENABLED = !process.env.PET_SELFTEST
let singleLockOk = true
if (SINGLE_LOCK_ENABLED) {
  singleLockOk = app.requestSingleInstanceLock()
  if (!singleLockOk) {
    trace('second-instance-quit', '已经有桌宠在跑，这次启动直接退出')
    app.quit()
  } else {
    app.on('second-instance', () => focusExisting())
  }
} else {
  // 自检：尽力拿锁（拿不到说明用户那只在跑，也算「已被挡住」），但绝不退出
  try { singleLockOk = app.requestSingleInstanceLock() } catch { singleLockOk = false }
  if (singleLockOk) app.on('second-instance', () => focusExisting())
}

/** 第二个实例来敲门：把已经在跑的那只叫到前面（用户会以为「点了没反应」） */
function focusExisting() {
  if (!win || win.isDestroyed()) return
  if (!win.isVisible()) win.show()
  try { win.setAlwaysOnTop(config.alwaysOnTop, 'screen-saver') } catch { /* 忽略 */ }
  // 面板撑着的时候别顶掉它，只在不碍事的气泡里说一句
  if (!expanded) {
    try { win.webContents.send('ui:say-once', { text: '我已经在了，别开两只', ms: 2600 }) } catch { /* 忽略 */ }
  }
  trace('second-instance', '已有实例，已把窗口叫到前面')
}

// ── 显示器变化 / 休眠唤醒：把窗口重新摆回来 ────────────────────
/**
 * 拔掉副屏、改系统缩放、合盖再打开 —— 这三种情况 Electron 都不会替你重排窗口。
 * 结果就是窗口落在「已经没有的显示器」上，人看不见它，只剩托盘能救。
 * 统一走这一个入口：撤掉可能被挂起的走动定时器、重算锚点、重排、再通知渲染层。
 */
let relayoutTimer = null
function scheduleRelayout(reason, delay) {
  if (relayoutTimer) clearTimeout(relayoutTimer)
  relayoutTimer = setTimeout(() => {
    relayoutTimer = null
    relayoutNow(reason)
  }, typeof delay === 'number' ? delay : 260)   // 显示器变化会连发好几下，等一下再动
}

/** 这个点还落在某块屏幕的工作区里吗（拔掉显示器后它的坐标就悬空了） */
function pointOnAnyDisplay(x, y) {
  return screen.getAllDisplays().some((d) => {
    const wa = d.workArea
    return x > wa.x && x <= wa.x + wa.width && y > wa.y && y <= wa.y + wa.height
  })
}

function relayoutNow(reason) {
  if (!win || win.isDestroyed()) return
  if (dragOffset) return                    // 你正拖着它，别跟你抢

  // 走动用的是 setTimeout/setInterval：休眠时被系统挂起，醒来会一起补触发 → 先正经停掉
  // （走 walkStop 而不是自己 clearInterval：它要负责通知渲染层把侧身帧换回来）
  if (walkTimer) walkStop(false)

  // 锚点悬空（在已经没有的那块屏上）→ 挪回主屏右下角
  const def = defaultAnchor()
  const ax = typeof config.ax === 'number' ? config.ax : def.ax
  const ay = typeof config.ay === 'number' ? config.ay : def.ay
  if (!pointOnAnyDisplay(ax, ay)) {
    config.ax = def.ax
    config.ay = def.ay
    saveConfig()
  }

  applyBounds(expanded)

  // 第二只按主宠重摆（显示器一变，它多半也落在屏外了）
  if (miniWin && !miniWin.isDestroyed()) {
    const p = miniBounds()
    if (p) { try { miniWin.setPosition(p.x, p.y, false) } catch { /* 忽略 */ } }
  }

  // 告诉渲染层「环境换了」：收回走姿、重置帧时钟，免得醒过来先僵在原地
  try { win.webContents.send('ui:resume', { reason }) } catch { /* 忽略 */ }
  trace('relayout', reason)
}

// ── 渲染进程崩了要自己爬起来 ──────────────────────────────────
// 以前只往 crash.log 写一行，人是看不到的 —— 屏幕上一张静止的图卡在那儿，
// 只能手动重启。现在自动 reload，一分钟内连崩三次以上才放弃（多半是代码/环境问题）。
const CRASH_WINDOW_MS = 60 * 1000
const CRASH_MAX = 3
let crashTimes = []
let rebuildCount = 0

function handleRendererGone(detail) {
  const reason = (detail && detail.reason) || 'unknown'
  trace('render-gone-detail', JSON.stringify(detail))
  if (reason === 'clean-exit') return

  const now = Date.now()
  crashTimes = crashTimes.filter((t) => now - t < CRASH_WINDOW_MS)
  crashTimes.push(now)
  if (crashTimes.length > CRASH_MAX) {
    trace('render-rebuild-giveup', '一分钟内崩了 ' + crashTimes.length + ' 次，不再自动重建')
    return
  }
  rebuildCount++
  trace('render-rebuild', '渲染进程挂了（' + reason + '），自动重建第 ' + rebuildCount + ' 次')
  setTimeout(() => {
    if (!win || win.isDestroyed()) return
    try {
      win.webContents.reload()
    } catch (e) {
      trace('render-rebuild-fail', (e && e.message) || String(e))
    }
  }, 400)
}

// ── 生命周期 ────────────────────────────────────────────────
app.whenReady().then(() => {
  if (SINGLE_LOCK_ENABLED && !singleLockOk) return   // 没抢到锁：另一个实例已经在跑了
  loadConfig()
  createWindow()
  createTray()
  // 上次退出时还在专注窗口里（focusUntil 存盘了）→ 把托盘标签续上，别显示成「没在专注」
  scheduleFocusMenuRefresh()
  // 上次关程序时「跟随的那只」是开着的，就把它放回来
  if (config.mini) setTimeout(() => openMini(), 1200)

  setInterval(async () => {
    if (!win || win.isDestroyed()) return
    try { win.webContents.send('data:update', await getSnapshot()) } catch { /* 窗口可能正在关闭 */ }
  }, REFRESH_MS)

  hookEnvironment()
})

/**
 * 环境变化的三类监听。
 * 只在 ready 之后挂 —— screen / powerMonitor 在 ready 之前拿到的是空壳。
 */
function hookEnvironment() {
  // ① 显示器增删、缩放变化：窗口和锚点都要重算
  screen.on('display-added', () => scheduleRelayout('display-added', 600))
  screen.on('display-removed', () => scheduleRelayout('display-removed', 600))
  screen.on('display-metrics-changed', () => scheduleRelayout('display-metrics', 600))

  // ② 合盖再打开 / 锁屏解锁：定时器被挂起过，走姿和环境都得重置
  powerMonitor.on('resume', () => scheduleRelayout('resume', 900))
  powerMonitor.on('unlock-screen', () => scheduleRelayout('unlock', 900))

  // ③ 开机自启那种「刚起来还没屏幕信息」的情况，起来后补一次
  setTimeout(() => { if (win && !win.isDestroyed()) relayoutNow('startup-settle') }, 2200)

  // ④ 你还在不在电脑前 —— 每 5 秒报一次「键鼠静默了多少秒」。
  //    它靠这个决定「陪你一起干活」还是「你走了我也歇会儿」。
  //    这个数只有系统知道（powerMonitor.getSystemIdleTime 数的是全系统键鼠），
  //    窗口里的 mousemove 只能看到鼠标在自己身上那几像素。
  setInterval(() => {
    if (!win || win.isDestroyed()) return
    let idle = 0
    try { idle = powerMonitor.getSystemIdleTime() } catch { return }   // 个别平台不支持就一整条都不发
    try { win.webContents.send('pet:idle', { sec: idle }) } catch { /* 窗口正在关闭 */ }
  }, 5000)
}

app.on('window-all-closed', () => {
  // 桌宠靠托盘活着：窗口只是隐藏，不退出应用
})

// ── 可见性救援：万一窗口被甩到所有显示器之外，2.5 秒内自己拉回来 ──
// 用户口中的「消失了」有一半是这种情况（进程还在，但屏幕上看不到）。
setInterval(() => {
  if (!win || win.isDestroyed() || dragOffset || walkTimer) return
  const b = win.getBounds()
  const d = screen.getDisplayNearestPoint({
    x: Math.round(b.x + b.width / 2),
    y: Math.round(b.y + b.height / 2)
  })
  const wa = d.workArea
  // 与工作区没有任何交集（留 4px 容差）才算真的跑丢
  const visible = !(
    b.x + b.width <= wa.x + 4 ||
    b.x >= wa.x + wa.width - 4 ||
    b.y + b.height <= wa.y + 4 ||
    b.y >= wa.y + wa.height - 4
  )
  if (!visible) {
    const def = defaultAnchor()
    config.ax = def.ax
    config.ay = def.ay
    saveConfig()
    applyBounds(expanded)
    trace('rescue', '窗口跑到屏幕外，已拉回。原 bounds=' + JSON.stringify(b))
  }
}, 2500)

app.on('before-quit', () => { app.isQuitting = true })

// ── 退出取证：现场「捏一下就消失」，必须能分清是崩了还是被关了 ──
// 主进程异常、渲染进程挂掉、quit 调用栈全部落盘，下次复现直接看 crash.log
const CRASH_LOG = path.join(app.getPath('userData'), 'crash.log')
function trace(tag, detail) {
  try {
    const line = '[' + new Date().toISOString() + '] ' + tag + ' ' + detail + '\n'
    fs.appendFileSync(CRASH_LOG, line)
  } catch { /* 忽略 */ }
}
process.on('uncaughtException', (e) => trace('main-uncaught', (e && e.stack) || String(e)))
process.on('unhandledRejection', (e) => trace('main-rejection', (e && e.stack) || String(e)))
app.on('render-process-gone', (_e, _wc, d) => trace('render-gone', JSON.stringify(d)))
app.on('child-process-gone', (_e, d) => trace('child-gone', JSON.stringify(d)))
app.on('before-quit', () => {
  const st = new Error('quit-trace').stack || ''
  trace('quit', st.split('\n').slice(2, 7).join(' | '))
  // 退出前把攒着的情绪立刻落盘，不然最后 3 秒的抚摸白摸
  clearTimeout(moodSaveTimer)
  if (moodPending) {
    try {
      const f = MOOD_FILE()
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, JSON.stringify({ ...moodPending, at: Date.now() }), 'utf8')
      moodPending = null
    } catch { /* 忽略 */ }
  }
})
