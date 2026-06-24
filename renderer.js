'use strict'

const $ = (sel) => document.querySelector(sel)
const $$ = (sel) => [...document.querySelectorAll(sel)]
const esc = (s) =>
  String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

function toast(msg, isErr = false) {
  const t = $('#toast')
  t.textContent = msg
  t.className = 'toast show' + (isErr ? ' err' : '')
  setTimeout(() => (t.className = 'toast'), 2200)
}

// ---------- 通用弹窗 ----------
function modal({ title, bodyHtml, onOk, okText = '确定' }) {
  $('#modal-title').textContent = title
  $('#modal-body').innerHTML = bodyHtml
  $('#modal-ok').textContent = okText
  $('#modal').classList.remove('hidden')
  const close = () => $('#modal').classList.add('hidden')
  $('#modal-cancel').onclick = close
  $('#modal-ok').onclick = async () => {
    const ok = await onOk()
    if (ok !== false) close()
  }
}

async function confirmDialog(title, message) {
  return new Promise((resolve) => {
    modal({
      title,
      bodyHtml: `<p style="color:var(--muted);line-height:1.6">${esc(message)}</p>`,
      okText: '确定',
      onOk: () => {
        resolve(true)
        return true
      },
    })
    $('#modal-cancel').onclick = () => {
      $('#modal').classList.add('hidden')
      resolve(false)
    }
  })
}

// ---------- 标签切换 ----------
$$('.tab').forEach((tab) =>
  tab.addEventListener('click', () => {
    $$('.tab').forEach((t) => t.classList.remove('active'))
    $$('.panel').forEach((p) => p.classList.remove('active'))
    tab.classList.add('active')
    $('#tab-' + tab.dataset.tab).classList.add('active')
    if (tab.dataset.tab === 'runtime') loadRuntime()
    if (tab.dataset.tab === 'sw') loadSoftware()
    if (tab.dataset.tab === 'ai') loadAi()
  })
)

// =================== 环境变量 ===================

let envCache = null

async function loadEnv() {
  $('#env-file-vars').innerHTML = '<div class="empty">读取中…</div>'
  const data = await window.api.env.list()
  envCache = data
  renderPath(data.pathDirs)
  renderFileVars(data.fileVars)
  renderProcessEnv(data.processEnv)
}

function renderPath(dirs) {
  $('#path-list').innerHTML =
    dirs.map((d) => `<span class="chip ${d.exists ? 'ok' : 'bad'}">${esc(d.dir)}</span>`).join('') ||
    '<div class="empty">无</div>'
}

function renderFileVars(vars) {
  const q = $('#env-search').value.trim().toLowerCase()
  const filtered = q ? vars.filter((v) => v.key.toLowerCase().includes(q)) : vars
  if (!filtered.length) {
    $('#env-file-vars').innerHTML = '<div class="empty">没有匹配的变量</div>'
    return
  }
  let html = '<div class="row env head"><div>变量名</div><div>值</div><div>来源文件</div><div>操作</div></div>'
  html += filtered
    .map(
      (v, i) => `
    <div class="row env">
      <div class="key">${esc(v.key)}${v.isPath ? ' 🛣️' : ''}</div>
      <div class="val">${esc(v.value)}</div>
      <div class="src">~/${esc(v.file)}</div>
      <div>
        <button class="btn sm" data-edit="${i}">编辑</button>
        <button class="btn sm danger" data-del="${i}">删</button>
      </div>
    </div>`
    )
    .join('')
  const el = $('#env-file-vars')
  el.innerHTML = html
  el.querySelectorAll('[data-edit]').forEach((b) =>
    (b.onclick = () => editEnvVar(filtered[+b.dataset.edit]))
  )
  el.querySelectorAll('[data-del]').forEach((b) =>
    (b.onclick = () => deleteEnvVar(filtered[+b.dataset.del]))
  )
}

function renderProcessEnv(env) {
  const q = $('#env-search').value.trim().toLowerCase()
  const keys = Object.keys(env)
    .filter((k) => (q ? k.toLowerCase().includes(q) : true))
    .sort()
  $('#env-process').innerHTML =
    keys
      .map((k) => `<div class="row env"><div class="key">${esc(k)}</div><div class="val">${esc(env[k])}</div><div></div><div></div></div>`)
      .join('') || '<div class="empty">无</div>'
}

function fileOptions(selected) {
  const files = (envCache && envCache.files) || ['.zshrc']
  if (!files.includes('.zshrc')) files.unshift('.zshrc')
  return files.map((f) => `<option value="${f}" ${f === selected ? 'selected' : ''}>~/${f}</option>`).join('')
}

