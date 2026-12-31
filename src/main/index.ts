import { copyFileSync, existsSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'

import { app, BrowserWindow, net, powerSaveBlocker, safeStorage, screen } from 'electron'

import type { AppStatus, ChatState, ClaudeStatus, DataTopic, RunState } from '../shared/types'
import { ChromeController } from './browser/chrome'
import { ChatService } from './chat/service'
import { Awake, BEAT_MS } from './awake'
import type { Bounds } from './browser/chrome'
import { checkClaude } from './claude'
import { Store } from './db/store'
import { Flows } from './flows'
import { Internet } from './internet'
import { registerIpc } from './ipc'
import { writePdf } from './pdf'
import { ReplySender } from './replies'
import { Routine } from './routine'
import { RunEngine } from './runs/engine'
import { Vault } from './vault'
import { isLidShut, Wake, wakeScreen } from './wake'

// One data folder for the app from the repository and the packaged app alike,
// whatever name each runs under. Dream Job was first called Job App: its folder moves
// to the new name once, on the first start after the rename, sign-ins and all.
const dataFolder = join(app.getPath('appData'), 'dream-job')
const oldDataFolder = join(app.getPath('appData'), 'job-app')
if (!existsSync(dataFolder) && existsSync(oldDataFolder)) renameSync(oldDataFolder, dataFolder)
app.setPath('userData', dataFolder)

// One copy at a time, from the repository or packaged: two would share the
// tracker and Chrome, and each would start the daily routine.
if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}
app.on('second-instance', () => showWindow())

/** Everything the app keeps lives in its own folder on this Mac, outside any repository. */
const dataDir = app.getPath('userData')
const dbPath = join(dataDir, 'job.db')
const resumePath = join(dataDir, 'resume.pdf')
const chromeProfileDir = join(dataDir, 'chrome-profile')

const WINDOW = { width: 1200, height: 860 }
const GAP = 8

let win: BrowserWindow | null = null
let claude: ClaudeStatus = { state: 'checking', message: 'Checking Claude Code...', path: null, version: null, account: null, models: [] }
let checking: Promise<void> | null = null

/**
 * When run from the repository with no data of its own yet, the app starts
 * from the rows the developer keeps in `data/job.db`. A packaged app starts empty.
 */
function seedFromRepository(): void {
  mkdirSync(dataDir, { recursive: true })
  const seed = join(app.getAppPath(), 'data', 'job.db')
  if (!app.isPackaged && !existsSync(dbPath) && existsSync(seed)) copyFileSync(seed, dbPath)
}

seedFromRepository()
const store = Store.open(dbPath)
store.runs.closeAbandoned()

function status(): AppStatus {
  return { claude, browser: chrome.current(), run: engine.current(), routine: routine.current(), isOffline: internet.isOff }
}

function pushStatus(): void {
  win?.webContents.send('push:status', status())
}

function pushData(topics: DataTopic[]): void {
  win?.webContents.send('push:data', topics)
}

/** Chrome opens to the right of the app's window, filling the rest of that screen. */
function chromeBounds(): Bounds {
  const panel = win?.getBounds() ?? { x: 0, y: 0, ...WINDOW }
  const area = screen.getDisplayMatching(panel).workArea
  const x = panel.x + panel.width + GAP
  const width = area.x + area.width - x
  return width >= 700
    ? { x, y: panel.y, width, height: panel.height }
    : { x: area.x + Math.round(area.width * 0.35), y: area.y, width: Math.round(area.width * 0.65), height: area.height }
}

// Each time Chrome opens or closes, the screens read the sign-ins again.
let chromeMode = 'closed'
const chrome = new ChromeController(chromeProfileDir, state => {
  pushStatus()
  if (state.mode !== chromeMode) {
    chromeMode = state.mode
    pushData(['sites'])
  }
})

async function openChrome(mode: 'signin' | 'controlled', url?: string): Promise<void> {
  if (chrome.current().mode === mode) {
    // Chrome may be running with its last tab closed: it gets one to work in.
    if (mode === 'controlled') await chrome.ensureTab()
    return chrome.bringToFront()
  }
  if (chrome.current().mode !== 'closed') {
    throw new Error(
      mode === 'controlled'
        ? 'Chrome is open for signing in. Close that Chrome window (Cmd+Q), then try again.'
        : 'Chrome is open under the app\'s control. Close it first, then open it to sign in.',
    )
  }
  await chrome.open(mode, chromeBounds(), url)
  if (mode === 'controlled') await chrome.ready()
}

/** Passwords of accounts the app makes are locked with a key macOS keeps in the user's keychain. */
const vault = new Vault(store.accounts, {
  isReady: () => safeStorage.isEncryptionAvailable(),
  lock: text => safeStorage.encryptString(text).toString('base64'),
  open: locked => safeStorage.decryptString(Buffer.from(locked, 'base64')),
})

/** Looked for through the computer's own network settings, as Chrome does. */
const internet = new Internet({
  reach: (url, signal) => net.fetch(url, { method: 'HEAD', credentials: 'omit', cache: 'no-store', signal }),
  onChange: () => {
    stayAwake()
    pushStatus()
  },
})

const awake = new Awake({ onWake: () => void holdForRoutine(true) })
const wake = new Wake()

const engine = new RunEngine({
  store,
  internet,
  awake,
  vault,
  writePdf: (name, title, text) => writePdf(join(dataDir, 'attach'), name, title, text),
  chrome,
  resumePath,
  cwd: dataDir,
  ensureChrome: async () => {
    if (!chrome.isControlled()) await openChrome('controlled')
  },
  onState: (_state: RunState | null) => pushStatus(),
  onData: topics => pushData(topics),
  onAttention: () => showWindow(),
})
const flows = new Flows(engine, store, resumePath)
const replies = new ReplySender({
  store,
  chrome,
  resumePath,
  ensureChrome: async () => {
    if (!chrome.isControlled()) await openChrome('controlled')
  },
  onData: topics => pushData(topics),
})

