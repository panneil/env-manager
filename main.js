'use strict'

const { app, BrowserWindow, ipcMain, dialog } = require('electron')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { execFile } = require('child_process')

const HOME = os.homedir()
// 用户常见的 shell 配置文件，环境变量读写都基于这些文件
const SHELL_FILES = ['.zshrc', '.zprofile', '.bashrc', '.bash_profile', '.profile']

// ---------- 通用工具 ----------

// 在「登录交互式 shell」里执行命令，这样能拿到用户真实的 PATH 和函数环境，
// 否则从 Finder 启动的 Electron 进程拿到的 PATH 是残缺的。
function runInLoginShell(command, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(
      '/bin/zsh',
      ['-lic', command],
      { timeout, maxBuffer: 1024 * 1024 * 16 },
      (err, stdout, stderr) => {
        resolve({ ok: !err, stdout: stdout || '', stderr: stderr || '', error: err ? String(err) : null })
      }
    )
  })
}

// 直接执行一个二进制（不经过 shell），用于运行已知路径的工具
function run(file, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 30000, maxBuffer: 1024 * 1024 * 32, ...opts }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: stdout || '', stderr: stderr || '', error: err ? String(err) : null })
    })
  })
}

function readFileSafe(p) {
  try {
    return fs.readFileSync(p, 'utf8')
  } catch {
    return null
  }
}

// ---------- 环境变量 ----------

const EXPORT_RE = /^\s*export\s+([A-Za-z_][A-Za-z0-9_]*)=(.*)$/

function stripQuotes(v) {
  v = v.trim()
  // 去掉行尾注释（仅当不在引号内时较难精确判断，这里只处理简单情况）
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1)
  }
  return v
}

function quoteValue(v) {
  // 总是用双引号包裹，转义内部的双引号与反引号、$ 保留（允许引用其它变量）
  return '"' + String(v).replace(/(["\\])/g, '\\$1') + '"'
}

// 解析单个 shell 文件里所有 export 定义
function parseExports(file) {
  const full = path.join(HOME, file)
  const content = readFileSafe(full)
  if (content === null) return []
  const out = []
  content.split('\n').forEach((line, idx) => {
    const m = line.match(EXPORT_RE)
    if (m) {
      out.push({
        file,
        key: m[1],
        value: stripQuotes(m[2]),
        raw: m[2].trim(),
        line: idx + 1,
        isPath: m[1] === 'PATH' || m[2].includes('$PATH'),
      })
    }
  })
  return out
}

async function envList() {
  // 1) 当前真实环境（来自登录 shell）
  const res = await runInLoginShell('env')
  const processEnv = {}
  res.stdout.split('\n').forEach((line) => {
    const i = line.indexOf('=')
    if (i > 0) processEnv[line.slice(0, i)] = line.slice(i + 1)
  })

  // 2) 配置文件里定义的 export
  const fileVars = []
  const files = []
  for (const f of SHELL_FILES) {
    const full = path.join(HOME, f)
    if (fs.existsSync(full)) {
      files.push(f)
      fileVars.push(...parseExports(f))
    }
  }

  // 3) PATH 拆分 + 校验每个目录是否存在
  const pathStr = processEnv.PATH || ''
  const pathDirs = pathStr
    .split(':')
    .filter(Boolean)
    .map((dir) => ({ dir, exists: fs.existsSync(dir) }))

  return { processEnv, fileVars, files, pathDirs }
}

function backup(full) {
  try {
    const bak = full + '.envmanager.bak'
    fs.copyFileSync(full, bak)
    return bak
  } catch {
    return null
  }
}

// 新增 / 修改一个 export 变量
function envSet({ file, key, value }) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
    return { ok: false, error: '变量名不合法' }
  }
  const full = path.join(HOME, file)
  let content = readFileSafe(full)
  if (content === null) content = ''
  backup(full)

  const lines = content.split('\n')
  const newLine = `export ${key}=${quoteValue(value)}`
  let replaced = false
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(EXPORT_RE)
    if (m && m[1] === key) {
      lines[i] = newLine
      replaced = true
      break
    }
  }
  if (!replaced) {
    if (lines.length && lines[lines.length - 1].trim() !== '') lines.push('')
    lines.push(`# added by Env Manager`)
    lines.push(newLine)
  }
  try {
    fs.writeFileSync(full, lines.join('\n'), 'utf8')
    return { ok: true, replaced }
  } catch (e) {
    return { ok: false, error: String(e) }
  }
}

