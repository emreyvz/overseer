// OVERSEER — Electron desktop shell: borderless fullscreen (brief §3 §4.1).
// Spawns the FastAPI bridge (which serves web/dist + API), then loads it same-origin.
// Packaged: on first launch it sets up the Python env (uv sync) + models, showing a splash.
const { app, BrowserWindow, globalShortcut, ipcMain } = require('electron')
const { spawn } = require('node:child_process')
const http = require('node:http')
const path = require('node:path')
const fs = require('node:fs')

const REPO_ROOT = path.join(__dirname, '..', '..')
const SERVER_URL = process.env.OVERSEER_SERVER_URL || 'http://127.0.0.1:8787'
const SPAWN = process.env.OVERSEER_NO_SERVER !== '1'

let win = null
let server = null
let spawnedByUs = false
let serverGone = false   // the server we started has exited
let quitting = false

// ---- startup screen language: the one chosen in the app, else the system's, else English ----
const TEXT = require('./splash-text.json')
const langFile = () => path.join(app.getPath('userData'), 'language.txt')
let lang = 'en'
function pickLanguage() {
  try {
    const saved = fs.readFileSync(langFile(), 'utf8').trim()
    if (Object.hasOwn(TEXT, saved)) return saved
  } catch (_) { /* nothing chosen yet */ }
  for (const l of [app.getLocale(), ...app.getPreferredSystemLanguages()]) {
    const short = String(l).slice(0, 2).toLowerCase()
    if (Object.hasOwn(TEXT, short)) return short
  }
  return 'en'
}
const t = (key, vars = {}) => (TEXT[lang][key] ?? TEXT.en[key]).replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m)

// ---- packaged backend (Python source + a uv binary ship as resources) --------------------
function packagedBackend() {
  const res = process.resourcesPath
  return {
    uv: path.join(res, 'bin', process.platform === 'win32' ? 'uv.exe' : 'uv'),
    src: path.join(res, 'backend'),
    run: path.join(app.getPath('userData'), 'app'),   // writable copy (data/models/.venv live here)
  }
}

function runOnce(cmd, args, opts) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, opts)
    p.on('close', (code) => resolve(code))
    p.on('error', (e) => { console.error('spawn error:', e.message); resolve(-1) })
  })
}

// Run a long step while ticking an elapsed-seconds counter onto the splash, so a multi-minute
// one-time download never looks frozen.
async function runWithHeartbeat(label, cmd, args, opts) {
  const t0 = Date.now()
  setStatus(label + '...')
  const iv = setInterval(() => setStatus(t('download', { label, s: Math.round((Date.now() - t0) / 1000) })), 3000)
  const code = await runOnce(cmd, args, opts)
  clearInterval(iv)
  return code
}

// Copy the backend to a writable dir, install deps (torch matched to this machine) and fetch
// models. Runs on the first launch AND on every app UPDATE, so a dependency/config fix actually
// applies and a venv left broken by an earlier failed setup self-heals (no manual reset needed).
// Async, with splash status updates. Throws on a hard failure so the shell shows an error.
async function firstRunSetup(b) {
  // OVERSEER_LANG picks the voice pack to fetch; the packs of other languages stay optional
  const env = { ...process.env, UV_PROJECT_ENVIRONMENT: path.join(b.run, '.venv'), OVERSEER_LANG: lang }
  const verFile = path.join(b.run, '.app-version')
  const current = app.getVersion()
  const prev = fs.existsSync(verFile) ? fs.readFileSync(verFile, 'utf8').trim() : ''
  if (prev === current) return   // this version is already set up
  setStatus(t('prepare'))
  fs.mkdirSync(b.run, { recursive: true })
  fs.cpSync(b.src, b.run, { recursive: true })   // (re)stage source; .venv/data/models live here too but are not in b.src, so preserved
  const syncCode = await runWithHeartbeat(t('runtime'), b.uv, ['sync'], { cwd: b.run, stdio: 'inherit', env })
  if (syncCode !== 0) throw new Error('uv sync, exit ' + syncCode)
  const modelsDone = path.join(b.run, '.models-ok')
  if (!fs.existsSync(modelsDone)) {
    // Models are best-effort: the app runs (at reduced accuracy) if some fail, so this must not block.
    await runWithHeartbeat(t('models'), b.uv, ['run', 'python', '-m', 'match.tools.export_models'], { cwd: b.run, stdio: 'inherit', env })
    fs.writeFileSync(modelsDone, new Date().toISOString())
  } else {
    await runWithHeartbeat(t('models'), b.uv, ['run', 'python', '-m', 'match.tools.export_models', '--only', 'voice'], { cwd: b.run, stdio: 'inherit', env })
  }
  fs.writeFileSync(verFile, current)
}

function startServer() {
  if (!SPAWN) return
  // The server watches this process and stops when it disappears, even after a crash. On macOS and
  // Linux it leads its own process group, so stopping it reaches everything it started.
  const watch = { OVERSEER_PARENT_PID: String(process.pid) }
  const detached = process.platform !== 'win32'
  if (app.isPackaged) {
    const b = packagedBackend()
    const env = { ...process.env, ...watch, UV_PROJECT_ENVIRONMENT: path.join(b.run, '.venv') }
    server = spawn(b.uv, ['run', 'python', '-m', 'server'], { cwd: b.run, stdio: 'inherit', env, detached })
  } else {
    server = spawn('uv run python -m server', { cwd: REPO_ROOT, shell: true, stdio: 'inherit', env: { ...process.env, ...watch }, detached })
  }
  spawnedByUs = true
  server.on('error', (e) => { serverGone = true; console.error('server spawn failed:', e.message) })
  server.on('exit', (code) => {
    serverGone = true
    if (code === 0 && !quitting) app.quit()   // it was asked to stop, so this window has nothing to show
  })
}