function editEnvVar(v) {
  modal({
    title: '编辑环境变量',
    bodyHtml: `
      <label>变量名</label>
      <input id="m-key" value="${esc(v.key)}" disabled />
      <label>值</label>
      <input id="m-val" value="${esc(v.value)}" />
      <label>写入文件</label>
      <select id="m-file">${fileOptions(v.file)}</select>`,
    onOk: async () => {
      const r = await window.api.env.set({ file: $('#m-file').value, key: v.key, value: $('#m-val').value })
      if (r.ok) {
        toast('已保存，新开终端生效')
        loadEnv()
      } else toast(r.error || '保存失败', true)
      return r.ok
    },
  })
}

function addEnvVar() {
  modal({
    title: '新增环境变量',
    bodyHtml: `
      <label>变量名</label>
      <input id="m-key" placeholder="例如 MY_TOKEN" />
      <label>值</label>
      <input id="m-val" placeholder="值" />
      <label>写入文件</label>
      <select id="m-file">${fileOptions('.zshrc')}</select>`,
    onOk: async () => {
      const key = $('#m-key').value.trim()
      if (!key) {
        toast('变量名不能为空', true)
        return false
      }
      const r = await window.api.env.set({ file: $('#m-file').value, key, value: $('#m-val').value })
      if (r.ok) {
        toast('已新增，新开终端生效')
        loadEnv()
      } else toast(r.error || '失败', true)
      return r.ok
    },
  })
}

async function deleteEnvVar(v) {
  const ok = await confirmDialog('删除变量', `确定从 ~/${v.file} 删除 ${v.key} 吗？文件会自动备份为 .envmanager.bak`)
  if (!ok) return
  const r = await window.api.env.delete({ file: v.file, key: v.key })
  if (r.ok) {
    toast('已删除')
    loadEnv()
  } else toast(r.error || '失败', true)
}

$('#env-refresh').onclick = loadEnv
$('#env-add').onclick = addEnvVar
$('#env-search').oninput = () => {
  if (envCache) {
    renderFileVars(envCache.fileVars)
    renderProcessEnv(envCache.processEnv)
  }
}

// =================== 运行环境 ===================

let runtimeCache = null

async function loadRuntime() {
  $('#rt-pythons').innerHTML = '<div class="empty">检测中…</div>'
  const d = await window.api.runtime.list()
  runtimeCache = d

  $('#rt-pythons').innerHTML =
    d.pythons
      .map(
        (p) => `<div class="card"><div class="grow"><div class="title">${esc(p.version)}</div><div class="sub">${esc(p.path)}</div></div>
          <button class="btn sm" data-pkg="${esc(p.path)}">查看包</button></div>`
      )
      .join('') || '<div class="empty">未发现 Python</div>'
  $('#rt-pythons')
    .querySelectorAll('[data-pkg]')
    .forEach((b) => (b.onclick = () => showPackages(b.dataset.pkg)))

  $('#rt-node').innerHTML = d.node
    ? `<div class="card"><div class="grow"><div class="title">Node ${esc(d.node.version)}</div><div class="sub">${esc(d.node.path)}</div></div></div>`
    : '<div class="empty">未发现 Node.js</div>'

  $('#rt-conda').innerHTML = d.conda
    ? d.condaEnvs
        .map(
          (e) => `<div class="card"><div class="grow"><div class="title">${esc(e.name || '(base)')}</div><div class="sub">${esc(e.path)}</div></div></div>`
        )
        .join('') || `<div class="empty">${esc(d.conda)}，无环境</div>`
    : '<div class="empty">未安装 Conda</div>'

  renderVenvs(d.venvs)
}

function renderVenvs(venvs) {
  $('#rt-venvs').innerHTML = venvs.length
    ? venvs
        .map(
          (v) => `<div class="card"><div class="grow"><div class="title">${esc(v.name)}</div><div class="sub">${esc(v.path)}</div></div>
          <button class="btn sm" data-vpkg="${esc(v.path)}/bin/python">查看包</button>
          <button class="btn sm danger" data-vdel="${esc(v.path)}">删除</button></div>`
        )
        .join('')
    : '<div class="empty">还没有用本工具创建的 venv</div>'
  $('#rt-venvs')
    .querySelectorAll('[data-vpkg]')
    .forEach((b) => (b.onclick = () => showPackages(b.dataset.vpkg)))
  $('#rt-venvs')
    .querySelectorAll('[data-vdel]')
    .forEach((b) => (b.onclick = () => removeVenv(b.dataset.vdel)))
}