function envDelete({ file, key }) {
  const full = path.join(HOME, file)
  let content = readFileSafe(full)
  if (content === null) return { ok: false, error: '文件不存在' }
  backup(full)
  const lines = content.split('\n').filter((line) => {
    const m = line.match(EXPORT_RE)
    return !(m && m[1] === key)
  })
  try {
    fs.writeFileSync(full, lines.join('\n'), 'utf8')
    return { ok: true }
  } catch (e) {
    return { ok: false, error: String(e) }
  }
}

// ---------- 运行环境（Python / Node / venv / conda）----------

async function detectPythons() {
  const found = new Map()
  const candidates = []

  // 官方 framework 安装
  const fwDir = '/Library/Frameworks/Python.framework/Versions'
  try {
    for (const v of fs.readdirSync(fwDir)) {
      candidates.push(path.join(fwDir, v, 'bin', 'python3'))
    }
  } catch {}

  // 常见路径
  candidates.push('/usr/bin/python3', '/usr/local/bin/python3', '/opt/homebrew/bin/python3')

  // PATH 里的 python3 / python
  const which = await runInLoginShell('which -a python3 python 2>/dev/null')
  which.stdout.split('\n').forEach((p) => p.trim() && candidates.push(p.trim()))

  for (const c of candidates) {
    if (!c || found.has(c)) continue
    if (!fs.existsSync(c)) continue
    const r = await run(c, ['--version'])
    const ver = (r.stdout + r.stderr).trim()
    if (ver) found.set(c, { path: c, version: ver })
  }
  return [...found.values()]
}

async function runtimeList() {
  const pythons = await detectPythons()

  const nodeRes = await runInLoginShell('node --version 2>/dev/null && which node')
  const nodeLines = nodeRes.stdout.trim().split('\n').filter(Boolean)
  const node = nodeLines.length
    ? { version: nodeLines[0], path: nodeLines[1] || '' }
    : null

  const condaRes = await runInLoginShell('conda --version 2>/dev/null')
  const conda = condaRes.stdout.trim() || null
  let condaEnvs = []
  if (conda) {
    const ce = await runInLoginShell('conda env list 2>/dev/null')
    condaEnvs = ce.stdout
      .split('\n')
      .filter((l) => l && !l.startsWith('#'))
      .map((l) => {
        const parts = l.split(/\s+/)
        return { name: parts[0], path: parts[parts.length - 1] }
      })
  }

  // 由本工具创建并记录的 venv
  const venvs = loadVenvRegistry().filter((v) => fs.existsSync(v.path))

  return { pythons, node, conda, condaEnvs, venvs }
}

const VENV_REGISTRY = path.join(app.getPath('userData'), 'venvs.json')
function loadVenvRegistry() {
  try {
    return JSON.parse(fs.readFileSync(VENV_REGISTRY, 'utf8'))
  } catch {
    return []
  }
}
function saveVenvRegistry(list) {
  try {
    fs.writeFileSync(VENV_REGISTRY, JSON.stringify(list, null, 2))
  } catch {}
}

async function createVenv({ python, dir, name }) {
  if (!python || !dir || !name) return { ok: false, error: '参数不完整' }
  const target = path.join(dir, name)
  if (fs.existsSync(target)) return { ok: false, error: '目标目录已存在' }
  const r = await run(python, ['-m', 'venv', target], { timeout: 120000 })
  if (!r.ok) return { ok: false, error: r.stderr || r.error }
  const list = loadVenvRegistry()
  list.push({ path: target, name, python, created: new Date().toISOString() })
  saveVenvRegistry(list)
  return { ok: true, path: target }
}

function deleteVenv({ path: target }) {
  try {
    if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true })
    saveVenvRegistry(loadVenvRegistry().filter((v) => v.path !== target))
    return { ok: true }
  } catch (e) {
    return { ok: false, error: String(e) }
  }
}

async function pipPackages({ python }) {
  const r = await run(python, ['-m', 'pip', 'list', '--format=json'], { timeout: 60000 })
  if (!r.ok) return { ok: false, error: r.stderr || r.error, packages: [] }
  try {
    return { ok: true, packages: JSON.parse(r.stdout) }
  } catch {
    return { ok: false, error: '无法解析 pip 输出', packages: [] }
  }
}

