/**
 * 发版脚本：建 Release + 上传绿色版 zip。
 * 只用一次，不做成通用工具。
 * 用法：GH_TOKEN=xxx node scripts/upload-release.mjs
 */
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'

const TOKEN = process.env.GH_TOKEN
if (!TOKEN) { console.error('缺 GH_TOKEN'); process.exit(1) }

const REPO = 'cmbqz/dsh-whale-pet'
const TAG = 'v1.8.0'
// 相对项目根，脚本从项目根跑；不用 /tmp（Windows 下 node 会解析成 C:\tmp）
const ZIP = 'DSH-whale-pet-win64.zip'
const ASSET = 'DSH-whale-pet-win64.zip'

const NOTES = `## 修掉重影 + 打滚不再是钟表指针

### 重影 / 四条腿
- **根因是切姿势的 130ms 交叉淡入**：两张不同的帧同时半透明画在画布上 —— 侧身走路叠侧身走路就是**四条腿**，走路叠趴下就是**重影**。
- 现在整条淡入机制删掉，改成**硬切 + 一次"落位压缩"**补手感。真帧之间本来就该像翻页一样切。

### 打滚不再像钟表指针
- 以前是绕脚底匀速转 360°：像指针，而且转到一半上半身**钻进桌面里**，所以看着"很人机"。
- 现在：蹲一下蓄力 → 弹起 46px → 空中翻一周（转动中心挪到腰上，按角度自动收小避免被画布边缘切掉）→ 落地压一下回弹。

### 新素材
- **朝左走两拍**（不是把朝右的翻转 —— 翻转会把光影一起翻过去）
- **悬空帧**：被拎起来时切它，不再靠把站姿拉长

### 互动
- 鼠标靠近会**侧过身来看你**；烦躁时会故意别过头
- **烦躁 ≥5 时抓手 / 戳脚会被躲开**：往你点不到的一侧挪几步

### 情绪会记住了
- 三个量存进 \`mood.json\`，重启还认得你
- 读回时按离线时长打折：亲密度半衰期 14 小时、烦躁隔夜清零、无聊缓慢累积

自检 84 → 88，全绿。`

const api = (path, opts = {}) => fetch('https://api.github.com' + path, {
  ...opts,
  headers: {
    Authorization: 'Bearer ' + TOKEN,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'dsh-whale-pet-release',
    ...(opts.headers || {})
  }
})

// 1. 建 release（已存在就复用）
let rel = null
let res = await api(`/repos/${REPO}/releases`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ tag_name: TAG, name: 'v1.8.0 修重影 + 翻跟头 + 情绪记忆', body: NOTES, draft: false, prerelease: false })
})

if (res.ok) {
  rel = await res.json()
  console.log('release 已创建', rel.html_url)
} else {
  const t = await res.text()
  if (res.status === 422) {
    console.log('release 已存在，取回来复用并更新说明')
    const g = await api(`/repos/${REPO}/releases/tags/${TAG}`)
    if (!g.ok) { console.error('取 release 失败', await g.text()); process.exit(1) }
    rel = await g.json()
    const u = await api(`/repos/${REPO}/releases/${rel.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'v1.8.0 修重影 + 翻跟头 + 情绪记忆', body: NOTES })
    })
    if (u.ok) rel = await u.json()
  } else {
    console.error('建 release 失败', res.status, t.slice(0, 300))
    process.exit(1)
  }
}

// 2. 已经传过同名 asset 就先删（可重跑）
for (const a of (rel.assets || [])) {
  if (a.name === ASSET) {
    const d = await api(`/repos/${REPO}/releases/assets/${a.id}`, { method: 'DELETE' })
    console.log('删掉旧 asset', a.id, d.status)
  }
}

// 3. 上传。用 curl：151 MB 走 Buffer 上传没必要，curl 更省内存也能看进度
const upload = rel.upload_url.replace('{?name,label}', `?name=${encodeURIComponent(ASSET)}`)
console.log('上传中…', (fs.statSync(ZIP).size / 1048576).toFixed(1) + ' MB')
try {
  const out = execFileSync('curl', [
    '-sS', '-X', 'POST',
    '-H', 'Authorization: Bearer ' + TOKEN,
    '-H', 'Content-Type: application/zip',
    '-H', 'User-Agent: dsh-whale-pet-release',
    '-H', 'Accept: application/vnd.github+json',
    '--data-binary', '@' + ZIP,
    upload
  ], { maxBuffer: 8 * 1024 * 1024 }).toString()
  const j = JSON.parse(out)
  console.log('上传完成', j.state, (j.size / 1048576).toFixed(1) + ' MB')
  console.log('直链', j.browser_download_url)
} catch (err) {
  console.error('上传失败', String(err.message).slice(0, 300))
  process.exit(1)
}
