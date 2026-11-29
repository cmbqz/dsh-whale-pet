/**
 * 渲染进程与主进程之间的安全桥。
 * 只暴露必要方法，不把 Node 能力直接交给页面。
 */
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('pet', {
  // 数据
  getData: () => ipcRenderer.invoke('data:get'),
  refreshData: () => ipcRenderer.invoke('data:refresh'),
  onData: (cb) => ipcRenderer.on('data:update', (_e, data) => cb(data)),

  // 配置
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (patch) => ipcRenderer.invoke('config:set', patch),
  // 情绪存档（关掉再打开还认得你）
  getMood: () => ipcRenderer.invoke('mood:get'),
  saveMood: (m) => ipcRenderer.invoke('mood:set', m),
  onConfig: (cb) => ipcRenderer.on('config:changed', (_e, cfg) => cb(cfg)),

  // 窗口行为
  setIgnoreMouse: (ignore) => ipcRenderer.send('window:set-ignore-mouse', ignore),
  setExpanded: (next) => ipcRenderer.send('window:set-expanded', next),
  dragStart: () => ipcRenderer.send('drag:start'),
  // 松手可以带速度：{vx, vy} 够快就真的把它扔出去（不传就用主进程自己量的）
  dragEnd: (v) => ipcRenderer.send('drag:end', v),
  dragBeat: () => ipcRenderer.send('drag:beat'),
  onDragCancel: (cb) => ipcRenderer.on('pet:drag-cancel', () => cb()),
  // 抛掷：fly（起飞）/ hit（触地）/ rest（滑停）
  onThrown: (cb) => ipcRenderer.on('pet:thrown', (_e, p) => cb(p || {})),
  // 菜单里的「抛一下」
  throwPet: (v) => ipcRenderer.send('pet:throw', v),
  onCollapse: (cb) => ipcRenderer.on('ui:collapse', () => cb()),
  // 把面板实际高度报给主进程，窗口跟着长，气泡永远不被裁
  setPanelHeight: (h) => ipcRenderer.send('ui:panel-height', h),
  // 尺寸对账：渲染层发现窗口和面板尺寸对不上时，请主进程按右下角锚点重设
  syncBounds: (p) => ipcRenderer.send('ui:sync-bounds', p),
  showMenu: () => ipcRenderer.send('ui:show-menu'),
  onOpenPanel: (cb) => ipcRenderer.on('ui:open-panel', () => cb()),
  onOpenChat: (cb) => ipcRenderer.on('ui:open-chat', () => cb()),
  // 显示器变了 / 刚从休眠醒来：主进程已经重排过窗口，渲染层要收回走姿、重置帧时钟
  onResume: (cb) => ipcRenderer.on('ui:resume', (_e, p) => cb(p || {})),
  // 又双击了一次图标（已经有一只了）：气泡上说一句，别让人以为是没反应
  onSayOnce: (cb) => ipcRenderer.on('ui:say-once', (_e, p) => cb(p || {})),
  // 「跟随的那只」：主宠换姿势时推给第二个窗口（它自己不长脑子，只跟着做）
  onMirror: (cb) => ipcRenderer.on('mirror:state', (_e, s) => cb(s)),
  mirrorPush: (s) => ipcRenderer.send('mirror:push', s),
  // 开关「跟随的那只」
  miniSet: (on) => ipcRenderer.invoke('mini:set', on),
  // 第二只自己的鼠标闸：光标压在它身上时关掉穿透，才摸得到它
  miniIgnore: (ignore) => ipcRenderer.send('mini:ignore', ignore),
  miniHold: (on) => ipcRenderer.send('mini:hold', on),
  // 右键菜单直接指挥：walk / stretch / prone / sleep / stand
  onDo: (cb) => ipcRenderer.on('ui:do', (_e, what) => cb(what)),
  onOpenSkins: (cb) => ipcRenderer.on('ui:open-skins', () => cb()),

  // 走动：让窗口本身在桌面底部移动（渲染层管不到窗口外面）
  walk: (dir, ms) => ipcRenderer.send('pet:walk', { dir, ms }),
  walkStop: () => ipcRenderer.send('pet:walk-stop'),
  onWalkEnd: (cb) => ipcRenderer.on('pet:walk-end', (_e, info) => cb(info)),
  // 全局光标位置（90ms 一次）：用来转身看着你
  onCursor: (cb) => ipcRenderer.on('pet:cursor', (_e, p) => cb(p)),
  // 键鼠静默秒数（5 秒一次）：用来判断「你还在不在电脑前」
  onIdle: (cb) => ipcRenderer.on('pet:idle', (_e, p) => cb(p)),

  // 皮套：列表 / 加载帧图 / 切换 / 打开目录 / 导入一张图
  skinList: () => ipcRenderer.invoke('skin:list'),
  skinLoad: (id) => ipcRenderer.invoke('skin:load', id),
  skinSet: (id) => ipcRenderer.invoke('skin:set', id),
  skinOpenFolder: () => ipcRenderer.send('skin:open-folder'),
  skinImport: () => ipcRenderer.invoke('skin:import'),

  // 唤起 Agent（传 profile id，不传就用当前那个）
  openAgent: (id) => ipcRenderer.send('agent:open', id),

  // Agent 列表：想连几个就几个
  saveProfile: (p) => ipcRenderer.invoke('profile:save', p),
  removeProfile: (id) => ipcRenderer.invoke('profile:remove', id),
  activateProfile: (id) => ipcRenderer.invoke('profile:activate', id),
  setProfileManual: (id, v) => ipcRenderer.invoke('profile:manual', id, v),
  pickExe: () => ipcRenderer.invoke('profile:pick-exe'),

  // DSH 设置（模型 / 推理档位）
  getDshSettings: () => ipcRenderer.invoke('dsh:get-settings'),
  setDshSettings: (patch) => ipcRenderer.invoke('dsh:set-settings', patch),
  restoreDsh: () => ipcRenderer.invoke('dsh:restore'),

  // 让它说话（会花钱，默认关）：一次调用一句话
  aiSay: (payload) => ipcRenderer.invoke('ai:say', payload),
  aiState: () => ipcRenderer.invoke('ai:state'),
  // 「试一下」：真发一次最小请求，当场告诉你通没通、多快、错在哪
  aiTest: () => ipcRenderer.invoke('ai:test'),
  // 跟它说句话：你打一句，它回一句（历史只在内存里）
  aiChat: (payload) => ipcRenderer.invoke('ai:chat', payload)
})