// 卸载某个 Python 包：python -m pip uninstall -y <name>
const PKG_NAME_RE = /^[A-Za-z0-9._+-]+$/
async function pipUninstall({ python, name }) {
  if (!python || !name) return { ok: false, error: '参数不完整' }
  if (!PKG_NAME_RE.test(name)) return { ok: false, error: '包名不合法' }
  const r = await run(python, ['-m', 'pip', 'uninstall', '-y', name], { timeout: 120000 })
  return { ok: r.ok, output: r.stdout + r.stderr, error: r.ok ? null : r.stderr || r.error }
}

// ---------- 软件与服务 ----------

async function brewInfo() {
  const check = await runInLoginShell('command -v brew')
  if (!check.stdout.trim()) return { installed: false }
  const list = await runInLoginShell('brew list --versions 2>/dev/null')
  const packages = list.stdout
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [name, ...ver] = l.split(/\s+/)
      return { name, version: ver.join(' ') }
    })
  const svc = await runInLoginShell('brew services list 2>/dev/null')
  const services = svc.stdout
    .split('\n')
    .slice(1) // 跳过表头
    .filter(Boolean)
    .map((l) => {
      const parts = l.split(/\s+/)
      return { name: parts[0], status: parts[1] || 'unknown' }
    })
  return { installed: true, packages, services }
}

async function brewService({ action, name }) {
  if (!['start', 'stop', 'restart'].includes(action)) return { ok: false, error: '非法操作' }
  const r = await runInLoginShell(`brew services ${action} ${name}`, 60000)
  return { ok: r.ok, output: r.stdout + r.stderr }
}

// 卸载 Homebrew 软件包：brew uninstall <name>
async function brewUninstall({ name }) {
  if (!name) return { ok: false, error: '缺少包名' }
  if (!PKG_NAME_RE.test(name) && !/^[A-Za-z0-9@._+\/-]+$/.test(name)) return { ok: false, error: '包名不合法' }
  const r = await runInLoginShell(`brew uninstall ${name}`, 120000)
  return { ok: r.ok, output: r.stdout + r.stderr, error: r.ok ? null : r.stderr || r.error }
}

async function processes() {
  // 按 CPU 排序的前 40 个进程
  const r = await run('/bin/ps', ['-axo', 'pid,%cpu,%mem,comm', '-r'])
  const lines = r.stdout.split('\n').filter(Boolean)
  lines.shift() // 表头
  const list = lines.slice(0, 40).map((l) => {
    const m = l.trim().match(/^(\d+)\s+([\d.]+)\s+([\d.]+)\s+(.*)$/)
    if (!m) return null
    return { pid: m[1], cpu: m[2], mem: m[3], command: m[4] }
  })
  return list.filter(Boolean)
}

function killProcess({ pid }) {
  try {
    process.kill(Number(pid), 'SIGTERM')
    return { ok: true }
  } catch (e) {
    return { ok: false, error: String(e) }
  }
}

// ---------- AI 管理（硅基流动 SiliconFlow）----------

const AI_CONFIG_PATH = path.join(app.getPath('userData'), 'ai-config.json')
const DEFAULT_AI_BASE = 'https://api.siliconflow.cn/v1'

function loadAiConfig() {
  try {
    return JSON.parse(fs.readFileSync(AI_CONFIG_PATH, 'utf8'))
  } catch {
    return { apiKey: '', base: DEFAULT_AI_BASE, chatModel: '' }
  }
}
function saveAiConfigFile(cfg) {
  try {
    fs.writeFileSync(AI_CONFIG_PATH, JSON.stringify(cfg, null, 2), { mode: 0o600 })
    return true
  } catch {
    return false
  }
}

function maskKey(k) {
  if (!k) return ''
  if (k.length <= 10) return '••••'
  return k.slice(0, 5) + '••••••' + k.slice(-4)
}

// 返回给渲染层的配置：绝不下发完整 key，只给掩码
function aiGetConfig() {
  const c = loadAiConfig()
  return {
    base: c.base || DEFAULT_AI_BASE,
    chatModel: c.chatModel || '',
    hasKey: !!c.apiKey,
    keyMasked: maskKey(c.apiKey),
  }
}

