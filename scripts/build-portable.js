/**
 * 打包脚本：把 Electron 运行时 + 本项目源码组装成一个「解压即用」的绿色版目录。
 *
 * 为什么不用 electron-builder / electron-packager：
 *   那两个工具会重新下载一份 Electron（约 300 MB），而 node_modules 里已经有一份了。
 *   这里直接复用它，离线也能打包，速度快、可控。
 *
 * 用法：node scripts/build-portable.js
 * 产物：dist/DSH鲸鱼桌宠-win64/  （双击里面的 exe 就能跑）
 */

const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const ELECTRON_DIST = path.join(ROOT, 'node_modules', 'electron', 'dist')
// 允许输出到别处（PET_OUT_DIR）。打包时旧版本可能正开着、文件被占用，
// 换个目录就能在不关掉它的前提下产出新版。
const OUT_DIR = process.env.PET_OUT_DIR
  ? path.resolve(process.env.PET_OUT_DIR)
  : path.join(ROOT, 'dist', 'DSH鲸鱼桌宠-win64')
const APP_DIR = path.join(OUT_DIR, 'resources', 'app')
const EXE_NAME = 'DSH鲸鱼桌宠.exe'

// 只留中文和英文语言包，其余 53 个能省 40 多 MB
const KEEP_LOCALES = new Set(['zh-CN.pak', 'en-US.pak', 'zh-TW.pak'])

// 要打进 resources/app 的项目文件（源码），node_modules 一律不要
// skins 必须带上：皮套目录是功能的一部分，漏了打包版就只剩兜底那一张图
const APP_FILES = ['main.js', 'preload.js', 'package.json', 'renderer', 'assets', 'skins']

function rmrf(p) {
  if (!fs.existsSync(p)) return
  try {
    fs.rmSync(p, { recursive: true, force: true })
    return
  } catch { /* 有些受管环境不让直接删目录，往下走 */ }
  // 退一步：把旧产物挪开就行，别让构建卡在「删不掉」上。
  // 挪开的目录不在 OUT_DIR 里，不会被打进 zip。
  const aside = p + '.old-' + Date.now()
  try {
    fs.renameSync(p, aside)
    console.log('  旧产物删不掉，已挪到 ' + path.basename(aside) + '（可手动删除）')
  } catch {
    console.log('  旧产物无法清理，覆盖写入')
  }
}

function copyDir(src, dst, filter) {
  fs.mkdirSync(dst, { recursive: true })
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name)
    const d = path.join(dst, entry.name)
    if (filter && !filter(entry.name, s)) continue
    if (entry.isDirectory()) copyDir(s, d, filter)
    else fs.copyFileSync(s, d)
  }
}

function dirSizeMB(p) {
  let total = 0
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name)
      if (e.isDirectory()) walk(f)
      else total += fs.statSync(f).size
    }
  }
  if (fs.existsSync(p)) walk(p)
  return (total / 1024 / 1024).toFixed(1)
}

// ── 开始 ────────────────────────────────────────────────────
if (!fs.existsSync(ELECTRON_DIST)) {
  console.error('找不到 Electron 运行时：' + ELECTRON_DIST)
  console.error('先执行 npm install 再打包。')
  process.exit(1)
}

console.log('清理旧产物…')
rmrf(OUT_DIR)
fs.mkdirSync(OUT_DIR, { recursive: true })

console.log('复制 Electron 运行时…')
copyDir(ELECTRON_DIST, OUT_DIR, (name, full) => {
  // 精简：多余语言包、默认应用壳、调试符号
  if (path.basename(full) === 'locales') return true       // 目录本身要，里面的文件按白名单筛
  // 语言包在复制阶段就过滤掉：事后循环 unlink 会被安全策略当成批量删除拦下来
  if (path.basename(path.dirname(full)) === 'locales') return KEEP_LOCALES.has(name)
  if (name === 'default_app.asar') return false
  if (name.endsWith('.pdb')) return false
  return true
})

// 主程序改名
const exeSrc = path.join(OUT_DIR, 'electron.exe')
if (fs.existsSync(exeSrc)) {
  fs.renameSync(exeSrc, path.join(OUT_DIR, EXE_NAME))
} else {
  console.error('没找到 electron.exe，打包中止')
  process.exit(1)
}

// 默认应用壳不要
const defAsar = path.join(OUT_DIR, 'resources', 'default_app.asar')
if (fs.existsSync(defAsar)) fs.unlinkSync(defAsar)

// 源码放 resources/app
console.log('写入应用源码…')
fs.mkdirSync(APP_DIR, { recursive: true })
for (const f of APP_FILES) {
  const s = path.join(ROOT, f)
  if (!fs.existsSync(s)) { console.warn('  跳过不存在的：' + f); continue }
  const d = path.join(APP_DIR, f)
  if (fs.statSync(s).isDirectory()) copyDir(s, d)
  else fs.copyFileSync(s, d)
}

// 打包时把 productName 写进去，任务管理器里显示中文名
const pkgPath = path.join(APP_DIR, 'package.json')
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
pkg.productName = 'DSH鲸鱼桌宠'
pkg.description = 'DSH 鲸鱼桌宠：桌面常驻显示 DeepSeek 余额与今日用量，零 token 消耗'
delete pkg.devDependencies
delete pkg.scripts
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2), 'utf8')

// 附一份使用说明在根目录
const readme = [
  'DSH鲸鱼桌宠（绿色版，免安装）',
  '',
  '1. 双击「' + EXE_NAME + '」即可运行，不需要装 Node、不需要装任何依赖。',
  '2. 首次运行会在系统托盘出现图标，桌面右下角出现角色和「¥ 余额」胶囊。',
  '3. 想开机自动启动：右键托盘图标 → 勾选「开机自动启动」。',
  '4. 想卸载：右键托盘图标 → 退出，然后删掉整个文件夹即可，不写注册表、不留残留。',
  '   配置存在 %APPDATA%\\dsh-whale-pet\\config.json，删掉即恢复默认。',
  '',
  '零 token 说明：本程序只读本地账本文件、只请求 DeepSeek 官方余额接口，',
  '全程不调用任何大模型，挂着不消耗 token。',
  '',
  '余额从哪来：优先用 DeepSeek Harness（DSH）已登录的账号凭据直连官方接口；',
  '取不到时退化为读 DSH 插件的本地账本。所以需要本机装过并登录过 DSH。'
].join('\r\n')
fs.writeFileSync(path.join(OUT_DIR, '使用说明.txt'), readme, 'utf8')

console.log('')
console.log('打包完成：' + OUT_DIR)
console.log('总体积：' + dirSizeMB(OUT_DIR) + ' MB')
console.log('主程序：' + EXE_NAME)