async function showPackages(python) {
  modal({
    title: '已安装的包',
    bodyHtml: '<div class="empty">读取中…</div>',
    okText: '关闭',
    onOk: () => true,
  })
  $('#modal-cancel').style.display = 'none'
  await renderPackageList(python)
  $('#modal-cancel').style.display = ''
}

async function renderPackageList(python) {
  $('#modal-body').innerHTML = `<div style="color:var(--muted);font-size:12px;margin-bottom:8px">${esc(python)}</div><div class="empty">读取中…</div>`
  const r = await window.api.runtime.packages({ python })
  const body = r.ok
    ? `<div style="max-height:50vh;overflow:auto" id="pkg-list">${
        r.packages
          .map(
            (p) => `<div class="row pkg"><div class="key">${esc(p.name)}</div><div class="val">${esc(p.version)}</div>
            <div><button class="btn sm danger" data-pipdel="${esc(p.name)}">卸载</button></div></div>`
          )
          .join('') || '<div class="empty">无</div>'
      }</div>`
    : `<div class="empty">${esc(r.error || '读取失败')}</div>`
  $('#modal-body').innerHTML = `<div style="color:var(--muted);font-size:12px;margin-bottom:8px">${esc(python)}</div>${body}`
  $('#modal-body')
    .querySelectorAll('[data-pipdel]')
    .forEach((b) => {
      b.onclick = async () => {
        const name = b.dataset.pipdel
        const ok = await confirmDialog('卸载 Python 包', `确定执行 pip uninstall ${name} 吗？\n解释器：${python}`)
        if (!ok) return
        // confirmDialog 复用了同一个弹窗，确认后需重新打开包列表弹窗
        modal({ title: '已安装的包', bodyHtml: '<div class="empty">卸载中…</div>', okText: '关闭', onOk: () => true })
        $('#modal-cancel').style.display = 'none'
        const r = await window.api.runtime.uninstallPackage({ python, name })
        toast(r.ok ? `已卸载 ${name}` : r.error || '卸载失败', !r.ok)
        await renderPackageList(python)
        $('#modal-cancel').style.display = ''
      }
    })
}

function venvCreateDialog() {
  const pys = (runtimeCache && runtimeCache.pythons) || []
  if (!pys.length) {
    toast('未检测到 Python', true)
    return
  }
  modal({
    title: '创建虚拟环境',
    bodyHtml: `
      <label>选择 Python</label>
      <select id="v-py">${pys.map((p) => `<option value="${esc(p.path)}">${esc(p.version)} — ${esc(p.path)}</option>`).join('')}</select>
      <label>父目录</label>
      <div class="row-inline"><input id="v-dir" placeholder="点右侧选择目录" readonly /><button class="btn" id="v-pick">浏览</button></div>
      <label>环境名称（文件夹名）</label>
      <input id="v-name" placeholder="例如 myenv" />`,
    okText: '创建',
    onOk: async () => {
      const python = $('#v-py').value
      const dir = $('#v-dir').value.trim()
      const name = $('#v-name').value.trim()
      if (!dir || !name) {
        toast('请选择目录并填写名称', true)
        return false
      }
      toast('创建中…')
      const r = await window.api.runtime.createVenv({ python, dir, name })
      if (r.ok) {
        toast('venv 已创建')
        loadRuntime()
      } else toast(r.error || '创建失败', true)
      return r.ok
    },
  })
  $('#v-pick').onclick = async () => {
    const p = await window.api.pickDir()
    if (p) $('#v-dir').value = p
  }
}

async function removeVenv(path) {
  const ok = await confirmDialog('删除 venv', `将永久删除目录：\n${path}\n确定吗？`)
  if (!ok) return
  const r = await window.api.runtime.deleteVenv({ path })
  if (r.ok) {
    toast('已删除')
    loadRuntime()
  } else toast(r.error || '失败', true)
}

$('#rt-refresh').onclick = loadRuntime
$('#venv-create').onclick = venvCreateDialog

// =================== 软件与服务 ===================