function askToStop() {
  return new Promise((resolve) => {
    const req = http.request(SERVER_URL + '/api/shutdown', { method: 'POST' }, (res) => { res.resume(); resolve(res.statusCode < 300) })
    req.on('error', () => resolve(false))
    req.setTimeout(8000, () => { req.destroy(); resolve(false) })
    req.end()
  })
}

async function until(test, ms) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await test()) return true
    await new Promise((r) => setTimeout(r, 150))
  }
  return false
}

// Ask first, so recordings and the database are closed properly; then make sure nothing is left.
// Killing only the process we spawned is not enough: Python runs below uv (and a shell).
async function stopServer() {
  if (!server || serverGone) return
  if (await askToStop() && await until(() => serverGone, 6000)) return
  if (serverGone || !server.pid) return
  if (process.platform === 'win32') await runOnce('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  else { try { process.kill(-server.pid, 'SIGKILL') } catch (_) { /* already gone */ } }
  await until(() => serverGone, 3000)
}

// ---- helpers -----------------------------------------------------------------------------
function ping(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => { res.destroy(); resolve(res.statusCode < 500) })
    req.on('error', () => resolve(false))
    req.setTimeout(1000, () => { req.destroy(); resolve(false) })
  })
}

async function waitForServer(url, tries = 430, onTick) {
  for (let i = 0; i < tries; i++) {
    if (await ping(url)) return true
    if (onTick && i > 0 && i % 14 === 0) onTick(Math.round((i * 700) / 1000))   // ~ every 10 s
    await new Promise((r) => setTimeout(r, 700))
  }
  return false
}

function setStatus(msg) {
  if (win && !win.isDestroyed()) {
    win.webContents.executeJavaScript(`window.setStatus && window.setStatus(${JSON.stringify(msg)})`).catch(() => {})
  }
}

function createWindow() {
  win = new BrowserWindow({
    fullscreen: true, frame: false, backgroundColor: '#05070a',
    autoHideMenuBar: true, show: false,
    webPreferences: {
      contextIsolation: true, nodeIntegration: false,
      devTools: false,              // no DevTools — professional, locked-down shell
      preload: path.join(__dirname, 'preload.cjs'),
    },
  })
  win.once('ready-to-show', () => win.show())
  win.on('closed', () => (win = null))
  win.webContents.on('context-menu', (e) => e.preventDefault())
}

function registerShortcuts() {
  globalShortcut.register('CommandOrControl+Q', () => app.quit())
  const reload = () => win && win.webContents.reloadIgnoringCache()
  globalShortcut.register('CommandOrControl+R', reload)
  globalShortcut.register('F5', reload)
}

// One installed app at a time: a second start brings the first window forward. (From source, the
// launcher replaces the running server instead, so updated code is always what starts.)
const second = app.isPackaged && !app.requestSingleInstanceLock()
if (second) app.quit()
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus() } })

app.whenReady().then(async () => {
  if (second) return
  lang = pickLanguage()
  createWindow()
  win.loadFile(path.join(__dirname, 'splash.html'), { query: { lang, status: t('starting'), hint: t('quit') } })   // show the splash immediately
  registerShortcuts()                                  // Ctrl+Q works even during setup

  let alreadyUp = await ping(SERVER_URL)               // from source: reuse an existing server if present
  if (alreadyUp && SPAWN && app.isPackaged && !process.env.OVERSEER_SERVER_URL) {
    // Left behind by an earlier version. It runs old code and locks the files an update replaces.
    if (await askToStop()) alreadyUp = !(await until(async () => !(await ping(SERVER_URL)), 8000))
  }
  if (!alreadyUp && SPAWN) {
    try {
      if (app.isPackaged) await firstRunSetup(packagedBackend())
      setStatus(t('server'))
      startServer()
    } catch (e) {
      // Hard setup failure: keep the splash and explain, rather than dropping to a blank screen.
      setStatus(t('failed', { error: e.message, dir: app.getPath('userData') }))
      return
    }
  }
  const up = alreadyUp || (SPAWN
    ? await waitForServer(SERVER_URL, 430, (s) => setStatus(t('waiting', { s })))
    : await ping(SERVER_URL))
  if (up) {
    win.loadURL(SERVER_URL)
  } else if (!SPAWN) {
    win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))   // dev / no-server mode only
  } else {
    // Do NOT load dist over file:// here: the SPA uses absolute asset paths and would render a
    // blank grey screen. Keep the splash up and tell the operator what to do.
    setStatus(t('timeout', { dir: app.getPath('userData') }))
  }
})

ipcMain.on('app-quit', () => app.quit())
ipcMain.on('language', (_e, l) => {
  if (typeof l !== 'string' || !Object.hasOwn(TEXT, l) || l === lang) return
  lang = l
  try { fs.writeFileSync(langFile(), l) } catch (_) { /* the startup screen keeps the old language */ }
})

app.on('window-all-closed', () => app.quit())
app.on('will-quit', (e) => {
  if (app.isReady()) globalShortcut.unregisterAll()
  if (!spawnedByUs || serverGone) return
  e.preventDefault()                       // the window is closed; leave only when the server has too
  if (quitting) return
  quitting = true
  stopServer().finally(() => { serverGone = true; app.quit() })
})
