/**
 * 把 dist 里的绿色版目录压成一个 zip（Windows 自带 Compress-Archive，不需要额外依赖）。
 * 用法：node scripts/zip-dist.js
 */
const path = require('node:path')
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')

const ROOT = path.join(__dirname, '..')
const SRC = process.env.PET_OUT_DIR
  ? path.resolve(process.env.PET_OUT_DIR)
  : path.join(ROOT, 'dist', 'DSH鲸鱼桌宠-win64')
const ZIP = path.join(path.dirname(SRC), path.basename(SRC) + '.zip')

if (!fs.existsSync(SRC)) {
  console.error('还没打包，先跑 npm run build')
  process.exit(1)
}
if (fs.existsSync(ZIP)) fs.rmSync(ZIP, { force: true })

console.log('压缩中（300 MB 左右，需要十几秒）…')
execFileSync('powershell', [
  '-NoProfile',
  '-Command',
  'Compress-Archive -Path (Join-Path $env:SRC \'*\') -DestinationPath $env:DST -CompressionLevel Optimal -Force'
], {
  stdio: 'inherit',
  env: { ...process.env, SRC, DST: ZIP }
})

const size = (fs.statSync(ZIP).size / 1024 / 1024).toFixed(1)
console.log('完成：' + ZIP)
console.log('体积：' + size + ' MB')