async function loadSoftware() {
  $('#sw-brew').innerHTML = '<div class="empty">读取中…</div>'
  $('#sw-services').innerHTML = ''
  const brew = await window.api.sw.brew()

  if (!brew.installed) {
    $('#sw-brew').innerHTML = '<div class="empty">未安装 Homebrew（前往 brew.sh 安装后可在此管理软件包与服务）</div>'
    $('#sw-services').innerHTML = '<div class="empty">需要 Homebrew</div>'
  } else {
    $('#sw-brew').innerHTML = brew.packages.length
      ? '<div class="row brew head"><div>软件包</div><div>版本</div><div>操作</div></div>' +
        brew.packages
          .map(
            (p) => `<div class="row brew"><div class="key">${esc(p.name)}</div><div class="val">${esc(p.version)}</div>
            <div><button class="btn sm danger" data-uninstall="${esc(p.name)}">卸载</button></div></div>`
          )
          .join('')
      : '<div class="empty">无</div>'
    $('#sw-brew')
      .querySelectorAll('[data-uninstall]')
      .forEach((b) => {
        b.onclick = async () => {
          const name = b.dataset.uninstall
          const ok = await confirmDialog('卸载软件包', `确定执行 brew uninstall ${name} 吗？`)
          if (!ok) return
          toast(`卸载 ${name}…`)
          const r = await window.api.sw.uninstall({ name })
          toast(r.ok ? `已卸载 ${name}` : r.error || '卸载失败', !r.ok)
          loadSoftware()
        }
      })

    $('#sw-services').innerHTML = brew.services.length
      ? '<div class="row svc head"><div>服务</div><div>状态</div><div>操作</div></div>' +
        brew.services
          .map((s) => {
            const cls = s.status === 'started' ? 'status-on' : s.status === 'error' ? 'status-err' : 'status-off'
            return `<div class="row svc"><div class="key">${esc(s.name)}</div><div class="${cls}">${esc(s.status)}</div>
              <div>
                <button class="btn sm" data-svc-start="${esc(s.name)}">启动</button>
                <button class="btn sm" data-svc-stop="${esc(s.name)}">停止</button>
                <button class="btn sm" data-svc-restart="${esc(s.name)}">重启</button>
              </div></div>`
          })
          .join('')
      : '<div class="empty">无服务</div>'
    bindServiceButtons()
  }

  loadProcesses()
}

function bindServiceButtons() {
  const map = [
    ['data-svc-start', 'start'],
    ['data-svc-stop', 'stop'],
    ['data-svc-restart', 'restart'],
  ]
  map.forEach(([attr, action]) =>
    $('#sw-services')
      .querySelectorAll(`[${attr}]`)
      .forEach((b) => {
        b.onclick = async () => {
          toast(`${action}…`)
          const r = await window.api.sw.service({ action, name: b.getAttribute(attr) })
          toast(r.ok ? '已执行' : '失败', !r.ok)
          loadSoftware()
        }
      })
  )
}

async function loadProcesses() {
  $('#sw-procs').innerHTML = '<div class="empty">读取中…</div>'
  const list = await window.api.sw.processes()
  $('#sw-procs').innerHTML =
    '<div class="row proc head"><div>PID</div><div>CPU%</div><div>内存%</div><div>命令</div><div>操作</div></div>' +
    list
      .map(
        (p) => `<div class="row proc"><div class="val">${esc(p.pid)}</div><div class="val">${esc(p.cpu)}</div><div class="val">${esc(p.mem)}</div>
        <div class="val">${esc(p.command)}</div>
        <div><button class="btn sm danger" data-kill="${esc(p.pid)}" data-name="${esc(p.command)}">结束</button></div></div>`
      )
      .join('')
  $('#sw-procs')
    .querySelectorAll('[data-kill]')
    .forEach((b) => {
      b.onclick = async () => {
        const ok = await confirmDialog('结束进程', `确定向 PID ${b.dataset.kill}（${b.dataset.name}）发送终止信号吗？`)
        if (!ok) return
        const r = await window.api.sw.kill({ pid: b.dataset.kill })
        toast(r.ok ? '已发送' : r.error || '失败', !r.ok)
        loadProcesses()
      }
    })
}

$('#sw-refresh').onclick = loadSoftware

// =================== AI 管理（硅基流动）===================

let aiModelsCache = []
let aiConfigCache = null

async function loadAi() {
  const cfg = await window.api.ai.getConfig()
  aiConfigCache = cfg
  $('#ai-base').value = cfg.base || ''
  $('#ai-key').value = ''
  $('#ai-key').placeholder = cfg.hasKey ? `已保存：${cfg.keyMasked}` : 'sk-...'
  $('#ai-key-status').textContent = cfg.hasKey ? `当前 Key：${cfg.keyMasked}` : '未配置 API Key'
  syncDefaultModelSelect()
}

function syncDefaultModelSelect() {
  const sel = $('#ai-default-model')
  const current = aiConfigCache ? aiConfigCache.chatModel : ''
  const opts = ['<option value="">（未设置）</option>']
  const ids = aiModelsCache.map((m) => m.id)
  if (current && !ids.includes(current)) opts.push(`<option value="${esc(current)}">${esc(current)}</option>`)
  ids.forEach((id) => opts.push(`<option value="${esc(id)}">${esc(id)}</option>`))
  sel.innerHTML = opts.join('')
  sel.value = current || ''
}