let isRoutineOn = false
let awakeId: number | null = null
/** Kept from sleeping until then, for a routine that is about to start. */
let heldUntil = 0
/** Woken for the routine, the computer is held this long for it to start. */
const HOLD_MS = 5 * 60_000

/** Keeps the computer from sleeping while a routine works or is about to, but not while it only waits for the internet. */
function stayAwake(): void {
  const isNeeded = (isRoutineOn && !internet.isOff) || Date.now() < heldUntil
  if (isNeeded === (awakeId !== null)) return
  if (awakeId !== null) powerSaveBlocker.stop(awakeId)
  awakeId = isNeeded ? powerSaveBlocker.start('prevent-app-suspension') : null
}

/** With nobody there, the computer would sleep in the minutes before the routine, or again within a minute of being woken for it. With its lid closed it sleeps whatever is asked. */
async function holdForRoutine(hasWoken: boolean): Promise<void> {
  if (!routine.isNear() || (await isLidShut())) return
  heldUntil = Date.now() + HOLD_MS
  stayAwake()
  setTimeout(stayAwake, HOLD_MS + 1000)
  if (hasWoken) wakeScreen()
}

const routine = new Routine({
  store,
  engine,
  flows,
  internet,
  awake,
  isLidShut,
  ensureChrome: () => openChrome('controlled'),
  chromeMode: () => chrome.current().mode,
  checkClaude: async () => {
    await runClaudeCheck()
    return claude
  },
  keepAwake: on => {
    isRoutineOn = on
    stayAwake()
  },
  onState: () => pushStatus(),
  onData: topics => pushData(topics),
})

/** With the routine on, the installed app opens when the user logs in, so it is there at the time. */
function openAtLogin(): void {
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: store.settings.routine().enabled })
}

const chat = new ChatService({
  store,
  chrome,
  engine,
  flows,
  resumePath,
  cwd: dataDir,
  ensureChrome: async () => {
    if (!chrome.isControlled()) await openChrome('controlled')
  },
  onState: (state: ChatState) => win?.webContents.send('push:chat', state),
  onData: topics => pushData(topics),
  onAttention: () => showWindow(),
  navigate: path => win?.webContents.send('push:navigate', path),
})

/** One check at a time; a second request while one runs waits for it. */
function runClaudeCheck(): Promise<void> {
  checking ??= (async () => {
    claude = { ...claude, state: 'checking', message: 'Checking Claude Code...' }
    pushStatus()
    // Claude Code runs in the app's own data folder, never in a project.
    claude = await checkClaude(dataDir)
    pushStatus()
  })().finally(() => {
    checking = null
  })
  return checking
}

/** The app's screens load nothing from the network and open no other windows. */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self' ws://localhost:*",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-src 'none'",
].join('; ')

/** Brings the window to the front, opening it again when it was closed. */
function showWindow(): void {
  if (!app.isReady()) return
  if (!win) return createWindow()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

/** `isHidden`: opened at log-in for the routine, with nothing to look at yet. */
function createWindow(isHidden = false): void {
  const area = screen.getPrimaryDisplay().workArea
  win = new BrowserWindow({
    x: area.x,
    y: area.y,
    width: Math.min(WINDOW.width, area.width),
    height: Math.min(WINDOW.height, area.height),
    minWidth: 880,
    minHeight: 620,
    title: 'Dream Job',
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  if (!isHidden) win.once('ready-to-show', () => win?.show())
  win.on('closed', () => {
    win = null
  })

  const contents = win.webContents
  contents.session.webRequest.onHeadersReceived((details, callback) => {
    callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [CSP] } })
  })
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event, url) => {
    if (url !== contents.getURL()) event.preventDefault()
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) void win.loadURL(devUrl)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

registerIpc({
  store,
  chrome,
  engine,
  chat,
  flows,
  routine,
  wake,
  vault,
  replies,
  routineChanged: openAtLogin,
  window: () => win,
  status,
  checkClaude: runClaudeCheck,
  openChrome,
  sendData: pushData,
  resumePath,
  chromeProfileDir,
  dataDir,
})

/** How often the app looks whether the routine's time has come. */
const TICK_MS = 30_000

void app.whenReady().then(() => {
  const isAtLogin = app.isPackaged && app.getLoginItemSettings().wasOpenedAtLogin
  createWindow(isAtLogin && store.settings.routine().enabled)
  openAtLogin()
  // Asks the keychain once while the user is likely there: later it answers without asking.
  if (store.settings.routine().enabled && safeStorage.isEncryptionAvailable()) safeStorage.encryptString('ready')
  const tick = (): void => {
    if (!internet.isOff && Date.now() >= heldUntil) void holdForRoutine(false)
    void routine.tick().catch((error: unknown) => console.error('The daily routine did not start:', error))
  }
  setInterval(tick, TICK_MS)
  setInterval(() => awake.beat(), BEAT_MS)
  // Once Claude Code checks out, the email check runs if the user asked for it at start-up.
  void runClaudeCheck().then(() => (claude.state === 'ok' ? flows.emailOnOpen() : undefined))
  app.on('activate', () => showWindow())
})

app.on('before-quit', () => {
  void chat.close()
  void routine.stop()
  void engine.stop()
  void chrome.close()
})
app.on('will-quit', () => store.close())
// With the routine on, the app stays open with its window closed, so it is there at the time. Cmd+Q still quits it.
app.on('window-all-closed', () => {
  if (!store.settings.routine().enabled && !routine.isRunning()) app.quit()
})
