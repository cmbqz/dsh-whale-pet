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
const TAG = 'v1.7.0'
// 相对项目根，脚本从项目根跑；不用 /tmp（Windows 下 node 会解析成 C:\tmp）
const ZIP = 'DSH-whale-pet-win64.zip'
const ASSET = 'DSH-whale-pet-win64.zip'

const NOTES = `## 走动不再是纸片 + 真互动

### 走得像纸片（根因修掉）
- **翻面不再插值**：以前朝向从 1 缓动到 -1 会穿过 0，横向缩放归零那几帧角色被压成一条竖线 —— 这就是"走动时变成一个纸片"的直接原因。改成瞬切 + 一次蹬地压缩，把突兀感变成"转身"这个动作。
- **走动换侧身帧**：新画了 3/4 侧身走路两拍（左右腿交替）和侧身爬行两拍。真的在桌面上移动时切侧身，停住换回原地姿势。正面立绘水平平移才是纸片感的根，这次从素材上解决。
- **体积感**：容器加透视，身体随每一步轻微左右侧转（rotateY ±5.5°），影子跟步伐缩放。

### 爬得多了
- 余额见底时不再把爬行 60% 概率改成趴着（以前越缺钱它越不动）
- 站立停留 7~16 秒压到 5~11 秒，爬行权重 4→7，单次走动 5~9 秒延长到 7~12 秒

### 互动（按部位，不是按心情随机）
- 摸头 → 爱心；捏脸 → 脸红抗议；抓手 → 甩开；戳脚 → 最痒
- 拖动悬空超过 1.1 秒会挣扎：乱蹬、抱怨"放我下来"
- **情绪层**：亲密度 / 烦躁 / 无聊三个量累积与衰减，影响台词、想不想动、走不走路；深夜会困
- 右键 →「让它做点什么」：去走两圈 / 伸懒腰 / 趴一会儿 / 睡一会儿 / 站起来 / 换皮套

### 台词中 / 英 / 日三套
跟系统语言走，也能在右键菜单锁死一套。

### 可选：让它说话（会花钱，默认关）
接 \`deepseek-chat\` 现编台词，每天限 200 句、两次至少隔 12 秒，面板底部实时显示"它自己花了 ¥0.00xx"。
**只能用 API Key**：DSH 存的登录态是平台会话 token，只能查余额，调不了 \`/chat/completions\`，官方没开放用账号身份调模型。

### 修掉的两个显示问题
- **"上一轮"补日期**：昨天花的 ¥0.0741 挂在"上一轮"下面、旁边却是"今日已用 ¥0.00"，两行放一起会让人以为数据错了。现在显示"昨天 · 1.04M tok"
- **补法定节假日谷价表**：以前没做节假日，元旦春节这种"工作日放假"会被误判成高峰价。规则与 DSH 官方鲸鱼插件同源（工作日 9-12/14-18 高峰，周末与法定节假日全天谷价）

### 其他
- 自检 78 → **84 项**，新增：侧身走路帧、部位分开判定、抓手积攒烦躁、三套语言齐全、AI 默认关闭
- 自检的连接目标恢复放进 \`finally\`：以前中途抛异常会把连接目标留在别的档上，下次打开一片"—"
- 拖滑杆改大小不会再让面板自己关掉

**未做**：走动只有朝右的侧身（朝左靠翻转）、被拎起来仍然没有独立悬空帧、情绪不落盘（重启回到刚认识）、macOS 版、代码签名。`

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
  body: JSON.stringify({ tag_name: TAG, name: 'v1.7.0 侧身走路 + 部位互动 + 情绪层', body: NOTES, draft: false, prerelease: false })
})

if (res.ok) {
  rel = await res.json()
  console.log('release 已创建', rel.html_url)
} else {
  const t = await res.text()
  if (res.status === 422) {
    console.log('release 已存在，取回来复用')
    const g = await api(`/repos/${REPO}/releases/tags/${TAG}`)
    if (!g.ok) { console.error('取 release 失败', await g.text()); process.exit(1) }
    rel = await g.json()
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