$('#ai-save').onclick = async () => {
  const apiKey = $('#ai-key').value.trim()
  const base = $('#ai-base').value.trim()
  const payload = { base }
  if (apiKey) payload.apiKey = apiKey // 留空则不改动已存的 key
  const r = await window.api.ai.saveConfig(payload)
  if (r.ok) {
    aiConfigCache = r.config
    toast('已保存')
    loadAi()
  } else toast(r.error || '保存失败', true)
}

$('#ai-test').onclick = async () => {
  // 若输入框有新 key，先存
  const apiKey = $('#ai-key').value.trim()
  if (apiKey) await window.api.ai.saveConfig({ apiKey, base: $('#ai-base').value.trim() })
  $('#ai-account').innerHTML = '<div class="empty">连接中…</div>'
  const r = await window.api.ai.userInfo()
  if (!r.ok) {
    $('#ai-account').innerHTML = `<div class="empty">连接失败：${esc(r.error)}</div>`
    toast('连接失败', true)
    return
  }
  const d = r.data || {}
  const name = d.name || d.email || d.id || '账户'
  const balance = d.totalBalance != null ? d.totalBalance : d.balance
  $('#ai-account').innerHTML = `<div class="card"><div class="grow">
      <div class="title">${esc(name)}</div>
      <div class="sub">${esc(d.email || d.id || '')}</div>
      <div class="balance" style="margin-top:8px">余额 ￥${esc(balance != null ? balance : '—')}</div>
      ${d.chargeBalance != null ? `<div class="sub">充值余额 ￥${esc(d.chargeBalance)} · 赠送 ￥${esc(d.balance)}</div>` : ''}
    </div></div>`
  toast('连接成功')
  loadAi()
}

$('#ai-save-model').onclick = async () => {
  const model = $('#ai-default-model').value
  const r = await window.api.ai.saveConfig({ chatModel: model })
  if (r.ok) {
    aiConfigCache = r.config
    toast(model ? `默认模型：${model}` : '已清除默认模型')
  } else toast('保存失败', true)
}

$('#ai-load-models').onclick = loadAiModels
async function loadAiModels() {
  $('#ai-models').innerHTML = '<div class="empty">加载中…</div>'
  const r = await window.api.ai.models()
  if (!r.ok) {
    $('#ai-models').innerHTML = `<div class="empty">加载失败：${esc(r.error)}</div>`
    return
  }
  aiModelsCache = r.models
  renderAiModels()
  syncDefaultModelSelect()
  toast(`共 ${r.models.length} 个模型`)
}

function renderAiModels() {
  const q = $('#ai-model-search').value.trim().toLowerCase()
  const list = q ? aiModelsCache.filter((m) => m.id.toLowerCase().includes(q)) : aiModelsCache
  if (!list.length) {
    $('#ai-models').innerHTML = '<div class="empty">无模型，点上方「加载模型列表」</div>'
    return
  }
  $('#ai-models').innerHTML =
    '<div class="row model head"><div>模型 ID</div><div>操作</div></div>' +
    list
      .map(
        (m) => `<div class="row model"><div class="key">${esc(m.id)}</div>
        <div><button class="btn sm" data-setdefault="${esc(m.id)}">设为默认</button></div></div>`
      )
      .join('')
  $('#ai-models')
    .querySelectorAll('[data-setdefault]')
    .forEach((b) => {
      b.onclick = async () => {
        const r = await window.api.ai.saveConfig({ chatModel: b.dataset.setdefault })
        if (r.ok) {
          aiConfigCache = r.config
          syncDefaultModelSelect()
          toast(`默认模型：${b.dataset.setdefault}`)
        }
      }
    })
}
$('#ai-model-search').oninput = renderAiModels

async function sendChat() {
  const prompt = $('#ai-prompt').value.trim()
  if (!prompt) return
  const model = $('#ai-default-model').value
  if (!model) {
    toast('请先选择/设置对话模型', true)
    return
  }
  const reply = $('#ai-reply')
  reply.className = 'ai-reply show'
  reply.textContent = '思考中…'
  const r = await window.api.ai.chat({ model, prompt })
  if (r.ok) {
    reply.textContent = r.reply || '(空回复)'
    if (r.usage) reply.textContent += `\n\n— tokens: ${r.usage.total_tokens || '?'}`
  } else {
    reply.textContent = '出错：' + (r.error || '未知错误')
  }
}
$('#ai-send').onclick = sendChat
$('#ai-prompt').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') sendChat()
})

// ---------- 初始化 ----------
loadEnv()
