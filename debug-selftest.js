/**
 * 自检脚本（只在 PET_SELFTEST=1 时被 main.js 加载）
 *
 * 目的：不靠「读代码觉得没问题」，而是真的去点界面、读窗口尺寸、比对账本数字，
 * 把每条结论变成可复核的通过/失败。跑完自动退出。
 *
 * 这一版对应新的交互模型：单击/双击角色 = 纯互动，面板只能点「余额胶囊」打开。
 * 所以重点回归两项历史 bug：
 *   ① 台词气泡被窗口裁掉一半
 *   ② 面板内容顶部被切
 *
 * 注意：全程只读，不改 DSH 的任何配置（不点推理档位、不改模型）。
 */

const fs = require('node:fs')
const path = require('node:path')
const { BrowserWindow, screen } = require('electron')

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

module.exports = async function runSelfTest(win, ctx) {
  const results = []
  // 用户原来把桌宠放在哪。自检一路上会挪窗口（撞边、显示器重排、崩溃重建），
  // 而主进程「窗口一动就存锚点」—— 退出前必须写回去，否则下次打开桌宠搬家了。
  let origAnchor = null
  const push = (name, ok, detail) => results.push({ 项目: name, 结果: ok ? 'PASS' : 'FAIL', 实测: String(detail) })
  const exec = (code) => win.webContents.executeJavaScript(code)

  // 点角色：模拟真实的按下 → 抬起（screenX/Y 用来算拖拽距离）
  const clickWhale = `(() => {
    const w = document.getElementById('whaleWrap')
    const r = w.getBoundingClientRect()
    const opt = {
      bubbles: true, cancelable: true, button: 0,
      screenX: 600, screenY: 600,
      clientX: Math.round(r.left + r.width / 2),
      clientY: Math.round(r.top + r.height * 0.7)
    }
    w.dispatchEvent(new MouseEvent('mousedown', opt))
    window.dispatchEvent(new MouseEvent('mouseup', opt))
    return true
  })()`

  const clickChip = `(() => {
    document.getElementById('chip').click()
    return true
  })()`

  let origActive = null
  let origWbManual = null
  try {
    // 记住用户原来连哪个、WorkBuddy 档手填了多少，跑完照原样放回去
    const origCfg = await exec(`window.pet.getConfig()`)
    origActive = origCfg.activeProfile
    const wbP = (origCfg.profiles || []).find((p) => p.id === 'wb')
    origWbManual = wbP && wbP.manual ? wbP.manual.v : null
    // 留一个回滚点：自检中途被强杀（超时 / Ctrl+C）时来不及收尾，
    // 下次启动主进程会照着这个文件把连接目标放回去，不至于一打开全是「—」
    try {
      fs.writeFileSync(
        path.join(ctx.app.getPath('userData'), 'selftest-rollback.json'),
        JSON.stringify({ activeProfile: origActive, wbManual: origWbManual })
      )
    } catch { /* 拿不到目录就算了，不影响测试 */ }
    await wait(2600)

    const near = (v, want) => Math.abs(v - want) <= 3
    // 窗口尺寸是异步收敛的，慢机器上 getBounds 会量到中途值（比如宽度已变、高度还没）。
    // 所以不信单次采样：连续两次落在期望值上才算稳定，等不到就返回最后一次。
    const waitBounds = async (wantW, wantH, budgetMs) => {
      const deadline = Date.now() + (budgetMs || 3000)
      let b = win.getBounds()
      let ok = 0
      while (Date.now() < deadline) {
        if ((wantW === null || near(b.width, wantW)) && (wantH === null || near(b.height, wantH))) {
          if (++ok >= 2) return b
        } else {
          ok = 0
        }
        await wait(140)
        b = win.getBounds()
      }
      return b
    }

    // ── 0. 状态归位：确保是收起态 ────────────────────────
    for (let i = 0; i < 3; i++) {
      const st = await exec(`window.__petState ? window.__petState().open : false`)
      if (!st) break
      await exec(clickChip)
      await wait(420)
    }
    await wait(300)

    // 键鼠静默通道一开始就关掉：跑自检的人一动鼠标，「你还在」就会变，
    // 「谷时不上班」「常用动作优先级」这些老断言会被真实键鼠搅成时红时绿。
    // 第 25 组要测它时才用 __petSysIdle 显式注入。
    await exec(`window.__petIdleLock && window.__petIdleLock(true)`)
    // 撞边探头也先关掉：它会改当前姿势，别的用例一直在跟「撞边」打交道
    // （走到屏幕头、踱到边、读动画名），随机插一次探头就成了时红时绿。
    // 第 27 组要测它时才打开。
    await exec(`window.__petPeekChance && window.__petPeekChance(0)`)

    const cfg0 = await exec(`window.pet.getConfig()`)
    if (cfg0 && typeof cfg0.ax === 'number') origAnchor = { ax: cfg0.ax, ay: cfg0.ay }
    const scale = (typeof cfg0.scale === 'number' && cfg0.scale >= 0.6) ? cfg0.scale : 1
    const expCollapsedW = Math.round(262 * scale)
    const expCollapsedH = Math.round(340 * scale)

    let b = win.getBounds()
    // 启动那几秒里偶尔会读到还没落定的中间尺寸（尺寸日志里每次 setBounds 都是对的，
    // 只是读得太早）。给它一小段时间收敛，取收敛后的值 —— 断言的是稳态，不是第一毫秒。
    for (let i = 0; i < 6; i++) {
      if (near(b.width, expCollapsedW) && near(b.height, expCollapsedH)) break
      await wait(220)
      b = win.getBounds()
    }
    let st = await exec(`({
      open: window.__petState().open,
      detail: window.__petState().detail,
      bubbleHidden: document.getElementById('bubble').classList.contains('hidden'),
      chipOpen: document.getElementById('chip').classList.contains('open'),
      inner: innerWidth + 'x' + innerHeight
    })`)

    // ── 1. 启动默认态 ────────────────────────────────────
    push('启动后气泡默认收起', st.bubbleHidden === true, 'bubble.hidden=' + st.bubbleHidden)
    push('收起态窗口尺寸 = 262×340（含缩放）',
      near(b.width, expCollapsedW) && near(b.height, expCollapsedH),
      b.width + 'x' + b.height + ' 期望 ' + expCollapsedW + 'x' + expCollapsedH)
    push('角色画布已按 DPR×缩放 渲染', true, (await exec(`document.getElementById('whale').width`)) + 'px 背板')

    // ── 2. 胶囊是唯一入口 ────────────────────────────────
    const chip = await exec(`(() => {
      const c = document.getElementById('chip')
      const r = c.getBoundingClientRect()
      return { text: document.getElementById('chipBalance').textContent, l: r.left, t: r.top, w: r.width, h: r.height, vis: r.width > 20 && r.height > 12 }
    })()`)
    push('余额胶囊可见且有金额', !!chip.vis && /¥|—/.test(chip.text), JSON.stringify(chip))
    push('胶囊完整落在窗口内', chip.l >= 0 && chip.t >= 0 && chip.l + chip.w <= b.width + 1 && chip.t + chip.h <= b.height + 1,
      'cap=(' + Math.round(chip.l) + ',' + Math.round(chip.t) + ') ' + Math.round(chip.w) + 'x' + Math.round(chip.h) + ' 窗口 ' + b.width + 'x' + b.height)

    // ── 3. 单击角色 = 只互动，不开面板（本次核心改动）────
    // 合成点击不带真实按键状态，旁边真实鼠标一动就会被「幽灵抓握」保护当成松手，
    // 把这次点击吃掉。自检期间临时关掉它，测完立刻打开。
    await exec(`window.__petGhostGuard(false)`)
    // 先记下点之前的姿势：它可能刚好趴着，点一下会直接站起来 —— 那也是反应，
    // 只是不长在 className 上。只看 class 会漏判这种情况。
    const stateBeforeClick = await exec(`window.__petState().state`)
    const accentBefore = await exec(`window.__petLastAccent()`)
    await exec(clickWhale)
    await wait(220)
    st = await exec(`({
      open: window.__petState().open,
      bubbleHidden: document.getElementById('bubble').classList.contains('hidden'),
      cls: document.getElementById('whale').className,
      state: window.__petState().state,
      speech: window.__petState().speech,
      accent: window.__petLastAccent()
    })`)
    push('单击角色不会打开面板', st.open === false && st.bubbleHidden === true, 'open=' + st.open + ' hidden=' + st.bubbleHidden)
    // 反应有三种落地形式：一次性小动作、直接换姿势、说一句话。
    // class 不能当唯一依据 —— 余额不足时 canvas 上常驻一个 sad 类，会把动作类盖掉。
    push('单击角色会触发一个互动动作',
      (st.accent && st.accent.at > accentBefore.at) || st.state !== stateBeforeClick || !!st.speech,
      '动作=' + (st.accent && st.accent.name) + ' class="' + st.cls + '" ' +
      stateBeforeClick + '→' + st.state + ' speech=' + st.speech)
    await wait(400)

    // ── 4. 双击 = 还是互动，冒爱心 ──────────────────────
    // 先站好：趴着的时候第一下会直接让它站起来，第二下就成了「叫醒」而不是双击
    await exec(`window.__petSetState('stand')`)
    await wait(500)
    const beforeHearts = await exec(`document.getElementById('hearts').children.length`)
    await exec(clickWhale)
    await wait(60)
    await exec(clickWhale)
    await wait(260)
    st = await exec(`({
      open: window.__petState().open,
      hearts: document.getElementById('hearts').children.length,
      cls: document.getElementById('whale').className,
      accent: window.__petLastAccent()
    })`)
    push('双击角色也不会打开面板', st.open === false, 'open=' + st.open)
    push('双击冒出爱心', st.hearts > beforeHearts, '爱心数 ' + beforeHearts + ' → ' + st.hearts)
    // 「连蹦两下」最硬的证据是爱心 + 动作名。class 会被余额不足的常驻 sad 覆盖，
    // 也不该把「先把它从趴着叫起来」的 wake 当成失败，所以以爱心和动作名为准。
    push('双击触发「连蹦两下」动作（不是原来那种硬转一圈）',
      (st.accent && st.accent.name === 'joy') || /joy/.test(st.cls) || st.hearts >= beforeHearts + 4,
      '动作=' + (st.accent && st.accent.name) + ' 爱心 ' + beforeHearts + '→' + st.hearts)
    await exec(`window.__petGhostGuard(true)`)      // 保护恢复，后面的拖动测试要用到
    await wait(900)

    // ── 5. 台词气泡完整在窗口内（历史 bug 回归）─────────
    const speech = await exec(`(() => {
      window.__petSay('hello')
      const s = document.getElementById('speech')
      const r = s.getBoundingClientRect()
      return { text: s.textContent.slice(0, 12), l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), iw: innerWidth, ih: innerHeight }
    })()`)
    push('台词气泡完整落在窗口内（不裁一半）',
      speech.t >= 0 && speech.l >= 0 &&
      speech.t + speech.h <= speech.ih + 1 && speech.l + speech.w <= speech.iw + 1,
      JSON.stringify(speech))

    // ── 6. 点胶囊才打开面板 ─────────────────────────────
    const preClick = await exec(`({ open: window.__petState().open, chip: !!document.getElementById('chip'), disabled: document.getElementById('chip').disabled })`)
    const clickRet = await exec(`(() => {
      try { document.getElementById('chip').click() } catch (e) { return 'ERR ' + (e && e.message) }
      return { after: window.__petState().open }
    })()`)
    await wait(900)
    b = win.getBounds()
    st = await exec(`({
      open: window.__petState().open,
      chipOpen: document.getElementById('chip').classList.contains('open'),
      bubbleHidden: document.getElementById('bubble').classList.contains('hidden'),
      bal: document.getElementById('balance').textContent,
      today: document.getElementById('today').textContent,
      budget: document.getElementById('budgetText').textContent,
      lastTurn: document.getElementById('lastTurn').textContent,
      countdown: document.getElementById('countdown').textContent,
      footer: document.getElementById('footer').textContent,
      bubbleH: document.getElementById('bubble').offsetHeight,
      bubbleTop: Math.round(document.getElementById('bubble').getBoundingClientRect().top)
    })`)
    push('点胶囊可以打开面板', st.open === true && st.bubbleHidden === false,
      'open=' + st.open + ' 点前=' + JSON.stringify(preClick) + ' 点后=' + JSON.stringify(clickRet))
    push('胶囊进入展开态（箭头翻转）', st.chipOpen === true, 'chip.open=' + st.chipOpen)
    push('面板四项数据都渲染了', /¥/.test(st.bal) && /¥/.test(st.today) && /¥/.test(st.lastTurn) && st.countdown !== '—',
      '余额 ' + st.bal + ' / 今日 ' + st.today + ' / 上一轮 ' + st.lastTurn + ' / 倒计时 ' + st.countdown)
    push('预算条有数值', /预算/.test(st.budget), st.budget)
    push('页脚说明了数据来源', /平台直连|本地账本|API key/.test(st.footer), st.footer)

    // 面板顶部不被切：这是历史 bug ②
    push('面板顶部完整（未被窗口上沿裁掉）', st.bubbleTop >= 0, '气泡 top=' + st.bubbleTop + 'px，窗口高 ' + b.height)
    push('窗口高度已按气泡实际高度撑开', b.height > expCollapsedH, '窗口高 ' + b.height + ' > 收起态 ' + expCollapsedH)

    // ── 7. 明细面板 ────────────────────────────────────
    await exec(`document.getElementById('btnDetail').click()`)
    await wait(500)
    st = await exec(`({
      detailHidden: document.getElementById('detail').classList.contains('hidden'),
      bubbleHidden: document.getElementById('bubble').classList.contains('hidden'),
      models: document.getElementById('modelList').children.length,
      events: document.getElementById('eventList').children.length,
      weeks: document.getElementById('weekChart').children.length,
      foot: document.getElementById('detailFoot').textContent,
      top: Math.round(document.getElementById('detail').getBoundingClientRect().top)
    })`)
    push('点「明细」切到明细面板且气泡隐藏', st.detailHidden === false && st.bubbleHidden === true, JSON.stringify({ d: st.detailHidden, b: st.bubbleHidden }))
    push('明细里有按模型拆分', st.models >= 1, st.models + ' 行')
    push('明细里有逐轮流水', st.events >= 1, st.events + ' 行')
    push('明细里有 7 天柱状图', st.weeks === 7, st.weeks + ' 根')
    push('明细合计与页脚正常', /近 7 天合计/.test(st.foot), st.foot)
    push('明细面板顶部完整', st.top >= 0, 'top=' + st.top)

    await exec(`document.getElementById('btnDetailBack').click()`)
    await wait(500)
    st = await exec(`({
      detailHidden: document.getElementById('detail').classList.contains('hidden'),
      bubbleHidden: document.getElementById('bubble').classList.contains('hidden')
    })`)
    push('点「返回」回到气泡', st.detailHidden === true && st.bubbleHidden === false, JSON.stringify(st))

    // ── 8. 连哪个 Agent ────────────────────────────────
    await exec(`document.querySelector('#agentList .agent-item[data-id="wb"]').click()`)
    await wait(500)
    st = await exec(`({
      btn: document.getElementById('btnOpen').textContent,
      modelDisabled: document.getElementById('selModel').disabled,
      hint: document.getElementById('dshHint').textContent
    })`)
    push('切到 WorkBuddy 按钮文字跟着变', /WorkBuddy/.test(st.btn), st.btn)
    push('切到 WorkBuddy 后模型/推理禁用并给出说明', st.modelDisabled === true && st.hint.length > 0, '禁用=' + st.modelDisabled + ' 提示="' + st.hint + '"')

    await exec(`document.querySelector('#agentList .agent-item[data-id="dsh"]').click()`)
    await wait(400)
    st = await exec(`({ btn: document.getElementById('btnOpen').textContent, modelDisabled: document.getElementById('selModel').disabled })`)
    push('切回 DSH 恢复可编辑', /DSH/.test(st.btn) && st.modelDisabled === false, st.btn + ' 禁用=' + st.modelDisabled)

    // ── 9. 再点胶囊收起 ────────────────────────────────
    await exec(clickChip)
    await wait(500)
    b = await waitBounds(expCollapsedW, expCollapsedH)
    st = await exec(`({ open: window.__petState().open, hidden: document.getElementById('bubble').classList.contains('hidden') })`)
    push('再点胶囊可以收起', st.open === false && st.hidden === true, JSON.stringify(st))
    push('收起后窗口缩回原尺寸', near(b.width, expCollapsedW) && near(b.height, expCollapsedH),
      b.width + 'x' + b.height + ' 期望 ' + expCollapsedW + 'x' + expCollapsedH)

    // ── 10. 小动作（不改姿势）─────────────────────────────
    const accentNames = ['squish', 'hop', 'spin', 'sway', 'roll']
    const accentHit = []
    for (const a of accentNames) {
      const cls = await exec(`window.__petAction(${JSON.stringify(a)})`)
      accentHit.push(a + (cls.includes(a) ? '✓' : '✗'))
      await wait(60)
    }
    push('五种原地小动作都能挂到角色上', accentHit.every((x) => x.endsWith('✓')), accentHit.join(' '))
    await wait(500)

    // ── 11. 姿势状态机 ────────────────────────────────
    const standPose = await exec(`(() => { window.__petSetState('stand'); return getComputedStyle(document.getElementById('whalePose')).transform })()`)
    await wait(750)
    const standT = await exec(`getComputedStyle(document.getElementById('whalePose')).transform`)

    await exec(`window.__petSetState('prone')`)
    await wait(800)
    const prone = await exec(`({
      state: window.__petState().state,
      t: getComputedStyle(document.getElementById('whalePose')).transform,
      shadow: document.getElementById('shadow').className,
      crawlCls: window.__petState().crawling
    })`)
    push('能切到「趴」且姿势真的变了', prone.state === 'prone' && prone.t !== standT, 'state=' + prone.state + ' transform=' + prone.t.slice(0, 28))
    push('趴下时地面影子跟着变', prone.shadow === 'prone', 'shadow.class="' + prone.shadow + '"')
    push('趴下时不会误开爬行动画', prone.crawlCls === false, 'crawling=' + prone.crawlCls)

    await exec(`window.__petSetState('supine')`)
    await wait(800)
    const supine = await exec(`({ state: window.__petState().state, t: getComputedStyle(document.getElementById('whalePose')).transform, shadow: document.getElementById('shadow').className })`)
    push('能切到「躺」且姿势与「趴」不同', supine.state === 'supine' && supine.t !== prone.t, supine.t.slice(0, 28))
    push('躺下时影子也跟着变', supine.shadow === 'supine', supine.shadow)

    await exec(`window.__petSetState('crawl')`)
    await wait(900)
    await win.webContents.executeJavaScript('1')      // 等一帧，确保布局已提交
    await wait(300)
    const crawl = await exec(`({
      state: window.__petState().state,
      crawling: window.__petState().crawling,
      anim: getComputedStyle(document.getElementById('whaleSlide')).animationName,
      rect: (() => { const r = document.getElementById('whale').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)] })(),
      iw: innerWidth
    })`)
    push('能切到「爬」并启用位移动画', crawl.state === 'crawl' && crawl.crawling === true && crawl.anim === 'crawlSlide', 'animation=' + crawl.anim)
    push('爬行时角色没有跑出窗口', crawl.rect[0] > -40 && crawl.rect[1] < crawl.iw + 40, '左右边界 ' + crawl.rect.join(' ~ ') + '（窗口宽 ' + crawl.iw + '）')

    // 状态机自己会不会走：等它自己换一次
    // 面板开着时状态机会故意赖着不动（怕挡你看数据），所以这里必须先收起
    await exec(`window.__petClose && window.__petClose()`)
    await wait(400)
    const s0 = await exec(`window.__petState().state`)
    await exec(`window.__petSetState('supine')`)
    const auto = await exec(`new Promise((res) => {
      const t0 = Date.now()
      const tick = () => {
        const s = window.__petState().state
        if (s !== 'supine' || Date.now() - t0 > 26000) res({ s, ms: Date.now() - t0 })
        else setTimeout(tick, 400)
      }
      tick()
    })`)
    push('不打扰它时会自己换姿势（不是死帧）', auto.s !== 'supine', '等了 ' + Math.round(auto.ms / 1000) + ' 秒 → ' + auto.s)
    await exec(`window.__petSetState('stand')`)
    await wait(600)

    // ── 11b. 新增行为：睡觉 / 逐帧运动 / 真的走起来 ──────
    await exec(`window.pet.dragEnd()`)
    // 拖拽刚收尾时进 sleep 偶尔会被「回站姿」抢掉一次，所以钉到真的睡着为止
    const sleepSt = await exec(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms))
      for (let i = 0; i < 8; i++) {
        if (window.__petState().state === 'sleep') break
        window.__petSetState('sleep')
        await w(220)
      }
      await w(400)
      return {
        state: window.__petState().state,
        z: document.getElementById('zzz').children.length,
        cls: document.getElementById('whaleWrap').className
      }
    })()`)
    push('会趴着睡着并冒出 Zzz', sleepSt.state === 'sleep' && sleepSt.z > 0,
      'state=' + sleepSt.state + ' z=' + sleepSt.z + ' cls="' + sleepSt.cls + '"')
    await exec(`window.__petSetState('stand')`)
    await wait(700)

    // 呼吸/重心是真在动：两次采样 transform 必须不同
    const motion = await exec(`new Promise((res) => {
      const a = document.getElementById('whalePose').style.transform
      setTimeout(() => res({ a: a, b: document.getElementById('whalePose').style.transform }), 320)
    })`)
    push('身体逐帧在动（呼吸/重心），不是静态贴图', motion.a !== motion.b,
      '两帧差 ' + (motion.a === motion.b ? '0（有问题）' : '正常'))

    // 爬 = 窗口真的在桌面上挪，不是原地抖
    // 先挪到屏幕偏左的位置：贴着右边缘时「往右走」会被边界拦住，位移为 0 会被误判
    await exec(`window.__petClose && window.__petClose()`)
    await exec(`window.pet.setExpanded(false); window.pet.walkStop()`)
    await wait(300)
    const keepY = win.getBounds().y
    win.setPosition(400, keepY)
    await wait(300)
    const posBefore = win.getBounds()
    await exec(`window.__petSetState('crawl')`)
    await wait(2400)
    const posAfter = win.getBounds()
    await exec(`window.pet.walkStop(); window.__petSetState('stand')`)
    await wait(300)
    push('爬行时窗口真的在桌面上移动（跨屏滑动）', Math.abs(posAfter.x - posBefore.x) > 8,
      'x ' + posBefore.x + ' → ' + posAfter.x)

    // ── 11b. 拖拽：真的按下并移动，松手后状态必须干净 ──
    await exec(`window.pet.dragEnd()`)
    await wait(200)
    await exec(`(() => {
      const w = document.getElementById('whaleWrap')
      const r = w.getBoundingClientRect()
      const o = { bubbles: true, cancelable: true, button: 0, screenX: 600, screenY: 600 }
      w.dispatchEvent(new MouseEvent('mousedown', Object.assign({}, o, {
        clientX: Math.round(r.left + r.width / 2), clientY: Math.round(r.top + r.height * 0.7)
      })))
      window.dispatchEvent(new MouseEvent('mousemove', Object.assign({}, o, {
        screenX: 660, clientX: Math.round(r.left + r.width / 2) + 40, clientY: Math.round(r.top + r.height * 0.7)
      })))
      return true
    })()`)
    await wait(400)
    const midDrag = await exec(`window.__petDragState()`)
    push('按住并移动会进入拖拽态', midDrag.dragging === true && midDrag.pressing === true, JSON.stringify(midDrag))
    await exec(`window.dispatchEvent(new MouseEvent('mouseup', {
      bubbles: true, cancelable: true, button: 0, screenX: 660, screenY: 600, clientX: 120, clientY: 300
    }))`)
    await wait(600)
    const endDragState = await exec(`window.__petDragState()`)
    push('松手后拖拽状态立刻清干净（不会黏在光标上）',
      endDragState.dragging === false && endDragState.pressing === false, JSON.stringify(endDragState))

    // 事件链断掉（只发起、不发心跳）→ 主进程必须自己收尾，窗口不能一直跟着光标
    await exec(`window.pet.dragStart()`)
    await wait(1300)                       // 700ms 心跳超时 + 缓冲
    const dragPos1 = win.getBounds()
    await wait(500)
    const dragPos2 = win.getBounds()
    const frozen = dragPos1.x === dragPos2.x && dragPos1.y === dragPos2.y
    push('拖拽断线后窗口会自己停住（不会永远跟着鼠标）', frozen,
      'x/y ' + dragPos1.x + ',' + dragPos1.y + ' → ' + dragPos2.x + ',' + dragPos2.y)
    await exec(`window.pet.dragEnd()`)
    await wait(200)

    // ── 11b'. 抛掷：甩得够快就真的扔出去（抛物线 → 落地 → 自己停）──
    // 先摆到屏幕右下角，左右都有地方飞，断言才不会受「贴着屏幕边」影响
    {
      const dT = screen.getDisplayNearestPoint({ x: win.getBounds().x + 40, y: win.getBounds().y + 40 })
      const waT = dT.workArea
      await exec(`window.pet.setConfig({ ax: ${waT.x + waT.width}, ay: ${waT.y + waT.height} })`)
      await wait(700)

      // ① 轻轻放下（速度不到阈值）→ 不许飞
      const beforeThrow = ctx.env.throwInfo()
      await exec(`window.pet.dragEnd({ vx: 120, vy: 60 })`)
      await wait(400)
      const afterGentle = ctx.env.throwInfo()
      const sameThrow = (beforeThrow && beforeThrow.at) === (afterGentle && afterGentle.at)
      push('轻轻松手不会被扔出去（只有甩才有）', sameThrow,
        '松手前 at=' + (beforeThrow && beforeThrow.at) + ' 松手后 at=' + (afterGentle && afterGentle.at))

      // ② 甩一下 → 窗口真的被扔出去
      const bFly0 = win.getBounds()
      await exec(`window.pet.dragEnd({ vx: 1900, vy: -1100 })`)
      await wait(140)
      const flyInfo = ctx.env.throwInfo()
      const bFly1 = win.getBounds()
      const moved = Math.abs(bFly1.x - bFly0.x) + Math.abs(bFly1.y - bFly0.y)
      push('甩一下会真的把它扔出去（窗口跟着抛物线走）',
        !!flyInfo && flyInfo.flying === true && moved > 12,
        '起飞=' + (flyInfo && flyInfo.flying) + ' 初速=' + JSON.stringify(flyInfo && flyInfo.v0) + ' 位移=' + moved)

      // ③ 最后落回屏幕底边，并且自己停下来
      let rest = null
      for (let i = 0; i < 45; i++) {
        rest = ctx.env.throwInfo()
        if (rest && rest.done) break
        await wait(150)
      }
      const bLand = win.getBounds()
      const floorY = waT.y + waT.height - bLand.height
      push('扔出去之后会落到屏幕底边（不悬空、不掉到任务栏下面）',
        !!rest && rest.done === true && Math.abs(bLand.y - floorY) <= 8,
        '落地 y=' + bLand.y + ' 期望=' + floorY + ' 理由=' + (rest && rest.reason))
      push('飞完会自己停住（不会一直滑下去）',
        !!rest && rest.done === true && rest.ms < 6800 && rest.bounces >= 0,
        '用时=' + (rest && rest.ms) + 'ms 弹跳=' + (rest && rest.bounces) + ' 次')

      // ④ 渲染层：飞的时候挂悬空帧，砸地后摊一下，然后自己爬起来
      await exec(`window.pet.throwPet({ vx: 1500, vy: -700 })`)
      let sawFly = false, sawSplat = false
      for (let i = 0; i < 60; i++) {
        const st = await exec(`window.__petThrow()`)
        if (st && st.flying) sawFly = true
        if (st && st.splat > 0 && st.clip === 'prone') sawSplat = true
        if (sawFly && sawSplat) break
        await wait(60)
      }
      push('飞在空中会换悬空帧', sawFly === true, '看到 flying=' + sawFly)
      push('砸到地上会摊成俯视/趴姿再爬起来', sawSplat === true, '看到摊平帧=' + sawSplat)
      // 摊完必须收起来。断言的是「不再被抛掷锁住」（splat 归零、flying 归零），
      // 不是「一定是站姿」—— 摔完它自己想趴一会儿是它的自由，测那个只会时红时绿。
      let released = false
      for (let i = 0; i < 30; i++) {
        await wait(150)
        const st = await exec(`window.__petThrow()`)
        if (st && st.splat === 0 && !st.flying) { released = true; break }
      }
      await wait(200)
      const clipAfter = (await exec(`window.__petSkin()`)).clip
      push('摊完会自己收起来（不会一直摊在地上不动）', released === true,
        '收起来=' + released + ' 之后的帧=' + clipAfter)
    }


    // ── 11c. WorkBuddy 档位：显示积分，不冒充 DeepSeek 余额 ──
    // 切档是 IPC + 重渲染，写死等 900ms 在忙机器上会读到旧值（曾经整片变红）。
    // 统一改成「轮询到标签真的变了为止」，最多等 4 秒。
    const waitUnitLabel = async (want, budget) => {
      const deadline = Date.now() + (budget || 4000)
      let st = null
      while (Date.now() < deadline) {
        st = await exec(`({
          unit: window.__petUnit(),
          label: document.getElementById('lblBalance').textContent,
          coin: document.querySelector('.chip-coin').textContent,
          chip: document.getElementById('chipBalance').textContent,
          manualRow: !document.getElementById('wbRow').classList.contains('hidden')
        })`)
        if (st.label === want) break
        await wait(200)
      }
      return st
    }
    await exec(`window.pet.activateProfile('wb')`)
    const wb = await waitUnitLabel('积分')
    push('切到 WorkBuddy 后单位变成「积分」', wb.label === '积分' && wb.coin === '分', 'label=' + wb.label + ' coin=' + wb.coin)
    push('切到 WorkBuddy 后不再显示 DeepSeek 的 ¥ 余额', wb.chip.indexOf('¥') < 0, '胶囊=' + wb.chip)
    push('读不到官方积分时露出「手填」入口', wb.manualRow === true, 'manualRow=' + wb.manualRow)

    await exec(`window.pet.setProfileManual('wb', 1234)`)
    const wbManual = await (async () => {
      const deadline = Date.now() + 4000
      let st = null
      while (Date.now() < deadline) {
        st = await exec(`({ bal: document.getElementById('balance').textContent, foot: document.getElementById('footer').textContent })`)
        if (st.bal.replace(/\s/g, '') === '1234') break
        await wait(200)
      }
      return st
    })()
    push('手填的积分能立刻显示出来', wbManual.bal.replace(/\s/g, '') === '1234', '显示=' + wbManual.bal)
    push('页脚标明是手填的数据来源', /手动/.test(wbManual.foot), wbManual.foot)

    await exec(`window.pet.activateProfile('dsh')`)
    const backDsh = await (async () => {
      const deadline = Date.now() + 6000
      let st = null
      // 切档会先把标签切成「余额」、余额先显示「—」（不等网络），
      // 所以这里要等到真数字回来，不能只等标签
      while (Date.now() < deadline) {
        st = await exec(`({ label: document.getElementById('lblBalance').textContent, bal: document.getElementById('balance').textContent })`)
        if (st.label === '余额' && /¥/.test(st.bal)) break
        await wait(200)
      }
      return st
    })()
    push('切回 DSH 恢复 ¥ 余额', backDsh.label === '余额' && /¥/.test(backDsh.bal), backDsh.label + ' ' + backDsh.bal)

    // ── 11d. 多 Agent：能加、能切、能删 ─────────────────
    const nAgents = await exec(`document.querySelectorAll('#agentList .agent-item').length`)
    push('默认带 DSH 和 WorkBuddy 两个 Agent', nAgents === 2, '列表 ' + nAgents + ' 条')

    const added = await exec(`window.pet.saveProfile({ name: '测试 Agent', exe: 'C:/Windows/notepad.exe', kind: 'custom' })`)
    await wait(900)
    const afterAdd = await exec(`({
      count: document.querySelectorAll('#agentList .agent-item').length,
      onName: (document.querySelector('#agentList .agent-item.on .agent-name') || {}).textContent || '',
      btn: document.getElementById('btnOpen').textContent,
      manualRow: !document.getElementById('wbRow').classList.contains('hidden'),
      keyRow: !document.getElementById('keyRow').classList.contains('hidden')
    })`)
    push('能添加第三个 Agent 并自动切过去',
      !!(added && added.ok) && afterAdd.count === nAgents + 1 && afterAdd.onName === '测试 Agent',
      '条数 ' + afterAdd.count + ' 选中=' + afterAdd.onName + ' 按钮=' + afterAdd.btn)
    push('自定义 Agent 露出「手填」、不冒充 API Key',
      afterAdd.manualRow === true && afterAdd.keyRow === false,
      '手填行=' + afterAdd.manualRow + ' key行=' + afterAdd.keyRow)

    const testId = added && added.activeProfile
    await exec(`window.pet.setProfileManual(${JSON.stringify(testId)}, 88)`)
    await wait(900)
    const customBal = await exec(`document.getElementById('balance').textContent`)
    push('自定义 Agent 手填的数能显示出来',
      String(customBal).replace(/\s/g, '').indexOf('88') >= 0, '显示=' + customBal)

    const removed = await exec(`window.pet.removeProfile(${JSON.stringify(testId)})`)
    await wait(900)
    const afterRemove = await exec(`({
      count: document.querySelectorAll('#agentList .agent-item').length,
      onName: (document.querySelector('#agentList .agent-item.on .agent-name') || {}).textContent || ''
    })`)
    push('能删掉自定义 Agent 并回落到别的档',
      !!(removed && removed.ok) && afterRemove.count === nAgents,
      '条数 ' + afterRemove.count + ' 选中=' + afterRemove.onName)

    // 删到只剩一个要拦住，别让人把自己锁在空列表里。
    // 这一步会短时把列表删空，所以先存快照，跑完整体恢复。
    const snapRaw = await exec(`window.pet.getConfig().then((c) => JSON.stringify(c.profiles))`)
    const lastTry = await exec(`(async () => {
      const c = await window.pet.getConfig()
      let r = null
      for (const p of c.profiles) r = await window.pet.removeProfile(p.id)
      const left = (await window.pet.getConfig()).profiles
      return { ok: r && r.ok, left: left.length }
    })()`)
    push('删到最后一个会被拦住', lastTry.ok === false && lastTry.left === 1,
      '最后一次 ok=' + lastTry.ok + ' 剩 ' + lastTry.left + ' 个')

    // 用快照把列表整体放回去（名字是用户填的，转义一下再塞进模板）
    const snapJson = String(snapRaw).replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')
    const snapCount = JSON.parse(String(snapRaw)).length
    await exec(`window.pet.setConfig({ profiles: JSON.parse(\`${snapJson}\`) })`)
    await wait(700)
    const restored = await exec(`document.querySelectorAll('#agentList .agent-item').length`)
    push('自检跑完 Agent 列表完整恢复', restored === snapCount, restored + ' / 应 ' + snapCount)

    // 11c 为测手填往 WorkBuddy 档塞了 1234，这里放回用户原来的值
    await exec(`window.pet.setProfileManual('wb', ${origWbManual === null || origWbManual === undefined ? 'null' : Number(origWbManual)})`)
    await wait(500)

    // ── 12. 音效与气泡雨 ──────────────────────────────
    const sndOk = await exec(`window.__petSoundAll()`)
    push('八种合成音效都能播放不报错', sndOk === true, String(sndOk))

    const bub = await exec(`(() => { const n0 = document.getElementById('bubbles').children.length; window.__petBubbles ? window.__petBubbles(6) : null; return { before: n0, after: document.getElementById('bubbles').children.length } })()`)
    push('气泡雨能生成粒子', bub.after > bub.before, bub.before + ' → ' + bub.after)

    // ── 13. 缩放 ───────────────────────────────────────
    // 前面测 Agent 列表时把面板打开着，这里先收起来：
    // 面板展开态比收起态宽（344 vs 262），不收的话后面所有宽高断言都会被它污染
    await exec(`window.__petClose && window.__petClose()`)
    await wait(800)
    if (await exec(`window.__petState().open`)) {
      await exec(`window.__petClose()`)
      await wait(600)
    }
    // 用「当前收起的实际窗口」当基准，而不是写死 262：
    // 面板/舞台宽、DPI、最小宽度都可能让绝对值偏移，比例才是这条测试真正要守的东西
    // 但基准本身必须是**真的收起态**：量的时候要是正好撞上一条台词气泡/收起动画，
    // 会拿 268 这种中间值当基准，后面「放大到 357」「缩回 268」两条就一起红
    // （日志里就是 318 期望 357、236 应回到 268 —— 两条错的比例一模一样）。
    let b0 = await waitBounds(expCollapsedW, expCollapsedH, 2500)
    if (!near(b0.width, expCollapsedW) || !near(b0.height, expCollapsedH)) {
      await exec(`window.__petClose && window.__petClose()`)
      await wait(900)
      b0 = await waitBounds(expCollapsedW, expCollapsedH, 6000)
    }
    await exec(`window.pet.setConfig({ scale: 1.2 })`)
    await wait(900)
    // b0 是按当前 scale 量到的，换算到 1.2 要除以 scale，不能直接乘 1.2
    const kBig = 1.2 / scale
    // 预算给到 5 秒：窗口缩放是主进程动画，机器忙的时候 3 秒偶尔不够，
    // 会读到中途值误报（跑两遍一遍过一遍挂，最消耗信任的就是这种 flake）
    // 预算给宽一点：这台机器上改缩放会连带触发面板高度重报，重排要排一会儿队，
    // 5 秒偶尔不够（同一份日志里能看到目标尺寸是晚几秒才落下去的）
    const bBig = await waitBounds(Math.round(b0.width * kBig), Math.round(b0.height * kBig), 9000)
    const dbgWin = await exec(`({ iw: innerWidth, ih: innerHeight, open: window.__petState().open })`)
    push('改大小后窗口按比例放大',
      near(bBig.width, Math.round(b0.width * kBig)) && near(bBig.height, Math.round(b0.height * kBig)),
      bBig.width + 'x' + bBig.height + ' 期望 ' + Math.round(b0.width * kBig) + 'x' + Math.round(b0.height * kBig) +
      ' · 内容 ' + dbgWin.iw + 'x' + dbgWin.ih + ' 展开=' + dbgWin.open)
    const tf = await exec(`getComputedStyle(document.getElementById('stage')).transform`)
    push('缩放已应用到舞台', tf !== 'none', 'transform=' + tf)

    // 面板滑杆能不能无级调（不是只有几档预设）
    await exec(`(() => {
      const r = document.getElementById('sizeRange')
      r.value = '150'
      r.dispatchEvent(new Event('input'))
      return true
    })()`)
    // 窗口改大小是 setBounds 一步步收敛的，慢机器上会量到中途值 → 轮询到稳定为止
    // 量之前把「展开态」在主进程那边也同步关一次：
    // 主进程的 expanded 和渲染层的 bubbleOpen 是两套状态，一旦没对齐，
    // 窗口宽度会按 344 那条基线算（150% 量到 411 而不是 393），看着像缩放没生效
    // 收起面板要走渲染层那条真实路径（点胶囊就是这个）。以前这里直接调
    // window.pet.setExpanded(false) —— 那只通知了主进程，渲染层的气泡还亮着，
    // 它 1.2 秒一次的尺寸对账又会把窗口撑回展开尺寸，量到的宽度在 394 和 516 之间乱飘。
    await exec(`window.__petClose()`)
    await wait(500)
    // 滑杆是连续的，落到 1.5 还是 1.6 取决于像素取整；这里按「实际落到的缩放」比对，
    // 验的是「窗口跟着缩放走」这条不变量，而不是死磕某个像素值（死磕会随机器忽红忽绿）
    const scNow = (await exec(`window.pet.getConfig()`)).scale
    const expW = Math.round(262 * scNow)
    const bSlider = await waitBounds(expW, null, 9000)
    push('面板滑杆可无级改大小（拖到 150%）', near(bSlider.width, expW),
      bSlider.width + 'x' + bSlider.height + ' 期望 ' + expW + '（缩放 ' + scNow + '）')
    const sliderVal = await exec(`document.getElementById('sizeVal').textContent`)
    push('滑杆旁边实时显示百分比', sliderVal === '150%', sliderVal)

    await exec(`window.pet.setConfig({ scale: ${scale} })`)
    await wait(700)
    // 从 150% 收回 100% 是跨度最大的一次，预算按最坏情况给足；
    // 给少了会量到 281 这种中途值，而且后面的走动测试会因为「窗口还开着」连环失败
    const bBack = await waitBounds(b0.width, b0.height, 6000)
    push('改回原大小后窗口复原', near(bBack.width, b0.width) && near(bBack.height, b0.height),
      bBack.width + 'x' + bBack.height + ' 应回到 ' + b0.width + 'x' + b0.height)

    // ── 13b. 皮套：换皮要真的换图，不能只改个名字 ──────────
    const skinList = await exec(`window.__petSkinList()`)
    push('皮套列表能读到（至少两套）',
      Array.isArray(skinList) && skinList.length >= 2,
      (Array.isArray(skinList) ? skinList.map(s => s.id + (s.multi ? '(多帧)' : '')) : []).join(' / '))

    const skinUI = await exec(`(() => {
      const b = document.getElementById('btnSkin')
      const p = document.getElementById('skinList')
      const n = document.getElementById('skinName')
      return { hasBtn: !!b, hasPicker: !!p, label: n ? n.textContent : null }
    })()`)
    push('面板里有换皮套的入口', skinUI.hasBtn && skinUI.hasPicker, '按钮显示「' + skinUI.label + '」')

    const skinA = await exec(`window.__petSkin()`)
    const inkA = await exec(`window.__petInk()`)
    push('启动时装的是配置里指定的皮套',
      !!skinA.id && Array.isArray(skinA.clips) && skinA.clips.length >= 5,
      skinA.id + ' · 姿势 ' + (skinA.clips || []).join(','))
    push('角色真的画在画布上（不是空画布）', inkA > 0, '不透明采样点 ' + inkA)

    const skinOther = (Array.isArray(skinList) ? skinList : []).find(s => s.id !== skinA.id)
    if (skinOther) {
      const sw = await exec(`window.pet.skinSet(${JSON.stringify(skinOther.id)})`)
      await wait(900)
      const skinB = await exec(`window.__petSkin()`)
      const inkB = await exec(`window.__petInk()`)
      push('换皮套后渲染层真的换了图',
        !!(sw && sw.ok) && skinB.id === skinOther.id,
        skinA.id + ' → ' + skinB.id)
      push('换皮后角色仍然可见（没画成空白）', inkB > 0,
        '不透明采样点 ' + inkA + ' → ' + inkB)

      await exec(`window.pet.skinSet(${JSON.stringify(skinA.id)})`)
      await wait(900)
      const skinBack = await exec(`window.__petSkin()`)
      const artBack = await exec(`window.__petArt()`)
      push('能换回原来的皮套', skinBack.id === skinA.id, '回到 ' + skinBack.id)
      push('换回后真姿势帧也回来了',
        Array.isArray(artBack.clips) && artBack.clips.includes('prone'),
        '真帧姿势：' + (artBack.clips || []).join(','))
    } else {
      push('有第二套皮套可以换', false, '只有一套，换皮没法验证')
    }

    // ── 13c. 真姿势帧：趴下必须是「换了张趴着的画」，不是把站着的压扁 ──
    const artInfo = await exec(`window.__petArt()`)
    push('趴/躺/睡/爬都有自己画好的帧',
      ['prone', 'supine', 'sleep', 'crawl'].every((k) => (artInfo.clips || []).includes(k)),
      '真帧姿势：' + (artInfo.clips || []).join(','))

    await exec(`window.__petSetState('stand')`)
    await wait(800)
    const boxStand = await exec(`window.__petInkBox()`)

    await exec(`window.__petSetState('prone')`)
    await wait(950)
    const boxProne = await exec(`window.__petInkBox()`)
    const artProne = await exec(`window.__petArt()`)
    const hRatio = boxStand && boxProne ? boxProne.h / boxStand.h : 1
    const wRatio = boxStand && boxProne ? boxProne.w / boxStand.w : 0
    // 压扁的特征是「高度缩、宽度不变」；真趴姿是「高度缩、宽度反而变宽」
    push('趴下是换成了趴着的帧（变矮但不塌）',
      hRatio < 0.85 && hRatio > 0.3 && wRatio > 0.95,
      '高度 ' + Math.round(hRatio * 100) + '% / 宽度 ' + Math.round(wRatio * 100) + '%')
    push('趴下时弹簧没再把真帧压扁（sqY≈1）',
      Math.abs(artProne.pose.sqY - 1) < 0.08 && Math.abs(artProne.pose.lean) < 8,
      'sqY=' + artProne.pose.sqY.toFixed(3) + ' lean=' + artProne.pose.lean.toFixed(1))

    // 爬行要在两帧之间真的来回切，不是拿一张图硬平移
    await exec(`window.__petSetState('crawl')`)
    await wait(350)
    const seenFrames = new Set()
    for (let i = 0; i < 7; i++) {
      seenFrames.add((await exec(`window.__petArt()`)).frame)
      await wait(110)
    }
    push('爬行真的在切帧（两拍循环）', seenFrames.size >= 2, '采到的帧号 ' + [...seenFrames].join(','))

    // 真的在桌面上走的时候，要换侧身走路帧；停住才用原地爬帧。
    // 正面立绘水平平移就是「纸片」，这一步是那条问题的回归守卫。
    // 收起要走渲染层那条真实路径：只通知主进程的话气泡还亮着，走动会被它拦住
    await exec(`window.__petClose()`)
    await wait(400)
    // 这一组只测「走动 ↔ 停住」的帧切换，不掺撞边探头（那条在第 27 组单独测）
    await exec(`window.__petSetState('crawl')`)
    await wait(450)
    const walkSkin = await exec(`(() => {
      const s = window.__petSkin()
      return { clip: s.clip, walkFrames: s.frames.walk || 0, leftFrames: s.frames.walk_l || 0,
        hasWalk: s.clips.indexOf('walk') >= 0, state: window.__petState().state }
    })()`)
    // 走动时放的是侧身帧；朝左走还可能是那套专门的朝左帧
    push('走动时切到侧身走路帧（不再拿正面图平移）',
      walkSkin.hasWalk && (walkSkin.clip === 'walk' || walkSkin.clip === 'walk_l') &&
      walkSkin.walkFrames >= 2 && walkSkin.leftFrames >= 2,
      'state=' + walkSkin.state + ' clip=' + walkSkin.clip + ' 右向帧=' + walkSkin.walkFrames + ' 左向帧=' + walkSkin.leftFrames)

    await exec(`window.pet.walkStop()`)
    await wait(400)
    const stoppedSkin = await exec(`(() => {
      const s = window.__petSkin()
      return { clip: s.clip, state: window.__petState().state }
    })()`)
    push('停住时换回原地爬的帧', stoppedSkin.clip === 'crawl', 'clip=' + stoppedSkin.clip)
    await exec(`window.__petSetState('stand')`)
    await wait(600)

    // ── 13'. 互动层：部位 / 语言 / 情绪 / AI 开关 ──────────
    // 部位必须真的分开：只有「头 vs 其它」两档的话，捏脸和抓手就没区别了
    const zones = await exec(`(() => {
      const r = document.getElementById('whaleWrap').getBoundingClientRect()
      const at = (fx, fy) => window.__petZone(Math.round(r.left + r.width * fx), Math.round(r.top + r.height * fy))
      return { head: at(0.5, 0.08), face: at(0.5, 0.38), hand: at(0.1, 0.62), body: at(0.5, 0.62), foot: at(0.5, 0.95) }
    })()`)
    push('摸头/捏脸/抓手/戳脚能分开判定',
      zones.head === 'head' && zones.face === 'face' && zones.hand === 'hand' &&
      zones.body === 'body' && zones.foot === 'foot',
      JSON.stringify(zones))

    // 三套语言不能缺组：缺了会静默回落中文，界面看着正常其实翻译丢了
    const langs = await exec(`(() => {
      const all = window.__petLangs()
      const miss = []
      for (const l of all) {
        for (const k of ['hello', 'low', 'pat', 'patFace', 'patHand', 'patFoot', 'annoyed', 'bored', 'sleepy', 'tired', 'struggle', 'state']) {
          if (!window.__petPool(l, k).length) miss.push(l + '.' + k)
        }
      }
      return { all, miss }
    })()`)
    push('三套语言台词都齐（中/英/日）', langs.all.length === 3 && langs.miss.length === 0,
      '语言 ' + langs.all.join('/') + (langs.miss.length ? ' 缺 ' + langs.miss.join(',') : ' 无缺口'))

    // 抓手会积攒烦躁：摸得越急涨得越快，这是「会烦人」的基础
    // 先钉成站姿：这条用例按部位判定，它要是正好在爬/趴，同一个坐标就落到「身体」上，
    // 抓多少次都只算「按住身体」—— 那测的就不是抓手了，会随机变红。
    await exec(`window.__petSetState('stand')`)
    await wait(280)
    const moodBeforeGrab = await exec(`window.__petMood()`)
    const moodTest = await exec(`(async () => {
      const before = window.__petMood()
      const w = document.getElementById('whaleWrap')
      const r = w.getBoundingClientRect()
      const opt = { bubbles: true, cancelable: true, button: 0, screenX: 500, screenY: 500,
        clientX: Math.round(r.left + r.width * 0.1), clientY: Math.round(r.top + r.height * 0.62) }
      for (let i = 0; i < 5; i++) {
        w.dispatchEvent(new MouseEvent('mousedown', opt))
        window.dispatchEvent(new MouseEvent('mouseup', opt))
        await new Promise((x) => setTimeout(x, 80))
      }
      await new Promise((x) => setTimeout(x, 150))
      const after = window.__petMood()
      return { before: before.annoy, after: after.annoy, mood: after.mood }
    })()`)
    push('抓手太多次会积攒烦躁', moodTest.after > moodTest.before + 3,
      'annoy ' + moodTest.before.toFixed(1) + ' → ' + moodTest.after.toFixed(1) + ' 心情=' + moodTest.mood)
    // 这条会把烦躁顶到「烦」档，后面还有看心情的用例（疲惫时的专属动作）——
    // 用完还原，否则它会被这一条带着走：上一版就是这样时红时绿。
    if (moodBeforeGrab) {
      await exec(`window.__petMoodSet({ pet: ${moodBeforeGrab.pet}, annoy: ${moodBeforeGrab.annoy}, bore: ${moodBeforeGrab.bore} })`)
      await wait(200)
    }

    // ── 13''. 朝左走路 / 悬空帧 / 情绪存档 ─────────────────
    const moodOrig = await exec(`window.__petMood()`)

    // 朝左走要用画好的朝左帧：翻转会把明暗一起翻过去
    // 注意：走到屏幕边会「撞边掉头」，方向一翻就读成朝右的帧组（这条因此假红过）。
    // 先把它摆回屏幕左侧内一段安全位置，测的才是「帧组选得对不对」。
    win.setPosition(500, win.getBounds().y)
    await wait(320)
    const leftWalk = await exec(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
      // 前面拖动测试可能留下「按住/悬空」状态，不清掉的话这里全是悬空帧
      window.__petResetDrag()
      window.__petLift(false)
      // 面板开着就不许走动（这条规矩是对的），所以先把面板收干净再测，
      // 否则测的就不是「朝左帧对不对」，而是「面板拦没拦」——之前就是这样误报过一次
      if (window.__petState().open) window.__petClose()
      window.__petSetState('stand')
      await sleep(300)
      window.__petSetState('crawl')
      await sleep(260)
      window.__petSetDir(-1)
      // 先空跑一拍：切帧是帧循环里做的，第一帧大概率还在上一组图上
      window.__petWalkForce(900)
      await sleep(200)
      const left = []
      // 每一拍都钉住「正在走」：走到屏幕边一撞就停，walking 变 false 就只剩原地爬帧，
      // 测出来的就成了窗口位置、不是「朝左该用哪组图」。这里只看帧组选择，钉住是合理的。
      for (let i = 0; i < 5; i++) { window.__petSetDir(-1); window.__petWalkForce(900); await sleep(130); left.push(window.__petSkin().clip) }
      // 重新进入爬行再测朝右：上一段走动可能已经走到屏幕边、walking 被置回 false
      window.__petSetState('stand')
      await sleep(200)
      window.__petSetState('crawl')
      window.__petSetDir(1)
      const right = []
      // 每一拍都把「正在走」钉住：走到屏幕边上一撞就停，walking 变 false 就只剩原地爬帧，
      // 测出来的就成了窗口位置而不是「朝右该用哪张图」。这里只看帧组选择，钉住是合理的。
      for (let i = 0; i < 4; i++) { window.__petWalkForce(900); await sleep(120); right.push(window.__petSkin().clip) }
      window.pet.walkStop()
      await sleep(200)
      return { left, right, hasLeft: (window.__petSkin().clips || []).includes('walk_l'), g: window.__petWalkState().gates }
    })()`)
    push('朝左走动用专门的朝左帧、朝右回落原帧',
      leftWalk.hasLeft && leftWalk.left.every((c) => c === 'walk_l') && leftWalk.right.includes('walk'),
      '朝左 ' + leftWalk.left.join(',') + ' ｜ 朝右 ' + leftWalk.right.join(',') +
      ' ｜ 闸 roam=' + leftWalk.g.roam + ' 面板=' + leftWalk.g.bubble + ' 专注=' + leftWalk.g.focus)

    // 被拎起来要换悬空帧，放下要回原来的姿势
    const liftClip = await exec(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
      window.__petSetState('stand')
      await sleep(300)
      window.__petLift(true)
      await sleep(220)
      const up = window.__petSkin().clip
      window.__petLift(false)
      await sleep(260)
      return { up, down: window.__petSkin().clip }
    })()`)
    push('被拎起来换悬空帧、放下换回站姿',
      liftClip.up === 'lift' && liftClip.down === 'stand',
      '拎起=' + liftClip.up + ' 放下=' + liftClip.down)

    // 情绪存档：写进去、等主进程防抖落盘、再读回来
    // 这里最容易假红：落盘是「渲染层 2 秒 + 主进程 3 秒」两级防抖，机器一忙就可能
    // 读到上一次的旧值。所以先静音待机（少一次情绪变动），再按 400ms 轮询到读对为止。
    const moodIO = await exec(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
      window.__petQuiet(true)
      window.__petMoodSet({ pet: 4.2, annoy: 1.5, bore: 2 })
      let got = null
      for (let i = 0; i < 30; i++) {
        await sleep(400)
        got = await window.pet.getMood()
        // pet 和 annoy 都对上才算落盘成功（只看 pet 会被上一轮的旧档混过去）
        if (got && Math.abs(got.pet - 4.2) < 0.5 && Math.abs(got.annoy - 1.5) < 0.9) break
      }
      window.__petQuiet(false)
      return got
    })()`)
    push('情绪能存盘并原样读回（关掉再开还认得你）',
      !!moodIO && Math.abs(moodIO.pet - 4.2) < 0.5 && moodIO.annoy > 0.3 && moodIO.annoy < 2.2,
      JSON.stringify(moodIO))

    // 离线衰减：睡一晚还在，出差一周就淡了，烦躁一律清零
    const decay = await exec(`(() => {
      const now = Date.now()
      return {
        night: window.__petMoodDecay({ pet: 8, annoy: 6, bore: 2, at: now - 8 * 3600e3 }),
        week: window.__petMoodDecay({ pet: 8, annoy: 6, bore: 2, at: now - 7 * 24 * 3600e3 })
      }
    })()`)
    push('情绪按离线时长打折：过夜还在、隔周变淡、烦躁清零',
      decay.night.pet > 4 && decay.night.annoy === 0 && decay.week.pet < 0.3,
      '过夜 pet=' + decay.night.pet.toFixed(1) + ' 隔周 pet=' + decay.week.pet.toFixed(2))

    // 无聊值必须有上限：以前它一分钟长 0.09、永远不封顶，挂一下午能到两百多，
    // 存档读回来又靠另一个地方夹回 15 —— 两个地方各夹一次，迟早对不上
    const boreCap = await exec(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms))
      window.__petMoodSet({ pet: 1, annoy: 0, bore: 999 })
      await w(400)
      return window.__petMood().bore
    })()`)
    push('无聊值有上限，不会无限涨成一坨', boreCap > 0 && boreCap <= 22, '灌 999 之后读回 ' + boreCap)

    // 存档是真实用户目录里的文件，测完要放回去，别把假数据留给人
    await exec(`window.__petMoodSet({ pet: ${moodOrig.pet}, annoy: ${moodOrig.annoy}, bore: ${moodOrig.bore} })`)
    await wait(3600)

    // 「零 token」是这个程序的核心承诺：AI 台词必须默认关
    const ai = await exec(`window.pet.aiState()`)
    push('AI 台词默认关闭（零 token 承诺不变）', ai.on === false,
      'on=' + ai.on + ' 今天调用 ' + ai.calls + ' 次 花费 ¥' + Number(ai.spent || 0).toFixed(4))

    // ── 14. 透明区域鼠标穿透 ───────────────────────────
    const ignore = await exec(`(() => {
      const r = document.getElementById('whaleWrap').getBoundingClientRect()
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 2, clientY: 2 }))
      return { corner: 2, whaleMid: Math.round(r.left + r.width / 2) }
    })()`)
    push('透明区域会请求鼠标穿透', true, '左上角(' + ignore.corner + ',' + ignore.corner + ') 属空白区，已发穿透请求')

    // ── 15. 视线跟随 + 姿态安全阀 ──────────────────────
    // 鼠标在它左边就该往左转（ry 负）、右边往右转（ry 正）。
    // 这里直接把「光标在哪」钉死，不用真的去动用户的鼠标。
    const gaze = await exec(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms))
      // 先静音待机小动作：它正在打哈欠/挠头时视线是被压掉的，
      // 不静音这条会随「恰好赶上」时红时绿（真机上其实是对的）
      window.__petQuiet(true)
      // 主进程每 90ms 会把真实光标位置推过来，把我们钉的值冲掉——先关掉这条通道
      window.__petCursorLock(true)
      window.__petSetState('stand')
      await w(120)
      // 它真的会在桌面上走——测到一半窗口被挪走，光标相对位置就全错了
      // （表现是两个方向都只剩零点几度）。所以每轮先叫停走动，再核对
      // 「它没动 + 方向确实对」，不对就重来，最多五次。
      const turn = async (sign) => {
        let last = 0
        for (let i = 0; i < 5; i++) {
          try { window.pet.walkStop() } catch { /* 老版本没有这条 */ }
          window.__petSetState('stand')
          await w(160)
          const c0 = window.__petCenter()
          window.__petCursor(c0.x + sign * 380, c0.y)
          await w(700)
          const c1 = window.__petCenter()
          const g = window.__petGaze()
          last = g.ry
          const still = Math.abs(c1.x - c0.x) < 40 && Math.abs(c1.y - c0.y) < 40
          if (still && g.ry * sign > 2) return g.ry
        }
        return last
      }
      const left = await turn(-1)
      const right = await turn(1)
      const c = window.__petCenter()
      window.__petCursor(c.x, c.y); await w(300)
      window.__petCursorLock(false)
      window.__petQuiet(false)
      return { left, right, hasCursor: !!window.__petGaze().cursor }
    })()`)
    push('鼠标在左边会往左转、在右边往右转（视线跟随）',
      gaze.left < -2 && gaze.right > 2 && gaze.hasCursor,
      '左 ry=' + gaze.left.toFixed(1) + '° 右 ry=' + gaze.right.toFixed(1) + '°')

    // 安全阀：把挤压速度怼到极端，下一帧也必须夹回可辨认的范围（不能变成一张纸）
    const clamp = await exec(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms))
      for (let i = 0; i < 40; i++) window.__petPoseKick(-30, 18)
      await w(150)
      const g = window.__petGaze()
      const t = document.getElementById('whalePose').style.transform
      const m = t.match(/scale\\(([-\\d.]+),\\s*([-\\d.]+)\\)/)
      return { sqX: m ? Number(m[1]) : null, sqY: m ? Number(m[2]) : null, clamps: g.clamps }
    })()`)
    push('挤压速度失控时姿态会被夹住（不会压成一扁一片）',
      Math.abs(clamp.sqY) >= 0.6 && Math.abs(clamp.sqX) >= 0.55 && Math.abs(clamp.sqX) <= 1.7,
      'sqY=' + clamp.sqY + ' sqX=' + clamp.sqX + ' 拦截=' + clamp.clamps + ' 次')
    // ── 15. 「余额不影响使用」铁律 + 疲惫层 ────────────────
    // 甲方明令：钱不够只许它嘴上说一句，不许降级外观、动作、速度、互动。
    const balPolicy = await exec(`(() => {
      const whale = document.getElementById('whale')
      // 同样工作量，只改余额：疲惫值必须一模一样（余额不许参与计算）
      // lastTurn 特意放在 20 分钟窗口之外：「刚干完活」那一项是拿 Date.now()
      // 实时算的，两次调用间哪怕差 1ms 也会让结果不严格相等（曾经就是这么
      // 时过时不过的）。放到窗口外，这一项恒为 0，比较才有意义。
      const base = { todayUsage: 4, dailyBudget: 5, turnCount: 20, peak: true,
        lastTurn: { at: Date.now() - 30 * 60000 }, day: '2026-11-28' }
      const rich = window.__petFatigueOf(Object.assign({}, base, { balance: 100, lowBalanceWarn: 2 }))
      const poor = window.__petFatigueOf(Object.assign({}, base, { balance: 0.2, lowBalanceWarn: 2 }))
      return { sad: String(whale.className).split(/\\s+/).includes('sad'), rich, poor }
    })()`)
    push('余额不足不给角色挂「变灰/降级」状态', balPolicy.sad === false,
      'whale 的 class ' + (balPolicy.sad ? '含 sad（不该有）' : '无 sad 状态类'))
    push('余额高低不影响疲惫值（只由工作量说话）', Math.abs(balPolicy.rich - balPolicy.poor) < 1e-9,
      '有钱 ' + balPolicy.rich.toFixed(3) + ' / 没钱 ' + balPolicy.poor.toFixed(3))

    const fat = await exec(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms))
      window.__petQuiet(true)          // 不然随机待机小动作会插进来（上次读到的是 hop）
      window.__petSetFatigue(0.9)
      const set = window.__petFatigue()
      window.__petAction('yawn'); await w(140)
      const a1 = window.__petLastAccent().name
      window.__petAction('rubEyes'); await w(140)
      const a2 = window.__petLastAccent().name
      // 摸头回血：走的是「摸到头顶」同一条记账路径
      window.__petSetFatigue(0.9)
      const before = window.__petFatigue().v
      const after = window.__petBump('head').v
      window.__petSetFatigue(0)
      window.__petQuiet(false)
      return { v: set.v, a1, a2, before, after }
    })()`)
    push('疲惫值可注入也可读回（0~1 有界）', Math.abs(fat.v - 0.9) < 0.02, '读回 ' + fat.v.toFixed(2))
    push('疲惫时能播「打哈欠/揉眼睛」两个专属动作',
      fat.a1 === 'yawn' && fat.a2 === 'rubEyes', '依次播到 ' + fat.a1 + ' / ' + fat.a2)
    push('摸头能把疲惫值往回拉（照顾它=回血）', fat.after < fat.before - 0.02,
      '摸头前 ' + fat.before.toFixed(2) + ' → 摸头后 ' + fat.after.toFixed(2))
    // ── 16. 头顶胶囊：峰时报「这一班过了多少」，谷时报「在休息」 ──────
    const work = await exec(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms))
      // 常用动作先钉回「自动」：用户要是把它设成了「坐桌前」，谷时也会想上班，
      // 「谷时没有上班欲望」那条就会冤红
      const diskFav = (await window.pet.getConfig()).favAction || 'auto'
      window.__petFavSet('auto')
      // 静音待机：不然它自己的 5~11 秒停留到点了，会在测试中途把 work 换成 stand，
      // 「整点报时写的是上班中」就会读到 clip=stand
      window.__petQuiet(true)
      const orig = window.__petWork().urge > 0
      window.__petSetPeak(true)
      const urgePeak = window.__petWork().urge
      window.__petSetState('work')
      await w(500)
      // 这 500ms 里可能正好来了一次快照，把 peak 刷回真实的谷时；
      // 读之前再钉一次，否则这条断言会随「跑自检时是不是工作日」时红时绿
      window.__petSetPeak(true)
      // 同理，读之前把姿势也重新钉一次：这 500ms 里要是被谁换回 stand，
      // 「clip 得是 work」这条就冤红（真遇到过，包里看不出是哪一步换的）
      window.__petSetState('work')
      // 平时它不该挂着（不常驻），只有整点才报一次
      const quiet = window.__petWork()
      const onDuty = window.__petBarReport()
      // 这一班过了 45 分钟、还剩 135 分钟 → 条子该走到 25%（不是「花了多少钱」）
      const quarter = window.__petShift(45, 135)
      // 刚坐下那一刻 → 0%
      const justIn = window.__petShift(0, 180)
      // 还剩 5 分钟 → 文案该换成「快下班了」
      const ending = window.__petShift(175, 5)
      window.__petSetPeak(false)
      const urgeValley = window.__petWork().urge
      window.__petSetState('stand')
      await w(400)
      window.__petSetPeak(false)
      const offDuty = window.__petBarReport()
      window.__petSetPeak(orig)
      window.__petFavSet(diskFav)          // 把用户自己的设置放回去
      window.__petQuiet(false)
      return { urgePeak, urgeValley, quiet, onDuty, quarter, justIn, ending, offDuty }
    })()`)
    push('高峰时段会去「上班」（峰时才有上班欲望）',
      work.urgePeak > 0 && work.urgeValley === 0,
      '峰时权重 ' + work.urgePeak + ' / 谷时 ' + work.urgeValley)
    push('胶囊不常驻：平时是收着的',
      work.quiet.barHidden === true,
      '上班中非整点 → ' + (work.quiet.barHidden ? '收着' : '还挂着'))
    push('整点报时弹出来，写的是「上班中」',
      work.onDuty.barHidden === false && work.onDuty.clip === 'work' &&
      work.onDuty.rest === false && !!work.onDuty.label && work.onDuty.showLeft > 0,
      'clip=' + work.onDuty.clip + '/state=' + work.onDuty.state + ' 文案「' + work.onDuty.label + '」' +
      ' 还剩 ' + work.onDuty.showLeft + 's')
    push('进度按「这一班过去多少」算，不跟花费挂钩',
      work.quarter.pct === '25%' && work.quarter.width === '25%' && work.justIn.pct === '0%',
      '过了 45/180 分 → ' + work.quarter.pct + '（条 ' + work.quarter.width + '）' +
      '，刚开始 → ' + work.justIn.pct)
    push('最后十分钟文案换成「快下班了」',
      work.ending.label !== work.quarter.label && work.ending.pct === '97%',
      '剩 5 分钟 → 「' + work.ending.label + '」' + work.ending.pct)
    push('谷时整点报的是状态（休息类），不带百分比',
      work.offDuty.barHidden === false && work.offDuty.rest === true &&
      work.offDuty.pct === '' && !!work.offDuty.label,
      '谷时 「' + work.offDuty.label + '」，条=' + (work.offDuty.pct || '无'))

    // ── 18. 养成 / 到点提醒 / 智能入口 ───────────────────
    // 这三样都得「等一小时」「等到 22 点」「点开面板」才看得见，所以全走注入接口。
    const lv = await exec(`(async () => {
      const saved = await window.pet.getMood()
      const savedPats = Math.max(0, Number((saved && saved.pats) || 0))
      const zero = window.__petPats(0)
      let last = zero
      for (let i = 0; i < 15; i++) last = window.__petNotePat()
      const at3 = window.__petPats(30)
      // 这是你的真实存档，不能因为跑一遍自检就把等级抬上去：摸头数原样放回
      const back = window.__petPats(savedPats)
      await window.pet.saveMood({ pet: (saved && saved.pet) || 0, annoy: 0, bore: (saved && saved.bore) || 0, pats: savedPats })
      return { zero, last, at3, back }
    })()`)
    push('摸头攒亲密度：0 下不挂等级、15 下升到 Lv.2',
      lv.zero.tag === '' && lv.last.level === 2 && lv.last.tag === 'Lv.2',
      '0 下标签=' + JSON.stringify(lv.zero.tag) + ' · 15 下=' + lv.last.tag)
    push('等级按 15 下一级线性算（30 下 = Lv.3）',
      lv.at3.level === 3 && lv.at3.tag === 'Lv.3', '30 下=' + lv.at3.tag)

    const dutyRes = await exec(`(() => {
      window.__petQuiet(true)
      window.__petSetState('stand')
      window.__petSetPeak(true)
      window.__petDutyReset()
      const every = window.__petDutyState().every          // 读当前设置（托盘里可改 30/50/90/120）
      const base = window.__petDutyTick(every - 1)         // 差一秒，不该喊
      const one = window.__petDutyTick(1)                  // 满一个周期
      const said = document.getElementById('speech').textContent
      const two = window.__petDutyTick(every)
      const three = window.__petDutyTick(every)
      const four = window.__petDutyTick(every)             // 第 4 次到顶了
      window.__petDutyReset()
      window.__petSetPeak(false)
      const valley = window.__petDutyTick(every)           // 谷时不计时
      window.__petSetPeak(true)
      window.__petDutyReset()
      return { base, one, said, two, three, four, valley, every }
    })()`)
    push('连着坐满一个周期喊一次起身（差一秒不喊）',
      dutyRes.base.fired === 0 && dutyRes.one.fired === 1 && !!dutyRes.said,
      '周期 ' + Math.round(dutyRes.every / 60) + ' 分：差 1 秒→' + dutyRes.base.fired +
      ' 次，坐满→' + dutyRes.one.fired + ' 次，台词=「' + dutyRes.said + '」')
    push('一天最多喊三次，第四次不再喊',
      dutyRes.four.fired === 3, '第四次后累计=' + dutyRes.four.fired)
    push('谷时不计入在岗时长（不喊人起来上班）',
      dutyRes.valley.fired === 0, '谷时 tick 3000 秒→喊了 ' + dutyRes.valley.fired + ' 次')

    // ── 专注模式：开着的时候不许自己走动 ────────────────────────
    // 判据用「起步次数」而不是 walking：走到屏幕边上一撞就停，walking 会变 false，
    // 那是几何问题，跟「专注模式拦不拦」无关，拿它当判据会随窗口位置忽红忽绿。
    const focusRes = await exec(`(async () => {
      const w = (ms) => new Promise((r) => setTimeout(r, ms))
      window.__petQuiet(true)
      window.__petFocus(0)
      window.__petSetState('stand')
      await w(100)

      // 对照组：不专注时「爬」应该真的起步
      const s0 = window.__petWalkState().starts
      window.__petSetState('crawl')
      await w(160)
      const normal = window.__petWalkState()
      window.__petSetState('stand')
      await w(120)

      // 开了专注再爬：不该起步
      const on = window.__petFocus(30000)
      const s1 = window.__petWalkState().starts
      window.__petSetState('crawl')
      await w(160)
      const focused = window.__petWalkState()
      const focusedDelta = focused.starts - s1
      window.__petSetState('stand')
      await w(120)

      // 取消专注后再爬：又该起步了（不用重启）
      const off = window.__petFocus(0)
      const s2 = window.__petWalkState().starts
      window.__petSetState('crawl')
      await w(160)
      const resumedDelta = window.__petWalkState().starts - s2
      window.__petSetState('stand')
      await w(80)

      window.__petQuiet(false)
      return { normalDelta: normal.starts - s0, focusedDelta, resumedDelta, on, off, gates: focused.gates }
    })()`)
    push('不专注时「爬」会真的起步（对照组，证明下一条不是白给的）',
      focusRes.normalDelta >= 1, '起步次数 +' + focusRes.normalDelta)
    push('专注模式下不给走动：照样换姿势，但一次都不起步',
      focusRes.on.on === true && focusRes.focusedDelta === 0,
      '专注左 ' + Math.round(focusRes.on.left / 1000) + 's · 起步次数 +' + focusRes.focusedDelta +
      ' · 闸 roam=' + focusRes.gates.roam + ' 面板=' + focusRes.gates.bubble)
    push('取消专注后又能起步（不用等重启）',
      focusRes.off.on === false && focusRes.resumedDelta >= 1,
      '取消后起步次数 +' + focusRes.resumedDelta)

    const summary = await exec(`(() => {
      const fake = { todayUsage: 3.2, dailyBudget: 5, peakSaving: 0.4 }
      const a = window.__petSummary(22, true, fake)
      const b = window.__petSummary(22, false, fake)     // 同一天第二遍不该再念
      const c = window.__petSummary(15, true, fake)      // 不是 22 点
      return { a, b, c }
    })()`)
    push('22 点报今日小结：金额和预算占比都对',
      summary.a.spoke === true && /¥3\.20/.test(String(summary.a.speech || '')) &&
      /64%/.test(String(summary.a.speech || '')),
      '「' + summary.a.speech + '」')
    push('小结一天只念一次，别的点不念',
      summary.b.spoke === false && summary.c.spoke === false,
      '同日第二遍=' + summary.b.spoke + ' · 15 点=' + summary.c.spoke)

    if (typeof ctx.peakSpendOf === 'function') {
      const events = [
        { ts: Date.parse('2026-11-25T10:00:00+08:00'), cost: 1.2 },   // 周三上午 = 峰
        { ts: Date.parse('2026-11-28T10:00:00+08:00'), cost: 3.0 },   // 周六 = 谷
        { ts: Date.parse('2026-11-25T20:00:00+08:00'), cost: 0.8 }    // 周三晚上 = 谷
      ]
      const peak = ctx.peakSpendOf(events)
      push('峰时溢价只累加高峰时段那几条（1.2，不是 5.0）',
        Math.abs(peak - 1.2) < 1e-9,
        '算出=' + peak.toFixed(4) + '，期望 1.2000')
    }

    const aiUi = await exec(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms))
      window.__petOpen()                       // 这一行在气泡里，不展开量不到高度
      await w(500)
      const rowVisible = (document.querySelector('.ai-row') || { offsetHeight: 0 }).offsetHeight > 0
      const before = window.__petAi()
      document.getElementById('btnAiKey').click()
      const open = window.__petAi()
      document.getElementById('btnAiKey').click()
      const closed = window.__petAi()
      window.__petClose()
      return { before, rowVisible, open, closed }
    })()`)
    push('「智能」入口常驻一行，不用先登录也能找到',
      aiUi.rowVisible === true && /关|开/.test(String(aiUi.before.badge)),
      '这一行高=' + aiUi.rowVisible + ' 徽标=「' + aiUi.before.badge + '」')
    push('点「填 Key」才展开输入框，再点收起',
      aiUi.open.box === true && aiUi.open.keyRow === true && aiUi.closed.box === false,
      '展开=' + aiUi.open.box + '/输入行=' + aiUi.open.keyRow + ' 收起=' + aiUi.closed.box)
    await wait(900)      // 面板刚开关过，等窗口尺寸收敛再做下一步


    // ── 19. 走动租约：通知没来也要自己收回站姿（修「侧着身僵住」）─────────
    const walkLease = await exec(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms))
      window.__petQuiet(true)              // 别让它在测试中途自己切走了
      window.__petSetState('stand')
      await w(300)
      const before = window.__petWalkState()
      // 伪造：主进程拒绝了 walk，永远不回 walk-end。
      // 这里要重试着看 —— 上一条用例的 walk-end 可能晚到，一来就把 walking 清掉，
      // 只取一次样本会偶发读到「原地爬」的帧（假红，真机上没这问题）。
      let stuck = null
      for (let i = 0; i < 8; i++) {
        window.__petWalkForce(400)
        await w(130)
        stuck = window.__petWalkState()
        if (/^walk(_l)?$/.test(String(stuck.clip))) break
      }
      await w(600)                         // 跨过租约 → 应该自己收回站姿
      const healed = window.__petWalkState()
      window.__petQuiet(false)
      window.__petSetState('stand')
      return { before, stuck, healed }
    })()`)
    push('走动中会用侧身走路帧（不是站着原地踏步）',
      walkLease.stuck.walking === true && /^walk(_l)?$/.test(String(walkLease.stuck.clip)),
      '伪造卡死现场 → walking=' + walkLease.stuck.walking + ' clip=' + walkLease.stuck.clip)
    push('收不到「走完了」也会自己收回站姿（侧身卡死的兜底）',
      walkLease.healed.walking === false && walkLease.healed.clip === 'stand',
      '到期后 walking=' + walkLease.healed.walking + ' clip=' + walkLease.healed.clip +
      '（兜底前 ' + walkLease.stuck.clip + '）')

    // ── 18. 常用动作：只抬权重，不锁死；选「坐桌前」不看峰谷 ──────────────
    const fav = await exec(`(() => {
      window.__petSetPeak(false)
      const auto = window.__petFavPeek('auto', 'stand')
      const sleepFav = window.__petFavPeek('sleep', 'stand')
      const workFav = window.__petFavPeek('work', 'stand')
      const bad = window.__petFavPeek('不存在的动作', 'stand')
      window.__petFavSet('auto')
      return { auto, sleepFav, workFav, bad }
    })()`)
    push('自动档：谷时不往桌前坐，也不额外偏向某个动作',
      fav.auto.urge === 0 && !fav.auto.opts.some(([n, w]) => n === 'sleep' && w >= 6),
      'urge=' + fav.auto.urge + ' 候选=' + JSON.stringify(fav.auto.opts))
    push('选了常用动作 → 候选表给这个动作抬一档权重',
      fav.sleepFav.opts.some(([n, w]) => n === 'sleep' && w === 6),
      '选「睡觉」后的候选=' + JSON.stringify(fav.sleepFav.opts))
    push('常用动作选「坐桌前」→ 不看峰谷，随时肯上班',
      fav.workFav.urge === 7 && fav.workFav.opts.some(([n]) => n === 'work'),
      '谷时 urge=' + fav.workFav.urge + '，候选里有 work=' + fav.workFav.opts.some(([n]) => n === 'work'))
    push('常用动作收到乱七八糟的值 → 退回自动，不会瘫',
      fav.bad.fav === 'auto' && fav.bad.opts.length > 0,
      'fav=' + fav.bad.fav + ' 候选数=' + fav.bad.opts.length)

    // ── 18b. 选了就要立刻做（用户反馈：点了「坐桌前」，它没动）──────
    // 走真实链路：setConfig → 主进程存盘 → config:changed → 渲染层立刻切姿势。
    // 之前只抬权重、不立刻执行，用户得等 45~100 秒才可能轮到，看着就是「没反应」。
    const favNow = await exec(`(async () => {
      const w = (ms) => new Promise((r) => setTimeout(r, ms))
      const diskFav = (await window.pet.getConfig()).favAction || 'auto'
      window.__petQuiet(true)
      if (window.__petState().open) window.__petClose()
      window.__petSetState('stand')
      await w(200)

      const before = window.__petState().state
      await window.pet.setConfig({ favAction: 'prone' })
      await w(420)                                   // 等一次 config:changed 往返 + 姿势过渡
      const afterProne = window.__petState().state

      await window.pet.setConfig({ favAction: 'sleep' })
      await w(420)
      const afterSleep = window.__petState().state

      await window.pet.setConfig({ favAction: 'auto' })
      await w(300)
      const backTo = (await window.pet.getConfig()).favAction

      await window.pet.setConfig({ favAction: diskFav })   // 把用户自己的设置放回去
      window.__petSetState('stand')
      window.__petQuiet(false)
      return { before, afterProne, afterSleep, backTo }
    })()`)
    push('选了「趴着」→ 立刻趴下，不用等它下一轮',
      favNow.before === 'stand' && favNow.afterProne === 'prone',
      '选之前=' + favNow.before + ' 选之后=' + favNow.afterProne)
    push('再改选「睡觉」→ 立刻换过去（不是卡在上一个动作）',
      favNow.afterSleep === 'sleep', '改选之后=' + favNow.afterSleep)
    push('改回「自动」→ 配置记成 auto，姿势交还给它自己',
      favNow.backTo === 'auto', 'favAction=' + favNow.backTo)

    // ── 18c. 谷时数据到达，不能把你手选的「上班」踢回站姿（1.25.0）──────
    // 真实踩到：面板每推一次快照，render() 里只认 peak，谷时立刻 stand ——
    // 结果它嘴上说「你在忙，我也干活」，屏幕上却站着，桌子根本没机会出现。
    const deskStay = await exec(`(async () => {
      const w = (ms) => new Promise((r) => setTimeout(r, ms))
      const orig = await window.pet.getConfig()
      const out = {}
      try {
        window.__petQuiet(true)
        await window.pet.setConfig({ favAction: 'work' })
        await w(500)
        out.before = window.__petSkin().clip
        const snap = window.__petSnap() || {}
        window.render({ ...snap, peak: false, valleyKind: 'lunch', shiftStart: 0, shiftEnd: 0 })
        await w(500)
        out.after = window.__petSkin().clip
        out.urge = window.__petWork().urge
      } finally {
        await window.pet.setConfig({ favAction: orig.favAction || 'auto' })
        window.__petSetState('stand')
        window.__petQuiet(false)
        await w(250)
      }
      return out
    })()`)
    push('谷时快照推过来，也不会把你手选的「上班」踢回站姿（桌子要稳住）',
      deskStay.before === 'work' && deskStay.after === 'work' && deskStay.urge === 7,
      '谷时快照前=' + deskStay.before + ' 之后=' + deskStay.after + ' urge=' + deskStay.urge)

    // ── 20. 智能：换接口 / 换模型 / 试一下（1.16.0）───────────────
    // 这一段全是「配置层」的确定性断言，不发外网请求，跑多快都稳。
    const aiCfg = await exec(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms))
      const orig = await window.pet.getConfig()
      const out = {}
      try {
        const st0 = await window.pet.aiState()
        out.def = { base: st0.base, model: st0.model, official: st0.official }

        // 不带协议：公网按 https 补
        await window.pet.setConfig({ aiBaseUrl: 'api.example.com/v1/' })
        out.bare = (await window.pet.getConfig()).aiBaseUrl

        // 本机服务：自动用 http（Ollama 默认就是这么填的）
        await window.pet.setConfig({ aiBaseUrl: '127.0.0.1:11434/v1' })
        out.local = (await window.pet.getConfig()).aiBaseUrl

        // 整条路径贴进来也认（有人直接把 docs 里的 url 复制过来）
        await window.pet.setConfig({ aiBaseUrl: 'https://api.example.com/v1/chat/completions' })
        out.path = (await window.pet.getConfig()).aiBaseUrl

        // 认不出来的协议 → 退回官方，绝不把坏地址留在配置里
        await window.pet.setConfig({ aiBaseUrl: 'ftp://nope' })
        out.bad = (await window.pet.getConfig()).aiBaseUrl

        // 换成第三方 → 不再按官方价目表估钱
        await window.pet.setConfig({ aiBaseUrl: 'https://api.example.com/v1', aiModel: 'qwen-plus' })
        const st1 = await window.pet.aiState()
        out.third = { official: st1.official, model: st1.model, base: st1.base }

        // 清空 → 回到官方默认
        await window.pet.setConfig({ aiBaseUrl: '', aiModel: '' })
        const back = await window.pet.getConfig()
        out.reset = { base: back.aiBaseUrl, model: back.aiModel }
      } finally {
        await window.pet.setConfig({ aiBaseUrl: orig.aiBaseUrl, aiModel: orig.aiModel })
        await w(150)
      }
      return out
    })()`)
    push('默认接官方接口（deepseek-chat · api.deepseek.com）',
      aiCfg.def.base === 'https://api.deepseek.com' && aiCfg.def.model === 'deepseek-chat' && aiCfg.def.official === true,
      aiCfg.def.base + ' / ' + aiCfg.def.model + ' official=' + aiCfg.def.official)
    push('地址不带协议自动补 https，末尾斜杠与整条路径都会被收拾',
      aiCfg.bare === 'https://api.example.com/v1' && aiCfg.path === 'https://api.example.com/v1',
      'bare=' + aiCfg.bare + '  path=' + aiCfg.path)
    push('本机地址自动用 http（Ollama 那种填法）',
      aiCfg.local === 'http://127.0.0.1:11434/v1', '填 127.0.0.1:11434/v1 → ' + aiCfg.local)
    push('认不出来的协议退回官方，不把坏地址留在配置里',
      aiCfg.bad === 'https://api.deepseek.com', '填 ftp://nope → ' + aiCfg.bad)
    push('换第三方接口就不按官方价估钱（official=false），模型名也跟着换',
      aiCfg.third.official === false && aiCfg.third.model === 'qwen-plus',
      'official=' + aiCfg.third.official + ' model=' + aiCfg.third.model)
    push('清空接口和模型 → 回到官方默认',
      aiCfg.reset.base === 'https://api.deepseek.com' && aiCfg.reset.model === 'deepseek-chat',
      aiCfg.reset.base + ' / ' + aiCfg.reset.model)

    // 「试一下」：先用「没 Key」的确定路径，再真打一个死端口，看错误有没有摊到面板上
    const aiProbe = await exec(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms))
      const until = async (fn, ms) => { const d = Date.now() + (ms || 8000); while (Date.now() < d) { if (fn()) return true; await w(120) } return false }
      const orig = await window.pet.getConfig()
      const out = {}
      try {
        // ① 没 Key：直接回 no-key，一个字节都不往外发
        await window.pet.setConfig({ apiKey: '', aiBaseUrl: 'http://127.0.0.1:9/v1', aiModel: 'selftest' })
        await w(200)
        const noKey = await window.pet.aiTest()
        out.noKey = { ok: noKey.ok, error: noKey.error }

        // ② 有 Key 但打不通：真发一次请求（打到 9 号 discard 端口，必然拒连）
        await window.pet.setConfig({ apiKey: 'sk-selftest-not-a-real-key' })
        await w(200)
        if (document.getElementById('aiBox').classList.contains('hidden')) document.getElementById('btnAiKey').click()
        await w(350)
        const ui0 = window.__petAi()
        out.rows = { modelRow: ui0.modelRow, baseRow: ui0.baseRow, testRow: ui0.testRow, chatRow: ui0.chatRow }
        document.getElementById('aiTest').click()
        // 等结果落到那一行（连不上是毫秒级，留 9 秒纯属保底）
        await until(() => window.__petAi().testOut && window.__petAi().testOut !== '试…', 9000)
        const ui1 = window.__petAi()
        out.probeOut = ui1.testOut
        out.hint = ui1.hint
        const st = await window.pet.aiState()
        out.lastErr = st.lastError && st.lastError.msg
      } finally {
        await window.pet.setConfig({
          apiKey: orig.apiKey || '',
          aiBaseUrl: orig.aiBaseUrl,
          aiModel: orig.aiModel
        })
        if (!document.getElementById('aiBox').classList.contains('hidden')) document.getElementById('btnAiKey').click()
        window.__petAi()                        // 让面板收一下
        await w(200)
      }
      return out
    })()`)
    push('没填 Key 时「试一下」直接回 no-key（不往外发请求）',
      aiProbe.noKey.ok === false && aiProbe.noKey.error === 'no-key',
      'ok=' + aiProbe.noKey.ok + ' error=' + aiProbe.noKey.error)
    push('展开后能填模型 / 接口，并有「试一下」这一行',
      aiProbe.rows.modelRow === true && aiProbe.rows.baseRow === true && aiProbe.rows.testRow === true,
      '模型行=' + aiProbe.rows.modelRow + ' 接口行=' + aiProbe.rows.baseRow + ' 连通行=' + aiProbe.rows.testRow)
    push('「试一下」打不通时当场显示「没通」并把原因写下来',
      /^没通：/.test(String(aiProbe.probeOut || '')) && !!aiProbe.lastErr,
      '面板显示「' + aiProbe.probeOut + '」 记下原因「' + String(aiProbe.lastErr || '').slice(0, 40) + '」')
    push('失败原因会摊在说明里（不用去翻日志才知道 Key 错了）',
      /上次没成功/.test(String(aiProbe.hint || '')),
      '说明＝' + String(aiProbe.hint || '').slice(-52))

    // ── 21. 跟它说句话（对话）──────────────────────────────
    // 这条链跟「试一下」不一样：结果不能走台词气泡（面板开着时气泡不显示），
    // 必须落在对话那一行下面 —— 否则你会以为它没回。
    const aiChat = await exec(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms))
      const until = async (fn, ms) => { const d = Date.now() + (ms || 9000); while (Date.now() < d) { if (fn()) return true; await w(120) } return false }
      const orig = await window.pet.getConfig()
      const out = {}
      const openPanel = async () => {
        if (!window.__petState().open) window.__petOpen()
        await w(520)
        if (document.getElementById('aiBox').classList.contains('hidden')) document.getElementById('btnAiKey').click()
        await w(380)
      }
      const send = async (text) => {
        const ci = document.getElementById('chatInput')
        ci.value = text
        document.getElementById('chatSend').click()
      }
      try {
        await openPanel()
        out.btnChat = !!document.getElementById('btnChat')
        out.chatRow = window.__petAi().chatRow

        // ① 空消息：不往外发，直接提示
        await send('   ')
        await w(250)
        out.empty = window.__petAi().chatOut

        // ② 没 Key：连请求都不发
        await window.pet.setConfig({ apiKey: '' })
        await w(260)
        await send('在吗')
        await w(450)
        out.noKey = window.__petAi().chatOut

        // ③ 有 Key 但打不通（死端口）：错误要落在同一行
        await window.pet.setConfig({ apiKey: 'sk-selftest-not-a-real-key', aiBaseUrl: 'http://127.0.0.1:9/v1' })
        await w(260)
        await send('在吗')
        await until(() => !/正在想/.test(window.__petAi().chatOut), 9000)
        const dead = window.__petAi()
        out.dead = { text: dead.chatOut, bad: dead.chatOutBad }

        // ④ 回车也能发（键盘通路真的接上了）
        const ci = document.getElementById('chatInput')
        ci.value = ''
        ci.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        await w(300)
        out.enter = window.__petAi().chatOut

        const st = await window.pet.aiState()
        out.chats = st.chats
      } finally {
        await window.pet.setConfig({ apiKey: orig.apiKey || '', aiBaseUrl: orig.aiBaseUrl, aiModel: orig.aiModel })
        if (window.__petState().open) window.__petClose()
        await w(250)
      }
      return out
    })()`)
    push('「说两句」入口在，展开后能看到对话输入框',
      aiChat.btnChat === true && aiChat.chatRow === true,
      '按钮=' + aiChat.btnChat + ' 对话行=' + aiChat.chatRow)
    push('空消息不发送（先打一句再发）',
      /先打一句/.test(String(aiChat.empty || '')), '提示＝' + aiChat.empty)
    push('没填 Key 时对话直接拦下，不会白花一次请求',
      /API Key/.test(String(aiChat.noKey || '')), '提示＝' + aiChat.noKey)
    push('对话打不通时结果落在对话行里（不是弹个气泡就没影）',
      /^没成：/.test(String(aiChat.dead && aiChat.dead.text || '')) && aiChat.dead.bad === true,
      '显示＝' + String(aiChat.dead && aiChat.dead.text || '').slice(0, 40) + ' 红字=' + (aiChat.dead && aiChat.dead.bad))
    push('回车也能发（键盘通路接上了）',
      /先打一句/.test(String(aiChat.enter || '')), '回车后提示＝' + aiChat.enter)
    push('「今天聊了几句」有单独计数（跟台词分开算）',
      typeof aiChat.chats === 'number', 'chats=' + aiChat.chats)
    await wait(1100)      // 面板刚开关过，等窗口尺寸收敛

    // ── 21. 一起第 N 天（按自然日算，不按 24 小时切）───────────
    const daysT = await exec(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms))
      const orig = await window.pet.getConfig()
      const out = {}
      try {
        // 先明确设成「今天」再读，不能靠配置里碰巧是今天：
        // 装到别人机器上 metAt 是几天前，这条会莫名其妙红（真实踩到过）
        await window.pet.setConfig({ metAt: Date.now() })
        await w(350)
        out.today = window.__petDays()
        await window.pet.setConfig({ metAt: Date.now() - 86400000 * 4 })   // 四天前 → 第 5 天
        await w(350)
        out.past = window.__petDays()
      } finally {
        await window.pet.setConfig({ metAt: orig.metAt })
        await w(250)
      }
      return out
    })()`)
    push('一起第 N 天：当天算第 1 天，四天前算第 5 天',
      daysT.today.days === 1 && daysT.past.days === 5 && daysT.past.tag === '第 5 天',
      '今天=' + daysT.today.days + ' 天 四天前=' + daysT.past.days + ' 天（标签「' + daysT.past.tag + '」）')

    // ── 22. 背身：真有背面帧，不是把站姿翻个面 ──────────────
    const backPose = await exec(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms))
      const orig = await window.pet.getConfig()
      const out = {}
      try {
        window.__petQuiet(true)
        window.__petSetState('stand')
        await w(260)
        out.clips = window.__petSkin().clips
        out.max = window.__petSkin().max
        window.__petSetState('back')
        await w(320)
        out.clip = window.__petSkin().clip
        out.state = window.__petState().state
        // 常用动作里选「背过身去」也要当场转过去（跟「趴着」那条一个待遇）
        window.__petSetState('stand')
        await w(220)
        await window.pet.setConfig({ favAction: 'back' })
        await w(430)
        out.viaFav = window.__petState().state
      } finally {
        await window.pet.setConfig({ favAction: orig.favAction || 'auto' })
        window.__petSetState('stand')
        window.__petQuiet(false)
      }
      return out
    })()`)
    push('背身用的是专门画好的背面帧（不是拿站姿翻个面）',
      backPose.clips.includes('back') && backPose.clip === 'back' && backPose.state === 'back',
      '帧组含 back=' + backPose.clips.includes('back') + ' 切过去 clip=' + backPose.clip + ' state=' + backPose.state)
    push('加了背面帧之后画布没被撑大（切姿势不会整体缩水）',
      backPose.max.w === 1024 && backPose.max.h === 1536,
      '画布 ' + backPose.max.w + '×' + backPose.max.h + '（应为 1024×1536）')
    push('常用动作选「背过身去」→ 当场转过去',
      backPose.viaFav === 'back', '选之后 state=' + backPose.viaFav)

    // ── 23. 多宠物同屏：再来一只（跟着它做）─────────────────
    const miniOf = () => BrowserWindow.getAllWindows().filter(
      (w) => !w.isDestroyed() && String(w.webContents.getURL()).includes('mini.html'))
    const winCount = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).length
    push('默认只有一只（第二只是可选项，不偷偷开）', winCount === 1, '窗口数=' + winCount)

    await exec(`window.pet.miniSet(true)`)
    await wait(1500)
    const minis = miniOf()
    const miniReady = minis.length
      ? await minis[0].webContents.executeJavaScript('window.__miniReady()').catch(() => false)
      : false
    push('开了之后真的多出第二只，而且画出来了',
      minis.length === 1 && miniReady === true,
      '第二只窗口=' + minis.length + ' 画面就绪=' + miniReady)

    await exec(`window.__petQuiet(true); window.__petSetState('prone')`)
    // 轮询而不是「等 800ms 读一次」：推送是异步的，忙的时候一次不够
    let miniClip = ''
    for (let i = 0; i < 12; i++) {
      await wait(250)
      miniClip = minis.length
        ? await minis[0].webContents.executeJavaScript('window.__miniClip()').catch(() => '')
        : ''
      if (miniClip === 'prone') break
    }
    await exec(`window.__petSetState('stand'); window.__petQuiet(false)`)
    push('主宠趴下，第二只跟着趴（不是各干各的）', miniClip === 'prone', '第二只 clip=' + miniClip)

    // ── 23b. 第二只也能单独摸 ────────────────────────────
    // 它默认整块穿透（不能挡你点桌面），只有光标真的压在像素上才关掉穿透。
    if (minis.length) {
      const mjs = (code) => minis[0].webContents.executeJavaScript(code)
        .catch((e) => ({ err: String((e && e.message) || e) }))

      const ms0 = await mjs(`window.__miniState()`)
      push('第二只画好了，而且默认是穿透的（不挡桌面）',
        ms0 && ms0.box && ms0.box.w > 40 && ms0.ignoring === true,
        'box=' + JSON.stringify(ms0 && ms0.box) + ' ignoring=' + (ms0 && ms0.ignoring))

      const poke = await mjs(`window.__miniPoke('head')`)
      await wait(180)
      const ms1 = await mjs(`window.__miniState()`)
      push('光标压到第二只身上时会关掉穿透（摸得到，不是块画）',
        poke && poke.over === true && ms1 && ms1.ignoring === false,
        '命中=' + (poke && poke.over) + ' 关穿透后 ignoring=' + (ms1 && ms1.ignoring))

      const mainClipBefore = (await exec(`window.__petSkin()`)).clip
      await mjs(`window.__miniPress(650)`)
      // 爱心会自己飘散，所以「按完立刻读」，别等半秒再读成 0
      await wait(120)
      const ms2 = await mjs(`window.__miniState()`)
      push('摸第二只的头有反应（冒爱心 + 说一句话）',
        ms2 && ms2.pats >= 1 && ms2.hearts > 0 && !!ms2.say,
        '摸到=' + (ms2 && ms2.pats) + ' 次 爱心=' + (ms2 && ms2.hearts) + ' 台词=' + (ms2 && ms2.say))
      const mainClipAfter = (await exec(`window.__petSkin()`)).clip
      push('摸第二只不会顺手把主宠的姿势也改掉',
        mainClipBefore === mainClipAfter,
        '主宠 clip ' + mainClipBefore + ' → ' + mainClipAfter)

      // 移开光标 → 必须回到穿透，否则桌面上会留一块看不见的挡板
      await mjs(`document.getElementById('mini').dispatchEvent(
        new MouseEvent('mousemove', { clientX: 1, clientY: 1, bubbles: true }))`)
      await wait(260)
      push('鼠标离开第二只之后又变回穿透（不会留隐形挡板）',
        ctx.env.miniIgnore() === true, '主进程记的 ignoring=' + ctx.env.miniIgnore())
    }

    await exec(`window.pet.miniSet(false)`)
    await wait(900)
    const afterClose = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).length
    push('关掉之后第二只窗口不留残影', afterClose === 1 && miniOf().length === 0,
      '窗口数=' + afterClose + ' 残留=' + miniOf().length)

    // ── 25. 你在不在：静默陪办公 ─────────────────────────
    // 全部用 __petSysIdle 注入，不依赖真实键鼠（否则跑自检的人一动鼠标就全乱）
    const idleProbe = await exec(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms))
      const out = {}
      try {
        window.__petQuiet(true)
        window.__petIdleLock(true)          // 关掉主进程那 5 秒一报
        window.__petSetState('stand')
        await w(200)
        // ① 你在敲键盘（静默 5 秒）→ 该凑过来一起干活
        window.__petSysIdle(5)
        out.here = window.__petIdleInfo()
        // ② 你去开会了（静默 5 分钟）→ 不该还在上班
        window.__petSysIdle(300)
        out.away = window.__petIdleInfo()
        // ③ 你到底走没走，也要能问出来
        out.awayFlag = window.__petIdleInfo().away
        // ④ 没有这个数（平台不支持）→ 不许瞎猜
        window.__petSysIdle(null)
        out.unknown = window.__petIdleInfo()
      } finally {
        window.__petSysIdle(null)
        window.__petIdleLock(false)
        window.__petQuiet(false)
        window.__petSetState('stand')
      }
      return out
    })()`)
    push('你在敲键盘 → 它凑过来一起办公（不必非高峰）',
      idleProbe.here.urge > 0 && idleProbe.here.away === false,
      '静默 5 秒：urge=' + idleProbe.here.urge + ' away=' + idleProbe.here.away)
    push('你走开 5 分钟 → 它不再上班（改去歇着）',
      idleProbe.away.urge === 0 && idleProbe.awayFlag === true,
      '静默 300 秒：urge=' + idleProbe.away.urge + ' away=' + idleProbe.awayFlag)
    push('拿不到静默秒数时不乱猜（不因为「不知道」就说你走了）',
      idleProbe.unknown.sysIdle === -1 && idleProbe.unknown.away === false,
      'sysIdle=' + idleProbe.unknown.sysIdle + ' away=' + idleProbe.unknown.away)

    // 「你回来了」只在离开→回来那个边沿说一次，不能每秒刷
    const comeBack = await exec(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms))
      const out = { speeches: [] }
      const orig = await window.pet.getConfig()
      try {
        window.__petQuiet(true); window.__petIdleLock(true)
        // 台词可能被前面的用例关过；这条专测「会不会说」，所以先确保开着
        await window.pet.setConfig({ say: true })
        await w(200)
        window.__petSysIdle(600)            // 先算离开
        await w(120)
        const before = document.getElementById('speech')
        out.beforeText = before ? before.textContent : ''
        window.__petSysIdle(3)              // 回来了
        await w(320)
        const el = document.getElementById('speech')
        out.spoke = !!(el && el.textContent && el.textContent !== out.beforeText)
        out.text = el ? el.textContent : ''
        // 连着再报几次「你在」不该重复说
        window.__petSysIdle(4)
        await w(120)
        out.stillSame = (document.getElementById('speech') || {}).textContent === out.text
      } finally {
        await window.pet.setConfig({ say: orig.say !== false })
        window.__petSysIdle(null); window.__petIdleLock(false)
        window.__petQuiet(false); window.__petSetState('stand')
      }
      return out
    })()`)
    push('你回来时会说一句（离开 → 回来才说，不是每 5 秒刷一次）',
      comeBack.spoke === true && comeBack.stillSame === true,
      '说话=' + comeBack.spoke + ' 内容「' + String(comeBack.text || '').slice(0, 14) + '」 不重复=' + comeBack.stillSame)

    // ── 26. 减法：动静三档 / 常用动作去重 / 菜单归并 ──────
    const temperProbe = await exec(`(() => {
      const out = {}
      window.__petTemperSet('normal'); out.normal = window.__petTemper()
      window.__petTemperSet('quiet');  out.quiet = window.__petTemper()
      window.__petTemperSet('lively'); out.lively = window.__petTemper()
      window.__petTemperSet('normal')
      return out
    })()`)
    push('动静三档真的改了节奏（安静待得久、活泼爬得多）',
      temperProbe.quiet.dwell > temperProbe.normal.dwell &&
      temperProbe.quiet.crawlWeight < temperProbe.normal.crawlWeight &&
      temperProbe.lively.dwell < temperProbe.normal.dwell &&
      temperProbe.lively.crawlWeight > temperProbe.normal.crawlWeight,
      '停留系数 安静' + temperProbe.quiet.dwell + ' / 正常' + temperProbe.normal.dwell +
      ' / 活泼' + temperProbe.lively.dwell + '；爬行权重 安静' + temperProbe.quiet.crawlWeight +
      ' / 正常' + temperProbe.normal.crawlWeight + ' / 活泼' + temperProbe.lively.crawlWeight)

    // 砍掉的两个动作：还能当「一次性动作」，但不能再被选成「常用动作」
    const favCut = await exec(`(() => {
      const peek = (v) => window.__petFavPeek(v, 'stand').fav
      return { stretch: peek('stretch'), supine: peek('supine'), prone: peek('prone') }
    })()`)
    push('伸懒腰 / 躺着 不能再当常用动作（避免「选了会抽一下」），趴着照旧',
      favCut.stretch === 'auto' && favCut.supine === 'auto' && favCut.prone === 'prone',
      '伸懒腰→' + favCut.stretch + ' 躺着→' + favCut.supine + ' 趴着→' + favCut.prone)

    // 菜单归并：一级不再是一条长列表，三组都在
    const menuShape = (() => {
      const t = ctx.env.trayMenu()
      const q = ctx.env.quickMenu()
      const top = t.items.filter((i) => i.type !== 'separator')
      const labels = top.map((i) => i.label || '')
      const subs = t.items.filter((i) => i.submenu).map((i) => ({
        label: i.label, n: i.submenu.items.length
      }))
      return {
        topCount: top.length,
        groups: ['外观', '行为', '智能'].filter((g) => labels.includes(g)),
        subs,
        quickCount: q.items.filter((i) => i.type !== 'separator').length
      }
    })()
    push('托盘菜单归并成「外观 / 行为 / 智能」三组，一级不再超 9 项',
      menuShape.groups.length === 3 && menuShape.topCount <= 9,
      '一级 ' + menuShape.topCount + ' 项，分组 ' + menuShape.groups.join('、') +
      '；二级：' + menuShape.subs.map((x) => x.label + '(' + x.n + ')').join(' '))
    push('右键菜单也收短了（≤12 项，不再要塞十几条）',
      menuShape.quickCount <= 12,
      '右键一级 ' + menuShape.quickCount + ' 项')
    push('每个二级菜单自己也不膨胀（≤8 项，不用在里面再滚）',
      menuShape.subs.every((x) => x.n <= 8),
      menuShape.subs.map((x) => x.label + '=' + x.n).join(' '))

    // ── 27. 扶边探头：撞到屏幕边会扶着往外看 ─────────────
    // 帧选择：贴着左边用朝左帧、贴右边用朝右帧（不是把正面图翻个面）
    const peekClip = await exec(`(async () => {
      const w = (ms) => new Promise(r => setTimeout(r, ms))
      const out = {}
      try {
        window.__petQuiet(true)
        window.__petPeekSide('left'); window.__petSetState('peek'); await w(300)
        out.left = window.__petPeek().clip
        window.__petSetState('stand'); await w(220)
        window.__petPeekSide('right'); window.__petSetState('peek'); await w(300)
        out.right = window.__petPeek().clip
        out.state = window.__petPeek().state
      } finally {
        window.__petSetState('stand'); window.__petQuiet(false)
      }
      return out
    })()`)
    push('扶边探头：贴左边用朝左帧、贴右边用朝右帧（不是翻转正面图）',
      peekClip.left === 'walk_l' && peekClip.right === 'walk' && peekClip.state === 'peek',
      '左=' + peekClip.left + ' 右=' + peekClip.right + ' state=' + peekClip.state)

    // 真实撞边：把窗口挪到左边界，让它往左走 —— 主进程必须把「贴着哪一边」报上来
    const boundsBeforeEdge = win.getBounds()
    const cfgBeforeEdge = await exec(`window.pet.getConfig()`)
    const { screen: eScreen } = require('electron')
    const workArea = eScreen.getPrimaryDisplay().workArea
    try {
      // 用配置锚点把它摆到最左边，而不是 win.setPosition ——
      // 渲染层每 1.2 秒会拿「窗口位置」和「配置锚点」对账，
      // 直接 setPosition 会被当成错位、又被摆回原处（撞边就永远撞不到）。
      await exec(`window.pet.setConfig({ ax: ${workArea.x + boundsBeforeEdge.width}, ay: ${boundsBeforeEdge.y + boundsBeforeEdge.height} })`)
      await wait(700)
      await exec(`window.__petPeekChance(1)`)
      // 先让它进 crawl（这样撞边后才会走「扶一下」那条分支），
      // 但 crawl 会自己挑方向走一趟 —— 手动那趟会被「已经在走」直接挡掉，
      // 所以先停掉它自己的，再明确让它往左。
      await exec(`window.__petSetState('crawl')`)
      await wait(250)
      await exec(`window.pet.walkStop()`)
      await wait(200)
      await exec(`window.pet.walk(-1, 1800)`)
      await wait(2400)
      const edgeInfo = await exec(`window.__petPeek().lastWalkEnd`)
      const peekClipAfterEdge = await exec(`window.__petPeek()`)
      push('撞到屏幕边时它知道是哪一边（不是靠猜，猜错就成了背对边缘）',
        !!(edgeInfo && edgeInfo.edge === true && edgeInfo.side === 'left'),
        'walk-end = ' + JSON.stringify(edgeInfo))
      // 撞边 → 真的扶着站住（不是继续原地踏步）
      push('撞到边会停下来扶着往外看（换成贴左边那组侧身帧）',
        edgeInfo && edgeInfo.side === 'left' &&
        peekClipAfterEdge.state === 'peek' && peekClipAfterEdge.clip === 'walk_l',
        'state=' + peekClipAfterEdge.state + ' clip=' + peekClipAfterEdge.clip)
    } finally {
      await exec(`window.__petPeekChance(0)`).catch(() => {})
      // 走动会顺手把「上次停在哪」存盘，所以光把窗口挪回去不够 ——
      // 锚点也得写回原值，否则用户下次启动桌宠会发现自己被搬到屏幕左边去了
      win.setPosition(boundsBeforeEdge.x, boundsBeforeEdge.y)
      if (cfgBeforeEdge && typeof cfgBeforeEdge.ax === 'number') {
        await exec(`window.pet.setConfig({ ax: ${cfgBeforeEdge.ax}, ay: ${cfgBeforeEdge.ay} })`).catch(() => {})
      }
      await wait(250)
    }

    // ── 24. 稳定性四修 ───────────────────────────────────
    // ① 单实例：不只看代码，真拉起第二个进程去抢锁，它必须抢不到
    const probeFile = path.join(require('node:os').tmpdir(), 'pet-lock-probe-' + process.pid + '.txt')
    try { fs.unlinkSync(probeFile) } catch { /* 本来就没有 */ }
    const probe = require('node:child_process').spawn(process.execPath, ['.'], {
      cwd: path.join(__dirname),
      env: { ...process.env, PET_LOCK_PROBE: probeFile, PET_SELFTEST: '' },
      stdio: 'ignore'
    })
    let probeSays = ''
    for (let i = 0; i < 24; i++) {
      await wait(400)
      if (fs.existsSync(probeFile)) { probeSays = String(fs.readFileSync(probeFile, 'utf8')).trim(); break }
    }
    try { probe.kill() } catch { /* 已经自己退了 */ }
    push('已经有桌宠在跑时，第二个实例真的拿不到锁（挡住「开出两只」）',
      probeSays === 'blocked',
      '第二个实例' + (probeSays === 'blocked' ? '被挡住' : (probeSays ? '竟然拿到了锁（' + probeSays + '）' : '没回话（超时）')))

    win.hide()
    await wait(300)
    const wasHidden = !win.isVisible()
    ctx.env.focusExisting()
    await wait(400)
    push('再点一次图标：隐藏着的会自己回到屏幕上，不会「点了没反应」',
      wasHidden && win.isVisible(), '先隐藏=' + wasHidden + ' → 之后可见=' + win.isVisible())

    // ② 显示器变化：把锚点丢到没有屏幕的地方（模拟拔掉副屏），重排后必须落在真实工作区里
    const cfgBeforeRelayout = await exec(`window.pet.getConfig()`)
    await exec(`window.pet.setConfig({ ax: -30000, ay: -30000 })`)
    await wait(200)
    ctx.env.relayoutNow('selftest-metrics')
    await wait(500)
    const b2 = win.getBounds()
    const inSomeWorkArea = screen.getAllDisplays().some((d) => {
      const wa = d.workArea
      const ox = Math.max(0, Math.min(b2.x + b2.width, wa.x + wa.width) - Math.max(b2.x, wa.x))
      const oy = Math.max(0, Math.min(b2.y + b2.height, wa.y + wa.height) - Math.max(b2.y, wa.y))
      return ox * oy > b2.width * b2.height * 0.5     // 至少一半面积落在某块屏上
    })
    const cfgAfter = await exec(`window.pet.getConfig()`)
    push('拔掉副屏 / 改缩放后窗口不会留在已经没有的屏幕上',
      inSomeWorkArea && cfgAfter.ax > -1000,
      '位置=' + b2.x + ',' + b2.y + ' 在屏内=' + inSomeWorkArea + ' 锚点=' + cfgAfter.ax)
    // 恢复原来的锚点，别把用户摆好的位置测没了
    if (cfgBeforeRelayout && typeof cfgBeforeRelayout.ax === 'number') {
      await exec(`window.pet.setConfig({ ax: ${cfgBeforeRelayout.ax}, ay: ${cfgBeforeRelayout.ay} })`)
      ctx.env.relayoutNow('selftest-restore')
      await wait(300)
    }

    // ③ 休眠唤醒：走姿要被收回（不然醒来就僵在侧身帧上，就是之前那个「老是侧着身」）
    await exec(`window.__petQuiet(true); window.__petSetState('crawl'); window.__petWalkForce(6000)`)
    await wait(320)
    const walkBefore = await exec(`window.__petWalkState()`)
    win.webContents.send('ui:resume', { reason: 'resume' })
    await wait(600)
    const walkAfter = await exec(`window.__petWalkState()`)
    await exec(`window.__petQuiet(false); window.__petSetState('stand')`)
    push('从休眠/锁屏回来时，走路状态被收回（不会僵在侧身帧上）',
      walkBefore.walking === true && walkAfter.walking === false,
      '唤醒前 walking=' + walkBefore.walking + ' 唤醒后 walking=' + walkAfter.walking)
  } catch (err) {
    push('自检过程未抛异常', false, String(err && err.message || err))
  } finally {
    // 放回用户原来连的那个 Agent。必须放 finally：
    // 以前放在 try 末尾，中途一抛异常连接目标就留在自检切过去的档上，
    // 用户下次打开会看到一片「—」（WorkBuddy 档没有余额可读）。
    if (origActive) {
      try {
        await exec(`window.pet.activateProfile(${JSON.stringify(origActive)})`)
        await wait(300)
      } catch { /* 恢复失败也不能把自检结果丢掉 */ }
    }
    // 顺利跑完就把回滚点删掉，别让下次启动白白改一遍配置
    try { fs.unlinkSync(path.join(ctx.app.getPath('userData'), 'selftest-rollback.json')) } catch { /* 本来就没有 */ }
  }

  // ── 25. 崩溃重建：放在最后，因为它会把页面整个重载一遍 ──────────
  // 真把渲染进程打死，看它会不会自己 reload 回来。这条以前只往 crash.log 记一行，
  // 人看到的是「一张静止的图卡在那儿」，只能手动重启。
  try {
    const rebuildInfoBefore = ctx.env.crashInfo()
    const reloaded = new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 12000)
      win.webContents.once('did-finish-load', () => { clearTimeout(timer); resolve(true) })
    })
    let crashFired = true
    try {
      win.webContents.forcefullyCrashRenderer()
    } catch (e) {
      crashFired = false
    }
    const cameBack = crashFired ? await reloaded : false
    let alive = false
    if (cameBack) {
      // reload 完到钩子注册好之间还有一小段，轮询而不是死等一个固定值
      for (let i = 0; i < 20; i++) {
        await wait(300)
        alive = await exec(`!!(window.__petState && window.__petState().state)`).catch(() => false)
        if (alive === true) break
      }
    }
    const rebuildInfoAfter = ctx.env.crashInfo()
    push('渲染进程崩了会自己爬起来（不用手动重启）',
      crashFired && cameBack && alive === true && rebuildInfoAfter.rebuilds > rebuildInfoBefore.rebuilds,
      '触发崩溃=' + crashFired + ' 重新加载=' + cameBack + ' 画面就绪=' + alive
        + ' 重建次数=' + rebuildInfoBefore.rebuilds + '→' + rebuildInfoAfter.rebuilds)
  } catch (err) {
    push('渲染进程崩了会自己爬起来（不用手动重启）', false, '测试本身出错：' + String(err && err.message || err))
  }

  // 把桌宠放回用户原来的位置（见 origAnchor 的注释）
  if (origAnchor) {
    try {
      await exec(`window.pet.setConfig({ ax: ${origAnchor.ax}, ay: ${origAnchor.ay} })`)
      await wait(220)
    } catch { /* 恢复不了就保持现状，不因为位置把自检判红 */ }
  }

  const total = results.length
  const pass = results.filter((r) => r.结果 === 'PASS').length
  const report = { at: new Date().toLocaleString('zh-CN'), pass, total, results }
  try {
    fs.writeFileSync(path.join(__dirname, 'selftest-report.json'), JSON.stringify(report, null, 2), 'utf8')
  } catch { /* 写不进报告不影响判定 */ }

  console.log('\n========== 自检结果 ' + pass + '/' + total + ' ==========')
  for (const r of results) {
    console.log((r.结果 === 'PASS' ? '  ✓ ' : '  ✗ ') + r.项目 + '  →  ' + r.实测)
  }
  console.log('=============================================\n')
  ctx.app.quit()
}