function aiSaveConfig({ apiKey, base, chatModel }) {
  const c = loadAiConfig()
  // apiKey 为 undefined 表示不改动；为空字符串表示清除
  if (apiKey !== undefined) c.apiKey = apiKey.trim()
  if (base !== undefined) c.base = base.trim() || DEFAULT_AI_BASE
  if (chatModel !== undefined) c.chatModel = chatModel
  const ok = saveAiConfigFile(c)
  return ok ? { ok: true, config: aiGetConfig() } : { ok: false, error: '写入配置失败' }
}

// 统一的 HTTP 调用，使用主进程内置 fetch（Node 自带），key 不经过渲染层
async function aiFetch(pathname, { method = 'GET', body } = {}) {
  const c = loadAiConfig()
  if (!c.apiKey) return { ok: false, error: '尚未配置 API Key' }
  const base = (c.base || DEFAULT_AI_BASE).replace(/\/+$/, '')
  const url = base + pathname
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 60000)
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${c.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    })
    clearTimeout(timer)
    const text = await res.text()
    let data
    try {
      data = JSON.parse(text)
    } catch {
      data = text
    }
    if (!res.ok) {
      const msg = (data && (data.message || data.error)) || `HTTP ${res.status}`
      return { ok: false, error: typeof msg === 'string' ? msg : JSON.stringify(msg), status: res.status }
    }
    return { ok: true, data }
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? '请求超时' : String(e) }
  }
}

// 账户信息 / 余额
async function aiUserInfo() {
  const r = await aiFetch('/user/info')
  if (!r.ok) return r
  // 硅基流动返回 { code, status, data: {...} }
  const d = (r.data && r.data.data) || r.data
  return { ok: true, data: d }
}

// 模型列表
async function aiModels(type) {
  const q = type ? `?type=${encodeURIComponent(type)}` : ''
  const r = await aiFetch('/models' + q)
  if (!r.ok) return r
  const list = (r.data && r.data.data) || []
  return { ok: true, models: list.map((m) => (typeof m === 'string' ? { id: m } : m)) }
}

// 快速对话测试
async function aiChat({ model, prompt }) {
  if (!model) return { ok: false, error: '请先选择对话模型' }
  if (!prompt) return { ok: false, error: '请输入内容' }
  const r = await aiFetch('/chat/completions', {
    method: 'POST',
    body: { model, messages: [{ role: 'user', content: prompt }], stream: false },
  })
  if (!r.ok) return r
  const choice = r.data && r.data.choices && r.data.choices[0]
  const reply = choice && choice.message ? choice.message.content : ''
  const usage = r.data && r.data.usage
  return { ok: true, reply, usage }
}

// ---------- IPC 注册 ----------

function registerIpc() {
  ipcMain.handle('env:list', () => envList())
  ipcMain.handle('env:set', (_e, args) => envSet(args))
  ipcMain.handle('env:delete', (_e, args) => envDelete(args))

  ipcMain.handle('runtime:list', () => runtimeList())
  ipcMain.handle('runtime:packages', (_e, args) => pipPackages(args))
  ipcMain.handle('runtime:createVenv', (_e, args) => createVenv(args))
  ipcMain.handle('runtime:deleteVenv', (_e, args) => deleteVenv(args))
  ipcMain.handle('runtime:uninstallPackage', (_e, args) => pipUninstall(args))

  ipcMain.handle('sw:brew', () => brewInfo())
  ipcMain.handle('sw:service', (_e, args) => brewService(args))
  ipcMain.handle('sw:uninstall', (_e, args) => brewUninstall(args))
  ipcMain.handle('sw:processes', () => processes())
  ipcMain.handle('sw:kill', (_e, args) => killProcess(args))

  ipcMain.handle('ai:getConfig', () => aiGetConfig())
  ipcMain.handle('ai:saveConfig', (_e, args) => aiSaveConfig(args))
  ipcMain.handle('ai:userInfo', () => aiUserInfo())
  ipcMain.handle('ai:models', (_e, type) => aiModels(type))
  ipcMain.handle('ai:chat', (_e, args) => aiChat(args))

  ipcMain.handle('dialog:pickDir', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })
}

// ---------- 窗口 ----------

function createWindow() {
  const win = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 820,
    minHeight: 560,
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  win.loadFile('index.html')
}

app.whenReady().then(() => {
  registerIpc()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
