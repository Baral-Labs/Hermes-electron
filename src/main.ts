import { app, BrowserWindow, clipboard, ipcMain, Menu, nativeTheme, safeStorage, session, shell, WebContentsView, type WebContents, type MenuItemConstructorOptions } from 'electron'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { adjacentTab, tabByNumber, type HermesSnapshot } from './tabs'
import { isAuthPopup, isAuthUrl, matchRoute, normalizeBaseUrl, routeFromUrl, routeUrl, sameOrigin, ROUTES } from './routes'
import { loadState, saveState, sanitizeSites, type Site, type State, type Theme } from './state'
import type { ShellSnapshot } from './types'
import { smokeFixture } from './smoke-fixture'
import { normalizeWorkspaceFilter, profileByShortcut, profileFilter, resolveWorkspaceFilter, type WorkspaceFilter } from './workspaces'

const BAR = 38, RAIL = 52, PANEL = 320
const SITE_PARTITION = 'persist:mira-sites'
// Keep the right edge flush with the viewport: Hermes anchors the notification tray here.
const NAV_CSS = '[data-slot="global-nav"], .portal-global-nav { position: fixed !important; left: -240px !important; top: 0 !important; bottom: 0 !important; width: 240px !important; opacity: 0 !important; pointer-events: none !important; }'
const STRIP_CSS = `
  button:is([data-slot="portal-chats-toggle"], [data-slot="portal-simple-chats-toggle"]),
  :is(header, [data-window-drag-handle]) button:is([aria-label="Hide chats"], [aria-label="Show chats"]):not([data-nav-spot]) { display: none !important; }
  [data-mira-mirrored-strip="true"] { height: 0 !important; min-height: 0 !important; max-height: 0 !important; overflow: hidden !important; opacity: 0 !important; pointer-events: none !important; margin: 0 !important; padding: 0 !important; border: 0 !important; flex: 0 0 0 !important; }
  :not(html):not(body):has(> [data-mira-mirrored-strip="true"]:only-child) { height: 0 !important; min-height: 0 !important; max-height: 0 !important; border: 0 !important; padding: 0 !important; margin: 0 !important; overflow: hidden !important; flex: 0 0 0 !important; }
`
const WORKSPACE_CSS = `
  html[data-mira-workspace-mode="profile"] [data-slot="pinned-section"] { display: none !important; }
  html[data-mira-workspace-mode="profile"] [data-slot="agent-group"]:not([data-mira-workspace-match="true"]) { display: none !important; }
  html[data-mira-workspace-mode="profile"] [data-slot="agent-section"] > [data-slot="sidebar-section-label"],
  html[data-mira-workspace-mode="profile"] [data-slot="gateway-heading"],
  html[data-mira-workspace-mode="profile"] [data-slot="agent-group"][data-mira-workspace-match="true"] > [data-slot="agent-heading"],
  html[data-mira-workspace-mode="profile"] .chat-agent-chip-anchor,
  html[data-mira-workspace-mode="profile"] [data-testid="chat-agent-chip"] { display: none !important; }
  html[data-mira-workspace-mode="pinned"] [data-slot="agent-section"],
  html[data-mira-workspace-mode="pinned"] [data-slot="agent-group"] { display: none !important; }
`
const smoke = process.argv.includes('--smoke-test')
app.setName('Hermes Electron')
app.setAboutPanelOptions({ credits: 'Built by Baral Labs', website: 'https://baral-labs.com/hermes-electron/' })
if (smoke) app.setPath('userData', join(app.getPath('temp'), `mira-smoke-${process.pid}`))
let state: State
let statePath: string
let saveTimer: NodeJS.Timeout | undefined
let quitting = false
interface PendingNewTab { knownIds: Set<string>; prevActiveId?: string; timer: NodeJS.Timeout }
interface AppView { view: WebContentsView; url: string; loading: boolean; failedUrl?: string; retryOnOnline: boolean; navKey?: string; stripKey?: string; cssGeneration: number; hermes: HermesSnapshot; pendingNewTab?: PendingNewTab }
function clearPendingNewTab(target?: AppView) {
  if (!target?.pendingNewTab) return
  clearTimeout(target.pendingNewTab.timer)
  target.pendingNewTab = undefined
}
interface MiraWindow {
  win: BrowserWindow; data: AppView; prefsOpen: () => boolean
  update: () => void; layout: () => void; applyCSS: () => void; command: (name: string) => void
  navigate: (route: string) => void; select: (id: string) => void; closeTab: (id: string) => void
  setWorkspace: (filter: WorkspaceFilter) => void
  tabMenu: (id: string) => void; online: () => void; retry: () => void
  togglePrefs: (force?: boolean) => void; openLink: (url: string) => void
  showSite: (id: string) => void; showHermes: () => void; activeSiteId: () => string | undefined
}
const windows = new Set<MiraWindow>()
let lastActive: MiraWindow | undefined
const emptyHermes = (): HermesSnapshot => ({ tabs: [], title: '', hash: '', profiles: [], hasPinned: false })

// ---------------------------------------------------------------------------
// Site credentials — Basic Auth, encrypted via safeStorage
// ---------------------------------------------------------------------------
interface StoredCredential { username: string; encryptedPassword: string }
let credPath = ''
let credCache: Record<string, StoredCredential> = {}
function loadCreds() { try { credCache = JSON.parse(readFileSync(credPath, 'utf8')) } catch { credCache = {} } }
function saveCreds() {
  try { mkdirSync(join(credPath, '..'), { recursive: true }); writeFileSync(credPath, JSON.stringify(credCache, null, 2), 'utf8') } catch (e) { console.error('Could not save site credentials:', e) }
}
function storeCred(origin: string, username: string, password: string) {
  if (!safeStorage.isEncryptionAvailable()) return
  try { credCache[origin] = { username, encryptedPassword: safeStorage.encryptString(password).toString('base64') }; saveCreds() } catch (e) { console.error('Could not encrypt credential:', e) }
}
function getCred(origin: string): { username: string; password: string } | null {
  const c = credCache[origin]
  if (!c || !safeStorage.isEncryptionAvailable()) return null
  try { return { username: c.username, password: safeStorage.decryptString(Buffer.from(c.encryptedPassword, 'base64')) } } catch { return null }
}

// ---------------------------------------------------------------------------
// Per-window site views — keyed by site id, lazily created
// ---------------------------------------------------------------------------
interface SiteView { view: WebContentsView; siteId: string }

function isHermesSnapshot(value: unknown): value is HermesSnapshot {
  if (!value || typeof value !== 'object') return false
  const input = value as Record<string, unknown>
  if (input.chatsOpen !== undefined && typeof input.chatsOpen !== 'boolean') return false
  if (input.notificationCount !== undefined && typeof input.notificationCount !== 'number') return false
  if (!Array.isArray(input.tabs) || typeof input.title !== 'string' || typeof input.hash !== 'string' || (input.singleTitle !== undefined && typeof input.singleTitle !== 'string') || !Array.isArray(input.profiles) || typeof input.hasPinned !== 'boolean') return false
  return input.tabs.every(tab => tab && typeof tab === 'object' && typeof tab.id === 'string' && typeof tab.title === 'string' && typeof tab.active === 'boolean' && typeof tab.closeable === 'boolean' && typeof tab.pinned === 'boolean') &&
    input.profiles.every(profile => profile && typeof profile === 'object' && typeof profile.id === 'string' && typeof profile.label === 'string' && typeof profile.gateway === 'string' && typeof profile.working === 'boolean' && typeof profile.active === 'boolean')
}

function safeLoad(wc: WebContents, url: string) { void wc.loadURL(url).catch(() => { /* did-fail-load renders the error */ }) }
function fromApp(wc: WebContents) { return [...windows].find(item => item.data.view.webContents === wc) }
function fromShell(wc: WebContents) { return [...windows].find(item => item.win.webContents === wc) }
function focused() { const win = BrowserWindow.getFocusedWindow(); return [...windows].find(item => item.win === win) || lastActive }
function persist(owner = lastActive) {
  if (!statePath || smoke) return
  if (owner) {
    state.tabs = [owner.data.url || routeUrl(state.baseUrl)]; state.activeIndex = 0
    if (!owner.win.isDestroyed() && !owner.win.isMaximized() && !owner.win.isFullScreen()) state.bounds = owner.win.getBounds()
  }
  try { saveState(statePath, state) } catch (error) { console.error('Could not save state:', error) }
}
function scheduleSave() { if (quitting) return; clearTimeout(saveTimer); saveTimer = setTimeout(() => persist(), 250) }
function openExternal(url: string) {
  try { if (['http:', 'https:'].includes(new URL(url).protocol)) void shell.openExternal(url).catch(console.error) } catch { /* ignore invalid URLs */ }
}
let activeAuthPrompt: BrowserWindow | undefined
function showAuthPrompt(parent: BrowserWindow, realm: string, origin: string, onSubmit: (u: string, p: string, remember: boolean) => void, onCancel: () => void) {
  const prompt = new BrowserWindow({
    parent, modal: true, width: 380, height: 240, resizable: false, minimizable: false, maximizable: false,
    title: 'Sign In', titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    backgroundColor: '#252525', show: false,
    webPreferences: { preload: join(__dirname, 'auth-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false }
  })
  activeAuthPrompt = prompt
  const label = realm ? `Sign in to "${realm.slice(0, 60)}"` : 'Sign in'
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box;margin:0;padding:0}body{font:13px -apple-system,sans-serif;color:#e5e4e0;background:#252525;padding:24px 20px;display:flex;flex-direction:column;gap:12px}
    h2{font-size:14px;font-weight:600}label{font-size:12px;color:#969591;display:block;margin-bottom:4px}
    input{width:100%;height:30px;border:1px solid #464646;border-radius:5px;background:#303030;color:#e5e4e0;padding:0 8px;font:inherit}
    input:focus{outline:2px solid #6875d7;outline-offset:1px}.row{display:flex;gap:8px;align-items:center;margin-top:4px}
    .row label{margin:0;display:flex;gap:6px;align-items:center;font-size:11px;color:#969591;cursor:pointer}
    .btns{display:flex;gap:8px;justify-content:flex-end;margin-top:4px}
    button{height:28px;padding:0 14px;border-radius:5px;font:inherit;cursor:pointer;border:1px solid #464646;background:#363636;color:#e5e4e0}
    .primary{background:#606dcf;border-color:#606dcf;color:#fff}
  </style></head><body>
  <h2>${label.replace(/</g,'&lt;')}</h2>
  <div><label>Username</label><input id="u" type="text" autocomplete="username"></div>
  <div><label>Password</label><input id="p" type="password" autocomplete="current-password"></div>
  <div class="row"><label><input id="r" type="checkbox" checked><span>Remember for this site</span></label></div>
  <div class="btns"><button id="cancel">Cancel</button><button class="primary" id="ok">Sign In</button></div>
  <script>
    document.getElementById('ok').onclick = () => {
      window.authPrompt.submit({u:document.getElementById('u').value, p:document.getElementById('p').value, r:document.getElementById('r').checked});
    };
    document.getElementById('cancel').onclick = () => window.authPrompt.submit(null);
    document.getElementById('u').focus();
    document.addEventListener('keydown', e => { if (e.key==='Escape') document.getElementById('cancel').click(); if (e.key==='Enter') document.getElementById('ok').click(); });
  </script></body></html>`
  let handled = false
  const onResult = (event: { sender: WebContents }, value: unknown) => {
    if (handled || prompt.isDestroyed() || event.sender !== prompt.webContents) return
    handled = true
    const result = value && typeof value === 'object' ? value as Record<string, unknown> : null
    if (result) onSubmit(String(result.u ?? ''), String(result.p ?? ''), result.r === true)
    else onCancel()
    prompt.close()
  }
  ipcMain.on('auth:result', onResult)
  prompt.once('closed', () => {
    ipcMain.removeListener('auth:result', onResult)
    if (activeAuthPrompt === prompt) activeAuthPrompt = undefined
    if (!handled) onCancel()
  })
  void prompt.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
  prompt.once('ready-to-show', () => prompt.show())
}

function createMiraWindow(url = state.tabs[state.activeIndex] || routeUrl(state.baseUrl), parent?: BrowserWindow): MiraWindow {
const offset = parent && !parent.isDestroyed() ? parent.getBounds() : undefined
const bounds = offset ? { ...offset, x: offset.x + 28, y: offset.y + 28 } : state.bounds
const win = new BrowserWindow({ ...bounds, width: bounds?.width ?? 1200, height: bounds?.height ?? 800, minWidth: 760, minHeight: 500, title: 'Hermes Electron', titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default', backgroundColor: process.platform === 'darwin' ? '#00000000' : (nativeTheme.shouldUseDarkColors ? '#252525' : '#f7f6f3'), ...(process.platform === 'darwin' ? { vibrancy: 'sidebar' as const, visualEffectState: 'active' as const } : {}), show: false, webPreferences: { preload: join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false } })
let prefsOpen = false
let data: AppView | undefined
let currentSiteId: string | undefined
const siteViews = new Map<string, SiteView>()
function snapshot(): ShellSnapshot {
  const wc = data?.view.webContents
  const history = wc?.navigationHistory
  const url = data?.url || routeUrl(state.baseUrl)
  const common = { url, loading: data?.loading ?? true, canGoBack: history?.canGoBack() ?? false, canGoForward: history?.canGoForward() ?? false }
  const mirrored = data?.hermes.tabs ?? []
  const title = data?.hermes.title.trim() || ''
  const fallback = data?.failedUrl ? 'Offline' : (data?.hermes.singleTitle || (title && !/^(hermes|mira)$/i.test(title) ? title : matchRoute(url).label))
  const baseTabs = mirrored.length ? mirrored.map(tab => ({ ...common, ...tab })) : [{ ...common, id: '__page__', title: fallback, active: true, closeable: false, pinned: false }]
  const tabs = data?.pendingNewTab
    ? [...baseTabs.map(tab => ({ ...tab, active: false })), { ...common, id: '__pending_new__', title: 'New chat…', loading: true, active: true, closeable: false, pinned: false }]
    : baseTabs
  const profiles = data?.hermes.profiles ?? [], hasPinned = data?.hermes.hasPinned ?? false
  return {
    tabs,
    profiles, hasPinned, workspaceFilter: resolveWorkspaceFilter(state.workspaceFilter, profiles, hasPinned),
    sidebarVisible: state.sidebarVisible, chatsOpen: data?.hermes.chatsOpen, prefsOpen, hideInnerNav: state.hideInnerNav,
    theme: state.theme, dark: nativeTheme.shouldUseDarkColors, baseUrl: state.baseUrl, platform: process.platform,
    notificationCount: data?.hermes.notificationCount,
    sites: state.sites, ...(currentSiteId ? { activeSiteId: currentSiteId } : {})
  }
}
function update() { if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('shell:state', snapshot()) }
function layout() {
  if (!win || win.isDestroyed()) return
  if (data) {
    const [width, height] = win.getContentSize()
    const x = (state.sidebarVisible ? RAIL : 0) + (prefsOpen ? PANEL : 0)
    const viewBounds = { x, y: BAR, width: Math.max(0, width - x), height: Math.max(0, height - BAR) }
    data.view.setBounds(viewBounds)
    // Keep all site views at the same bounds; visibility is controlled by z-order
    for (const sv of siteViews.values()) sv.view.setBounds(viewBounds)
  }
  update()
}
function openLink(url: string) {
  if (!sameOrigin(url, state.baseUrl) || !data) { openExternal(url); return }
  const wc = data.view.webContents
  try {
    const target = new URL(url), current = new URL(wc.getURL())
    if (target.origin === current.origin && target.pathname === current.pathname && target.search === current.search) {
      void wc.executeJavaScript(`location.hash = ${JSON.stringify(target.hash)}`).catch(() => {})
      return
    }
  } catch { /* use a normal load */ }
  safeLoad(wc, url)
}

// Each stylesheet has its own key. Generation checks remove late inserts after a toggle or navigation.
function applyCSS() {
  if (!data) return
  const current = data, wc = current.view.webContents, generation = ++current.cssGeneration
  const oldKeys = [current.navKey, current.stripKey].filter((key): key is string => !!key)
  current.navKey = undefined; current.stripKey = undefined
  for (const key of oldKeys) void wc.removeInsertedCSS(key).catch(() => {})
  if (!sameOrigin(wc.getURL(), state.baseUrl)) return
  const insert = (css: string, field: 'navKey' | 'stripKey') => {
    void wc.insertCSS(css).then(key => {
      if (data === current && generation === current.cssGeneration && !wc.isDestroyed()) current[field] = key
      else if (!wc.isDestroyed()) void wc.removeInsertedCSS(key).catch(() => {})
    }).catch(() => {})
  }
  insert(STRIP_CSS + WORKSPACE_CSS, 'stripKey')
  if (state.hideInnerNav) insert(NAV_CSS, 'navKey')
}
function createView(url: string) {
  // The new-tab bridge polls briefly after navigating back to chat, even in a background window.
  const view = new WebContentsView({ webPreferences: { partition: 'persist:mira', preload: join(__dirname, 'tab-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } })
  const current: AppView = { view, url, loading: true, retryOnOnline: false, cssGeneration: 0, hermes: emptyHermes() }
  data = current
  win!.contentView.addChildView(view)
  const wc = view.webContents
  wc.setZoomMode('isolated')
  wc.setWindowOpenHandler(({ url: target }) => { if (sameOrigin(target, state.baseUrl)) createMiraWindow(target, win); else openExternal(target); return { action: 'deny' } })
  wc.on('did-start-loading', () => { current.loading = true; update() })
  wc.on('did-stop-loading', () => { current.loading = false; update() })
  wc.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => { if (isMainFrame && !isInPlace) { clearPendingNewTab(current); current.hermes = emptyHermes(); update() } })
  wc.on('page-title-updated', (event, title) => { event.preventDefault(); current.hermes.title = title; update() })
  const navigated = (target: string) => {
    if (/^https?:/i.test(target)) { current.url = target; current.failedUrl = undefined; current.retryOnOnline = false; scheduleSave() }
    update()
  }
  wc.on('did-navigate', (_event, target) => { navigated(target); applyCSS() })
  wc.on('did-navigate-in-page', (_event, target, isMainFrame) => { if (isMainFrame) navigated(target) })
  wc.on('did-fail-load', (_event, code, description, validatedURL, isMainFrame) => {
    if (!isMainFrame || code === -3 || !/^https?:/i.test(validatedURL) || wc.isDestroyed()) return
    clearPendingNewTab(current); current.url = validatedURL; current.failedUrl = validatedURL; current.retryOnOnline = true; current.hermes = emptyHermes(); current.loading = false
    scheduleSave(); update()
    void wc.loadFile(join(__dirname, 'error.html'), { query: { message: `${description} (${code})`, url: validatedURL } }).catch(console.error)
  })
  wc.on('dom-ready', applyCSS)
  // Restoring a saved filter must not navigate away from the loaded route.
  wc.on('did-finish-load', () => { applyCSS(); sendTab('workspace', state.workspaceFilter, true) })
  wc.on('context-menu', (_event, params) => pageMenu(wc, params))
  installShortcuts(wc)
  safeLoad(wc, url); layout()
}
function startPendingNewTab() {
  if (!data || data.failedUrl || !sameOrigin(data.view.webContents.getURL(), state.baseUrl)) return
  const current = data
  const knownIds = current.pendingNewTab?.knownIds ?? new Set(current.hermes.tabs.map(tab => tab.id))
  const prevActiveId = current.pendingNewTab ? current.pendingNewTab.prevActiveId : current.hermes.tabs.find(tab => tab.active)?.id
  clearPendingNewTab(current)
  current.pendingNewTab = {
    knownIds,
    prevActiveId,
    timer: setTimeout(() => { if (data === current && current.pendingNewTab) { clearPendingNewTab(current); update() } }, 5000)
  }
  update()
}
function sendTab(action: string, value?: string, restore?: boolean) {
  if (data && !data.failedUrl && sameOrigin(data.view.webContents.getURL(), state.baseUrl)) data.view.webContents.send('tab:command', action, value, restore)
}
function setWorkspace(filter: WorkspaceFilter) {
  showHermes()
  state.workspaceFilter = normalizeWorkspaceFilter(filter)
  sendTab('workspace', state.workspaceFilter)
  // The persisted preference is shared; update other views without navigating them.
  for (const item of windows) {
    if (item.data === data) continue
    const wc = item.data.view.webContents
    if (!item.data.failedUrl && !wc.isDestroyed() && sameOrigin(wc.getURL(), state.baseUrl)) wc.send('tab:command', 'workspace', state.workspaceFilter, true)
    item.update()
  }
  update(); scheduleSave()
}
function select(id: string) { showHermes(); if (data?.hermes.tabs.some(tab => tab.id === id)) { clearPendingNewTab(data); sendTab('activate', id); update(); data.view.webContents.focus() } }
function closeTab(id: string) { if (data?.hermes.tabs.some(tab => tab.id === id && tab.closeable)) { clearPendingNewTab(data); sendTab('close', id); update() } }
function navigate(route: string) {
  showHermes()
  if (!data || !ROUTES.some(item => item.path === route)) return
  clearPendingNewTab(data)
  if (!data.failedUrl && sameOrigin(data.view.webContents.getURL(), state.baseUrl)) sendTab('navigate', route)
  else { data.failedUrl = undefined; data.retryOnOnline = false; safeLoad(data.view.webContents, routeUrl(state.baseUrl, route)) }
}
function retry() { if (data?.failedUrl) { data.retryOnOnline = false; safeLoad(data.view.webContents, data.failedUrl) } }
function online() { if (data?.failedUrl && data.retryOnOnline) retry() }
function togglePrefs(force?: boolean) { prefsOpen = force ?? !prefsOpen; layout(); if (prefsOpen) win?.webContents.focus(); else data?.view.webContents.focus() }
function historyAction(name: 'back' | 'forward' | 'reload' | 'hard-reload') {
  if (!data) return
  const wc = data.view.webContents, history = wc.navigationHistory
  if (name === 'back' && history.canGoBack()) history.goBack()
  if (name === 'forward' && history.canGoForward()) history.goForward()
  if ((name === 'reload' || name === 'hard-reload') && data.failedUrl) retry()
  else if (name === 'reload') wc.reload()
  else if (name === 'hard-reload') wc.reloadIgnoringCache()
}
function command(name: string) {
  const wc = data?.view.webContents, tabs = data?.hermes.tabs ?? []
  // Any Hermes command switches back from a site view
  if (currentSiteId && !name.startsWith('site:') && !['cycle-sites', 'preferences', 'toggle-sidebar'].includes(name)) showHermes()
  switch (name) {
    case 'toggle-chats': sendTab('toggle-chats'); break
    case 'notifications': data?.view.webContents.focus(); sendTab('notifications'); break
    case 'new-tab': startPendingNewTab(); sendTab('new'); win?.show(); break
    case 'close-tab': { const active = tabs.find(tab => tab.active); if (active) closeTab(active.id); break }
    case 'previous-tab': case 'next-tab': { const tab = adjacentTab(tabs, name === 'previous-tab' ? -1 : 1); if (tab) select(tab.id); break }
    case 'back': case 'forward': case 'reload': case 'hard-reload': historyAction(name); break
    case 'zoom-in': if (wc) wc.setZoomLevel(Math.min(9, wc.getZoomLevel() + 0.5)); break
    case 'zoom-out': if (wc) wc.setZoomLevel(Math.max(-9, wc.getZoomLevel() - 0.5)); break
    case 'zoom-reset': wc?.setZoomLevel(0); break
    case 'toggle-sidebar': state.sidebarVisible = !state.sidebarVisible; for (const item of windows) item.layout(); scheduleSave(); break
    case 'preferences': togglePrefs(); break
    case 'devtools': wc?.toggleDevTools(); break
    case 'cycle-sites': {
      const sites = state.sites
      if (!sites.length) break
      const idx = sites.findIndex(s => s.id === currentSiteId)
      const next = sites[(idx + 1) % sites.length]
      showSite(next.id)
      break
    }
    default:
      if (/^site:/.test(name)) { const id = name.slice(5); showSite(id); break }
      if (/^tab-[1-9]$/.test(name)) { const tab = tabByNumber(tabs, Number(name.slice(4))); if (tab) select(tab.id) }
  }
}
function installShortcuts(wc: WebContents) {
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    const cmd = process.platform === 'darwin' ? input.meta : input.control
    const key = input.key.toLowerCase(), code = input.code
    let name = ''
    if (input.control && !input.meta && !input.alt && key === 'tab') name = input.shift ? 'previous-tab' : 'next-tab'
    else if (cmd && !input.alt) {
      if (key === 't' && !input.shift && !input.control) name = 'new-tab'
      else if (key === 'w' && !input.shift) name = 'close-tab'
      else if (/^[1-9]$/.test(key) && !input.shift) name = `tab-${key}`
      else if (code === 'BracketLeft' || key === '[' || key === '{') name = input.shift ? 'previous-tab' : 'back'
      else if (code === 'BracketRight' || key === ']' || key === '}') name = input.shift ? 'next-tab' : 'forward'
      else if (key === 'r') name = input.shift ? 'hard-reload' : 'reload'
      else if ((key === '=' || key === '+') && !input.shift) name = 'zoom-in'
      else if (key === '-' && !input.shift) name = 'zoom-out'
      else if (key === '0' && !input.shift) name = 'zoom-reset'
      else if (key === 's' && input.shift) name = 'toggle-sidebar'
      else if (key === '\\' && !input.shift) name = 'toggle-chats'
      else if (key === ',' && !input.shift) name = 'preferences'
    } else if (cmd && input.alt && !input.shift && (process.platform !== 'darwin' || !input.control)) {
      const digit = /^Digit([0-9])$/.exec(code)?.[1] || (/^[0-9]$/.test(key) ? key : '')
      if (digit === '0') { event.preventDefault(); setWorkspace('all'); return }
      if (digit) {
        const profile = profileByShortcut(data?.hermes.profiles ?? [], Number(digit))
        if (profile) { event.preventDefault(); setWorkspace(profileFilter(profile.id)) }
        return
      }
      if (code === 'KeyP' || key === 'p') { event.preventDefault(); setWorkspace('pinned'); return }
      if (code === 'KeyI' || key === 'i') name = 'devtools'
      if ((code === 'KeyS' || key === 's') && state.sites.length) { event.preventDefault(); command('cycle-sites'); return }
    }
    if (name) { event.preventDefault(); command(name) }
  })
}
function tabMenu(id: string) {
  const tab = data?.hermes.tabs.find(item => item.id === id)
  if (!win) return
  Menu.buildFromTemplate([
    { label: 'New Chat Tab', click: () => command('new-tab') },
    { label: 'Close Tab', enabled: !!tab?.closeable, click: () => closeTab(id) },
    { label: 'Reload App', click: () => command('reload') }
  ]).popup({ window: win })
}
function pageMenu(wc: WebContents, params: Electron.ContextMenuParams) {
  if (!win) return
  const history = wc.navigationHistory
  const items: MenuItemConstructorOptions[] = [
    { label: 'Back', enabled: history.canGoBack(), click: () => history.goBack() },
    { label: 'Forward', enabled: history.canGoForward(), click: () => history.goForward() },
    { label: 'Reload', click: () => historyAction('reload') }
  ]
  if (params.linkURL) items.push({ type: 'separator' }, { label: 'Open Link', click: () => openLink(params.linkURL) }, { label: 'Copy Link', click: () => clipboard.writeText(params.linkURL) })
  items.push({ type: 'separator' }, { role: 'cut', enabled: params.editFlags.canCut }, { role: 'copy', enabled: params.editFlags.canCopy }, { role: 'paste', enabled: params.editFlags.canPaste }, { type: 'separator' }, { label: 'Inspect Element', click: () => wc.inspectElement(params.x, params.y) })
  Menu.buildFromTemplate(items).popup({ window: win })
}
  installShortcuts(win.webContents)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.on('resize', () => { layout(); scheduleSave() }); win.on('move', scheduleSave)
  win.on('focus', () => { lastActive = instance; scheduleSave() })
  win.on('close', () => { if (!quitting && lastActive === instance) persist(instance) })
  win.on('closed', () => {
    clearPendingNewTab(instance.data)
    windows.delete(instance)
    if (lastActive === instance) lastActive = [...windows].at(-1)
    if (!instance.data.view.webContents.isDestroyed()) instance.data.view.webContents.close()
  })
  win.once('ready-to-show', () => { if (!smoke) win.show() })
  void win.loadFile(join(__dirname, 'index.html'))
  createView(url)
  function createSiteView(site: Site): SiteView {
    const sitePartition = session.fromPartition(SITE_PARTITION)
    const view = new WebContentsView({ webPreferences: { partition: SITE_PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false } })
    const sv: SiteView = { view, siteId: site.id }
    siteViews.set(site.id, sv)
    win!.contentView.addChildView(view)
    const wc = view.webContents
    // Position it immediately
    if (data) {
      const [width, height] = win!.getContentSize()
      const x = (state.sidebarVisible ? RAIL : 0) + (prefsOpen ? PANEL : 0)
      view.setBounds({ x, y: BAR, width: Math.max(0, width - x), height: Math.max(0, height - BAR) })
    }
    // External links open in default browser unless same-origin. Sign-in
    // flows are the exception: identity-provider pages and blank popup
    // windows that OAuth SDKs open (e.g. Firebase Auth) stay in-app as a
    // child window sharing the sites partition, so the session cookie and
    // the opener relationship survive.
    const siteOrigin = (() => { try { return new URL(site.url).origin } catch { return '' } })()
    const installWindowOpenHandler = (contents: WebContents) => {
      contents.setWindowOpenHandler(({ url: target, disposition }) => {
        try { if (new URL(target).origin === siteOrigin) { void contents.loadURL(target).catch(() => {}); return { action: 'deny' } } } catch { /* ignore */ }
        if (isAuthPopup(target, disposition)) {
          return {
            action: 'allow',
            overrideBrowserWindowOptions: {
              parent: win, width: 520, height: 680, autoHideMenuBar: true,
              webPreferences: { partition: SITE_PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false }
            }
          }
        }
        openExternal(target); return { action: 'deny' }
      })
      contents.on('did-create-window', child => {
        installWindowOpenHandler(child.webContents)
        // Auth popups redirect through provider and handler origins before
        // returning; only keep them off non-web schemes.
        child.webContents.on('will-navigate', (event, target) => {
          try { if (!['http:', 'https:'].includes(new URL(target).protocol)) event.preventDefault() } catch { event.preventDefault() }
        })
      })
    }
    installWindowOpenHandler(wc)
    wc.on('will-navigate', (_event, target) => {
      if (isAuthUrl(target)) return
      try { if (new URL(target).origin !== siteOrigin) { _event.preventDefault(); openExternal(target) } } catch { /* allow */ }
    })
    // Basic Auth
    wc.on('login', (_event, _request, authInfo, callback) => {
      _event.preventDefault()
      const origin = authInfo.isProxy ? '' : ((() => { try { return new URL(wc.getURL() || site.url).origin } catch { return siteOrigin } })())
      const stored = origin ? getCred(origin) : null
      if (stored) { callback(stored.username, stored.password); return }
      showAuthPrompt(win!, authInfo.realm || site.label, origin, (username, password, remember) => {
        if (remember && origin) storeCred(origin, username, password)
        callback(username, password)
      }, () => callback('', ''))
    })
    void wc.loadURL(site.url).catch(() => {})
    return sv
  }
  function showSite(id: string) {
    const site = state.sites.find(s => s.id === id)
    if (!site) return
    currentSiteId = id
    // Ensure site view exists
    let sv = siteViews.get(id)
    if (!sv) sv = createSiteView(site)
    // Bring site view to front by re-adding it last
    win!.contentView.removeChildView(sv.view)
    win!.contentView.addChildView(sv.view)
    // Hide Hermes view by moving it behind
    win!.contentView.removeChildView(data!.view)
    win!.contentView.addChildView(data!.view)
    win!.contentView.removeChildView(sv.view)
    win!.contentView.addChildView(sv.view)
    sv.view.webContents.focus()
    update()
  }
  function showHermes() {
    if (!currentSiteId) return
    currentSiteId = undefined
    // Bring Hermes view to front
    win!.contentView.removeChildView(data!.view)
    win!.contentView.addChildView(data!.view)
    data!.view.webContents.focus()
    update()
  }
  function getActiveSiteId() { return currentSiteId }
  const instance: MiraWindow = { win, data: data!, prefsOpen: () => prefsOpen, update, layout, applyCSS, command, navigate, select, closeTab, setWorkspace, tabMenu, online, retry, togglePrefs, openLink, showSite, showHermes, activeSiteId: getActiveSiteId }
  windows.add(instance)
  if (!lastActive) lastActive = instance
  return instance
}
function installMenu() {
  const item = (label: string, accelerator: string, name: string): MenuItemConstructorOptions => ({ label, accelerator, click: () => focused()?.command(name) })
  const siteMenuItems: MenuItemConstructorOptions[] = state.sites.length
    ? [{ type: 'separator' }, ...state.sites.map((site, i) => ({
        label: site.label,
        accelerator: i === 0 ? 'CommandOrControl+Alt+S' : undefined,
        click: () => focused()?.command(`site:${site.id}`)
      } as MenuItemConstructorOptions))]
    : []
  const template: MenuItemConstructorOptions[] = [
    { label: app.name, submenu: [{ role: 'about' }, { label: 'Baral Labs website', click: () => openExternal('https://baral-labs.com/hermes-electron/') }, { type: 'separator' }, item('Preferences…', 'CommandOrControl+,', 'preferences'), { type: 'separator' }, { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
    { label: 'File', submenu: [{ id: 'new-window', label: 'New Window', accelerator: 'CommandOrControl+N', click: () => createMiraWindow(routeUrl(state.baseUrl), focused()?.win) }, item('New Chat Tab', 'CommandOrControl+T', 'new-tab'), item('Close Tab', 'CommandOrControl+W', 'close-tab')] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [item('Reload', 'CommandOrControl+R', 'reload'), item('Hard Reload', 'CommandOrControl+Shift+R', 'hard-reload'), { type: 'separator' }, item('Zoom In', 'CommandOrControl+=', 'zoom-in'), item('Zoom Out', 'CommandOrControl+-', 'zoom-out'), item('Actual Size', 'CommandOrControl+0', 'zoom-reset'), { type: 'separator' }, item('Toggle Chats Sidebar', 'CommandOrControl+\\', 'toggle-chats'), item('Toggle Sidebar', 'CommandOrControl+Shift+S', 'toggle-sidebar'), item('Toggle Developer Tools', 'CommandOrControl+Alt+I', 'devtools'), { role: 'togglefullscreen' }, ...siteMenuItems] },
    { label: 'History', submenu: [item('Back', 'CommandOrControl+[', 'back'), item('Forward', 'CommandOrControl+]', 'forward')] },
    { label: 'Window', submenu: [item('Previous Tab', 'CommandOrControl+Shift+[', 'previous-tab'), item('Next Tab', 'CommandOrControl+Shift+]', 'next-tab'), item('Previous Tab (Control)', 'Control+Shift+Tab', 'previous-tab'), item('Next Tab (Control)', 'Control+Tab', 'next-tab'), { type: 'separator' }, ...Array.from({ length: 9 }, (_, i) => item(i === 8 ? 'Select Last Tab' : `Select Tab ${i + 1}`, `CommandOrControl+${i + 1}`, `tab-${i + 1}`)), { type: 'separator' }, { role: 'minimize' }, { role: 'zoom' }, { role: 'front' }] }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
async function runSmoke(instance: MiraWindow, goOnline: () => void, offlineRequests: () => number, closeServer: () => void, sitePort: number) {
  const { win, data, command } = instance
  const waitFor = async (label: string, condition: () => boolean | Promise<boolean>) => {
    const deadline = Date.now() + 8000
    while (!await condition()) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`)
      await new Promise(resolve => setTimeout(resolve, 30))
    }
  }
  const assert = (condition: unknown, message: string) => { if (!condition) throw new Error(message) }
  const timeout = setTimeout(() => { console.error('SMOKE FAILED: test timed out'); app.exit(1) }, 30000)
  try {
    await waitFor('shell and fixture', () => !win.webContents.isLoading() && !data.view.webContents.isLoading() && data.hermes.singleTitle === 'Robot scene graphs')
    const wc = data.view.webContents, shellWC = win.webContents
    const page = (script: string) => wc.executeJavaScript(script) as Promise<any>
    const shellPage = (script: string) => shellWC.executeJavaScript(script) as Promise<any>
    const shellTabs = () => shellPage('Array.from(document.querySelectorAll(".tab-title"), el => el.textContent)')
    assert(!isHermesSnapshot({ tabs: [], title: '', hash: '', profiles: [null], hasPinned: true }), 'Malformed profile was accepted')
    assert(!isHermesSnapshot({ tabs: [], title: '', hash: '', profiles: [], hasPinned: 'true' }), 'Malformed pinned flag was accepted')
    await shellPage('void window.mira.onState(state => { window.workspaceState = state; window.workspaceUpdates = (window.workspaceUpdates || 0) + 1 })')
    instance.update()
    const workspaceFixture = 'window.fixtureWorkspace()'
    await waitFor('workspace discovery', () => data.hermes.profiles?.length === 2 && data.hermes.hasPinned === true)
    await waitFor('workspace styles inserted', () => !!data.stripKey)
    const workspaceStyleKey = data.stripKey
    assert(JSON.stringify(data.hermes.profiles) === JSON.stringify([{ id: 'personal · This device', label: 'personal', gateway: 'This device', working: true, active: true }, { id: 'work · This device', label: 'work', gateway: 'This device', working: false, active: true }]), 'Profile discovery was incorrect')
    await waitFor('workspace shell snapshot', async () => (await shellPage('window.workspaceState'))?.profiles?.length === 2)
    await waitFor('workspace rail rendered', async () => await shellPage(`(() => {
      const rail = document.querySelector('#workspace-rail');
      const buttons = Array.from(rail.querySelectorAll('button'));
      return !rail.hidden && !document.querySelector('#workspace-divider').hidden &&
        JSON.stringify(buttons.map(b => b.dataset.workspace)) === JSON.stringify(['pinned', 'profile:personal · This device', 'profile:work · This device', 'all']) &&
        buttons[0].title === 'Pinned chats (⌘⌥P)' && buttons[1].title === 'personal (⌘⌥1)' && buttons[2].title === 'work (⌘⌥2)' && buttons[3].title === 'All profiles (⌘⌥0)' &&
        buttons[1].textContent === 'P' && buttons[2].textContent === 'W' && !!buttons[1].querySelector('.workspace-status') && !buttons[2].querySelector('.workspace-status') &&
        buttons[3].classList.contains('active') && buttons[3].getAttribute('aria-pressed') === 'true';
    })()`))
    const workspaceNonce = await page('window.__bootNonce')
    assert(await page('!!document.querySelector("[data-slot=portal-status-bar] span").offsetHeight'), 'Missing default status bar')
    await page('document.querySelector("[data-slot=portal-status-bar-toggle]").click()')
    const clickWorkspace = (value: string) => shellPage(`Array.from(document.querySelectorAll('#workspace-rail button')).find(button => button.dataset.workspace === ${JSON.stringify(value)}).click()`)
    const selectedWorkspace = (value: string) => shellPage(`(() => {
      const buttons = Array.from(document.querySelectorAll('#workspace-rail button'));
      return window.workspaceState.workspaceFilter === ${JSON.stringify(value)} && buttons.filter(b => b.classList.contains('active') && b.getAttribute('aria-pressed') === 'true').length === 1 && buttons.find(b => b.dataset.workspace === ${JSON.stringify(value)})?.classList.contains('active') && buttons.filter(b => b.dataset.workspace !== ${JSON.stringify(value)}).every(b => b.getAttribute('aria-pressed') === 'false');
    })()`)
    await shellPage('document.querySelector(\'[data-workspace="pinned"]\').focus()')
    await clickWorkspace('pinned')
    await waitFor('pinned rail button', async () => await selectedWorkspace('pinned') && await page(`(() => {
      const pinned = document.querySelector('[data-slot="pinned-section"]');
      return document.documentElement.dataset.miraWorkspaceMode === 'pinned' && pinned.dataset.open === 'true' && getComputedStyle(pinned).display !== 'none' && getComputedStyle(document.querySelector('[data-slot="agent-section"]')).display === 'none' && Array.from(document.querySelectorAll('[data-slot="agent-group"]')).every(el => getComputedStyle(el).display === 'none');
    })()`))
    assert(await shellPage('document.activeElement?.dataset.workspace === "pinned"'), 'Workspace selection lost keyboard focus')
    for (const [index, id] of [[1, 'work · This device'], [0, 'personal · This device']] as const) {
      const filter = `profile:${id}`
      await clickWorkspace(filter)
      await waitFor(`${id} rail button`, async () => await selectedWorkspace(filter) && await page(`(() => {
        const groups = document.querySelectorAll('[data-slot="agent-group"]');
        return document.documentElement.dataset.miraWorkspaceMode === 'profile' && groups[${index}].dataset.miraWorkspaceMatch === 'true' && getComputedStyle(groups[${index}]).display !== 'none' && groups[${index}].querySelector('button').getAttribute('aria-expanded') === 'true' && getComputedStyle(groups[${1 - index}]).display === 'none' && getComputedStyle(document.querySelector('[data-slot="pinned-section"]')).display === 'none';
      })()`))
    }
    await clickWorkspace('all')
    await waitFor('all rail button', async () => await selectedWorkspace('all') && await page(`!document.documentElement.hasAttribute('data-mira-workspace-mode') && !document.querySelector('[data-mira-workspace-match]') && getComputedStyle(document.querySelector('[data-slot="pinned-section"]')).display !== 'none' && Array.from(document.querySelectorAll('[data-slot="agent-group"]')).every(el => getComputedStyle(el).display !== 'none')`))
    assert(await page('window.__bootNonce') === workspaceNonce, 'Workspace rail selection reloaded the page')
    assert(await shellPage(`(() => {
      const selected = document.querySelector('[data-workspace="all"]'), indicator = getComputedStyle(selected, '::before');
      return indicator.width === '3px' && indicator.backgroundColor === getComputedStyle(document.querySelector('.rail-button.active'), '::before').backgroundColor;
    })()`), 'Workspace indicator is missing or does not use the accent color')
    assert(await shellPage(`(() => {
      const root = document.documentElement, dark = root.classList.contains('dark'), sample = document.createElement('button');
      sample.className = 'workspace-button workspace-profile'; document.body.append(sample);
      const luminance = color => { const [r, g, b] = color.match(/\\d+/g).slice(0, 3).map(n => { const v = Number(n) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r + 0.7152 * g + 0.0722 * b };
      let valid = true;
      for (const theme of [false, true]) { root.classList.toggle('dark', theme); for (let i = 0; i < 8; i++) { sample.className = 'workspace-button workspace-profile workspace-tint-' + i; const style = getComputedStyle(sample), a = luminance(style.color), b = luminance(style.backgroundColor); valid = valid && (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5; } }
      root.classList.toggle('dark', dark); sample.remove(); return valid;
    })()`), 'Workspace profile tints lack contrast in light or dark mode')
    await page('window.savedAgentSection = document.querySelector(\'[data-slot="agent-section"]\'); window.savedAgentSection.remove()')
    await waitFor('pinned-only rail', async () => await shellPage(`JSON.stringify(Array.from(document.querySelectorAll('#workspace-rail button'), b => b.dataset.workspace)) === JSON.stringify(['pinned', 'all'])`))
    await page('document.querySelector("#workspace-fixture").append(window.savedAgentSection)')
    await waitFor('profiles restored to rail', () => data.hermes.profiles?.length === 2)
    await page('window.savedPinnedSection = document.querySelector(\'[data-slot="pinned-section"]\'); window.savedPinnedSection.remove()')
    await waitFor('profiles-only rail', async () => await shellPage(`JSON.stringify(Array.from(document.querySelectorAll('#workspace-rail button'), b => b.dataset.workspace)) === JSON.stringify(['profile:personal · This device', 'profile:work · This device', 'all'])`))
    await page('document.querySelector("#workspace-fixture").prepend(window.savedPinnedSection)')
    await waitFor('pinned restored to rail', async () => await shellPage('!!document.querySelector(\'[data-workspace="pinned"]\')'))
    await page(`(() => { const section = document.querySelector('[data-slot="agent-section"]'); for (let i = 0; i < 16; i++) { const group = document.createElement('div'); group.dataset.slot = 'agent-group'; group.setAttribute('aria-label', 'extra ' + i); section.append(group); } })()`)
    const originalSize = win.getSize()
    win.setSize(760, 548)
    await waitFor('scrollable workspace rail', async () => await shellPage(`(() => { const rail = document.querySelector('#workspace-rail'), bottom = document.querySelector('.rail-bottom'), outer = document.querySelector('#rail'); return rail.querySelectorAll('button').length === 20 && rail.scrollHeight > rail.clientHeight && bottom.getBoundingClientRect().bottom <= outer.getBoundingClientRect().bottom && rail.querySelector('[data-workspace="profile:extra 6"]').title === 'extra 6 (⌘⌥9)' && rail.querySelector('[data-workspace="profile:extra 7"]').title === 'extra 7' })()`))
    win.setSize(originalSize[0], originalSize[1])
    await page('document.querySelectorAll(\'[aria-label^="extra "]\').forEach(el => el.remove())')
    await waitFor('original profiles restored', () => data.hermes.profiles?.length === 2)
    await new Promise(resolve => setTimeout(resolve, 100))
    const workspaceUpdates = await shellPage('window.workspaceUpdates')
    await page('document.body.setAttribute("data-unrelated-mutation", "true")')
    await new Promise(resolve => setTimeout(resolve, 100))
    assert(await shellPage('window.workspaceUpdates') === workspaceUpdates, 'Unchanged workspace scan sent a duplicate snapshot')
    await shellPage('window.mira.action("workspace", "profile:personal · This device")')
    await waitFor('profile filtering and expansion', async () => await page(`(() => {
      const groups = document.querySelectorAll('[data-slot="agent-group"]');
      return document.documentElement.getAttribute('data-mira-workspace-mode') === 'profile' && groups[0].getAttribute('data-mira-workspace-match') === 'true' && getComputedStyle(groups[0]).display !== 'none' && getComputedStyle(groups[1]).display === 'none' && getComputedStyle(document.querySelector('[data-slot="pinned-section"]')).display === 'none' && groups[0].querySelector('button').getAttribute('aria-expanded') === 'true';
    })()`))
    await waitFor('profile shell filter', async () => (await shellPage('window.workspaceState.workspaceFilter')) === 'profile:personal · This device')
    await page('window.missingGroup = document.querySelector(\'[aria-label="personal · This device"]\'); window.missingGroup.remove()')
    await waitFor('missing profile fallback', async () => await page('!document.documentElement.hasAttribute("data-mira-workspace-mode") && getComputedStyle(document.querySelector(\'[data-slot="agent-group"]\')).display !== "none"') && (await shellPage('window.workspaceState.workspaceFilter')) === 'all')
    await page('document.querySelector(\'[data-slot="agent-section"]\').prepend(window.missingGroup)')
    await waitFor('profile reappears', async () => await page('document.documentElement.getAttribute("data-mira-workspace-mode") === "profile"') && (await shellPage('window.workspaceState.workspaceFilter')) === 'profile:personal · This device')
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'P', modifiers: ['meta', 'alt'] }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'P', modifiers: ['meta', 'alt'] })
    await waitFor('pinned shortcut', async () => await page('document.documentElement.getAttribute("data-mira-workspace-mode") === "pinned" && document.querySelector(\'[data-slot="pinned-section"]\').getAttribute("data-open") === "true" && getComputedStyle(document.querySelector(\'[data-slot="agent-section"]\')).display === "none"'))
    shellWC.sendInputEvent({ type: 'keyDown', keyCode: '2', modifiers: ['meta', 'alt'] }); shellWC.sendInputEvent({ type: 'keyUp', keyCode: '2', modifiers: ['meta', 'alt'] })
    await waitFor('profile shortcut from shell', async () => (await shellPage('window.workspaceState.workspaceFilter')) === 'profile:work · This device' && await page('document.querySelectorAll(\'[data-slot="agent-group"]\')[1].getAttribute("data-mira-workspace-match") === "true"'))
    wc.sendInputEvent({ type: 'keyDown', keyCode: '0', modifiers: ['meta', 'alt'] }); wc.sendInputEvent({ type: 'keyUp', keyCode: '0', modifiers: ['meta', 'alt'] })
    await waitFor('all shortcut', async () => await page('!document.documentElement.hasAttribute("data-mira-workspace-mode") && !document.querySelector("[data-mira-workspace-match]")'))
    await page(`(() => {
      document.querySelector('[data-nav-spot="cron"]').click();
      const group = document.querySelector('[aria-label="personal · This device"]'); group.querySelector('button').setAttribute('aria-expanded', 'false'); group.remove();
      document.querySelector('[data-nav-spot="chat"]').addEventListener('click', () => setTimeout(() => document.querySelector('[data-slot="agent-section"]').prepend(group), 100), { once: true });
    })()`)
    await shellPage('window.mira.action("workspace", "profile:personal · This device")')
    await waitFor('delayed profile after returning to chat', async () => await page('location.hash === "#/" && document.documentElement.getAttribute("data-mira-workspace-mode") === "profile" && document.querySelector(\'[aria-label="personal · This device"] button\')?.getAttribute("aria-expanded") === "true"'))
    await page(`(() => {
      document.querySelector('[data-nav-spot="cron"]').click();
      const pinned = document.querySelector('[data-slot="pinned-section"]'); pinned.setAttribute('data-open', 'false'); pinned.remove();
      document.querySelector('[data-nav-spot="chat"]').addEventListener('click', () => setTimeout(() => document.querySelector('#workspace-fixture').prepend(pinned), 100), { once: true });
    })()`)
    await shellPage('window.mira.action("workspace", "pinned")')
    await waitFor('delayed pinned after returning to chat', async () => await page('location.hash === "#/" && document.querySelector(\'[data-slot="pinned-section"]\')?.getAttribute("data-open") === "true"'))
    await shellPage('window.mira.action("workspace", "profile:personal · This device")')
    await waitFor('profile selected before reload', async () => await page('document.documentElement.getAttribute("data-mira-workspace-mode") === "profile"'))
    assert(data.stripKey === workspaceStyleKey, 'Workspace switching reinserted styles')
    await page('document.querySelector(\'[data-nav-spot="cron"]\').click()')
    await waitFor('route before workspace reload', () => data.url.endsWith('#/cron'))
    wc.reload()
    await waitFor('workspace reload', () => !wc.isLoading() && data.url.endsWith('#/cron') && data.hermes.singleTitle === 'Robot scene graphs')
    assert(await page('document.querySelector("[data-slot=portal-status-bar] span").hidden && !!document.querySelector("[data-slot=portal-status-bar-toggle]").offsetHeight'), 'Status bar collapse did not persist')
    await page(`localStorage.removeItem('hermes.desktop.portalStatusBar.v1')`)
    await page(workspaceFixture)
    await waitFor('restored workspace after reload', async () => await page('location.hash === "#/cron" && document.documentElement.getAttribute("data-mira-workspace-mode") === "profile" && document.querySelector(\'[aria-label="personal · This device"]\').getAttribute("data-mira-workspace-match") === "true"'))
    await shellPage('window.mira.action("workspace", "pinned")')
    await waitFor('pinned selected before reload', async () => await page('location.hash === "#/" && document.documentElement.getAttribute("data-mira-workspace-mode") === "pinned"'))
    await page('document.querySelector(\'[data-nav-spot="cron"]\').click()')
    await waitFor('route before pinned reload', () => data.url.endsWith('#/cron'))
    wc.reload()
    await waitFor('pinned reload', () => !wc.isLoading() && data.url.endsWith('#/cron') && data.hermes.singleTitle === 'Robot scene graphs')
    assert(await page('!!document.querySelector("[data-slot=portal-status-bar] span").offsetHeight'), 'Missing status bar after preference reset')
    await page(workspaceFixture)
    await waitFor('restored pinned after reload', async () => await page('location.hash === "#/cron" && document.documentElement.getAttribute("data-mira-workspace-mode") === "pinned" && getComputedStyle(document.querySelector(\'[data-slot="agent-section"]\')).display === "none"') && (await shellPage('window.workspaceState.workspaceFilter')) === 'pinned')
    await shellPage('window.mira.action("workspace", "all")')
    await waitFor('workspace reset', async () => await page('location.hash === "#/" && !document.documentElement.hasAttribute("data-mira-workspace-mode")'))
    await page(`(() => {
      const group = document.querySelectorAll('[data-slot="agent-group"]')[1];
      const add = document.createElement('button'); add.className = 'portal-agent-new';
      add.setAttribute('aria-expanded', 'false');
      add.onclick = () => window.createdChat = true;
      group.firstElementChild.prepend(add);
      group.querySelector('.portal-agent-collapse').addEventListener('click', () => setTimeout(() => {
        const row = document.createElement('div'); row.dataset.sessionKey = 'late';
        row.onclick = () => window.selectedLateChat = true; group.append(row);
      }, 450), { once: true });
    })()`)
    await clickWorkspace('profile:work · This device')
    await waitFor('hydrated profile row', () => page('window.selectedLateChat'))
    assert(!await page('window.createdChat'), 'Profile created a chat during hydration')
    await clickWorkspace('all')
    await page('document.querySelector("#workspace-fixture").remove()')
    await waitFor('workspace fixture removed', () => data.hermes.profiles?.length === 0 && data.hermes.hasPinned === false)
    await waitFor('empty workspace rail hidden', async () => await shellPage('document.querySelector("#workspace-rail").hidden && document.querySelector("#workspace-divider").hidden'))
    const nonce = await page('window.__bootNonce')
    const unchanged = async () => assert(await page('window.__bootNonce') === nonce, 'The Hermes page reloaded unexpectedly')
    assert(wc.session === session.fromPartition('persist:mira'), 'Incorrect session')
    assert(await page('window.notificationHookReady === true'), 'Notification hook was not installed before page scripts')
    await waitFor('default hidden nav', async () => await page('document.querySelector("[data-slot=global-nav]").getBoundingClientRect().right <= 0'))
    await waitFor('single chat title', async () => JSON.stringify(await shellTabs()) === JSON.stringify(['Robot scene graphs']))
    await waitFor('single chat collapsed', async () => await page('document.querySelector("[data-slot=portal-session-tab]").getBoundingClientRect().height === 0 && document.querySelector("#header").getBoundingClientRect().height === 0 && document.querySelector("#tool-strip").getBoundingClientRect().height > 0'))
    await page('document.querySelector(".portal-session-tab-title").textContent = "Hermes"')
    await waitFor('single chat title matching app name', async () => (await shellTabs())[0] === 'Hermes')
    await page('window.fixtureRender()')
    await waitFor('restored single chat title', async () => (await shellTabs())[0] === 'Robot scene graphs')
    await page('document.querySelector(\'[data-session-key="42"] [data-slot="row-button"]\').click()')
    await waitFor('single row replaces single chat', async () => data.hermes.tabs.length === 0 && (await shellTabs())[0] === 'm365 proxy')
    assert(await page(`!chats.offsetWidth && document.querySelector('[aria-label="Show right sidebar"]').offsetWidth > 0`), 'Duplicate chats control or missing right sidebar control')
    await page('window.beforeChats = window.navClicks.length')
    const clickChats = () => shellPage(`document.querySelector('[data-route="/"]').click()`)
    const toggleChats = () => shellPage('document.querySelector("#toggle-chats").click()')
    const checkChats = (open: boolean) => waitFor(`chats sidebar open=${open}`, async () =>
      await page('!sidebar.hidden') === open && await shellPage('document.querySelector("#toggle-chats").title') === `${open ? 'Hide' : 'Show'} chats (⌘\\)`)
    await checkChats(true)
    await clickChats()
    await toggleChats()
    await checkChats(false)
    await toggleChats()
    await checkChats(true)
    wc.sendInputEvent({ type: 'keyDown', keyCode: '\\', modifiers: ['meta'] })
    wc.sendInputEvent({ type: 'keyUp', keyCode: '\\', modifiers: ['meta'] })
    await checkChats(false)
    await clickChats()
    await checkChats(true)
    assert(await page('window.navClicks.length === window.beforeChats && next === 0 && tabs.length === 1 && tabs[0].title === "m365 proxy" && window.gestures.length === 1'), 'Chats rail disturbed the selected conversation')
    await page('window.fixtureReset()')
    await waitFor('reset single chat', async () => (await shellTabs())[0] === 'Robot scene graphs')
    await page('document.querySelector("#header").append(document.createElement("button"))')
    await waitFor('header controls retained', async () => await page('document.querySelector("#header").getBoundingClientRect().height > 0'))
    await page('document.querySelector("#header > button").remove()')
    await shellPage('document.querySelector("#preferences").click()')
    await waitFor('preferences', () => instance.prefsOpen())
    await shellPage('document.querySelector("#hide-inner-nav").click()')
    await waitFor('visible nav toggle', async () => await page('document.querySelector("[data-slot=global-nav]").getBoundingClientRect().right > 0'))
    await shellPage('document.querySelector("#hide-inner-nav").click()')
    await waitFor('hidden nav toggle', async () => await page('document.querySelector("[data-slot=global-nav]").getBoundingClientRect().right <= 0'))
    await shellPage('document.querySelector("#close-preferences").click()')
    await shellPage('document.querySelector("#new-tab").click()')
    await waitFor('single plus creates two tabs', () => data.hermes.tabs.length === 2 && data.hermes.tabs[1].active)
    await waitFor('plus mirrored', async () => JSON.stringify(await shellTabs()) === JSON.stringify(['Robot scene graphs', 'New chat 1']))
    await waitFor('multi strip collapsed', async () => await page('document.querySelector("#chat-strip").getBoundingClientRect().height === 0 && document.querySelector("#header").getBoundingClientRect().height === 0'))
    await unchanged()
    await shellPage('document.querySelector(\'[data-tab-id="session:new1"] .tab-close\').click()')
    await waitFor('return to single', () => data.hermes.tabs.length === 0 && data.hermes.singleTitle === 'Robot scene graphs')
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'T', modifiers: ['meta'] }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'T', modifiers: ['meta'] })
    await waitFor('Cmd+T from single', () => data.hermes.tabs.length === 2 && data.hermes.tabs[1].title === 'New chat 2')
    await unchanged()
    await waitFor('new tab rendered', async () => (await shellTabs()).includes('New chat 2'))
    await shellPage('document.querySelector(\'[data-tab-id="session:new2"] .tab-close\').click()')
    await waitFor('single after close', () => data.hermes.tabs.length === 0)
    await shellPage('document.querySelector(".tab-blank").dispatchEvent(new MouseEvent("dblclick", {bubbles:true}))')
    await waitFor('double click tab bar', () => data.hermes.tabs.length === 2 && data.hermes.tabs[1].title === 'New chat 3')
    await shellPage('document.querySelectorAll(".tab")[0].click()')
    await waitFor('switch tab', () => data.hermes.tabs[0]?.active === true)
    await page('document.querySelector(\'[data-tree-tab="workspace"]\').setAttribute("aria-label", "Renamed chat"); const l=document.querySelector("#list"); l.prepend(l.lastElementChild)')
    await waitFor('rename and reorder', async () => JSON.stringify(await shellTabs()) === JSON.stringify(['New chat 3', 'Renamed chat']))
    await page('window.fixtureRender()')
    await waitFor('original tab order', async () => JSON.stringify(await shellTabs()) === JSON.stringify(['Robot scene graphs', 'New chat 3']))
    await page('document.querySelector(\'[data-session-key="42"] [data-slot="row-button"] span\').click()')
    await waitFor('single row replaces active', () => data.hermes.tabs.length === 2 && data.hermes.tabs[0].title === 'm365 proxy')
    assert(await page('window.gestures.at(-1).newTab === false'), 'Single click opened a new tab')
    await page('const row99 = document.querySelector(\'[data-session-key="99"] [data-slot="row-button"]\'); row99.dispatchEvent(new MouseEvent("click", {bubbles:true,cancelable:true,button:0,detail:1})); row99.dispatchEvent(new MouseEvent("click", {bubbles:true,cancelable:true,button:0,detail:2})); row99.dispatchEvent(new MouseEvent("dblclick", {bubbles:true,cancelable:true,button:0,detail:2}))')
    await waitFor('double click opens new tab', () => data.hermes.tabs.length === 3 && data.hermes.tabs[2].title === 'Another chat')
    assert(await page('window.gestures.at(-1).meta === true'), 'Double click did not dispatch Cmd+Click')
    await page('document.querySelector(\'[data-session-key="42"] button\').dispatchEvent(new MouseEvent("dblclick", {bubbles:true, cancelable:true}))')
    assert(await page('window.gestures.length === 4'), 'Row action was treated as a chat double-click')
    await page('document.querySelector(\'[data-session-key="42"] [data-slot="row-button"]\').dispatchEvent(new MouseEvent("click", {bubbles:true,cancelable:true,metaKey:true,button:0}))')
    await waitFor('Cmd+click opens tab', () => data.hermes.tabs.length === 4)
    await page('document.querySelector(\'[data-session-key="99"] [data-slot="row-button"]\').dispatchEvent(new MouseEvent("auxclick", {bubbles:true,cancelable:true,button:1}))')
    await waitFor('middle click opens tab', () => data.hermes.tabs.length === 5)
    await unchanged()
    await page('document.querySelector(\'[data-tree-tab="session:new3"] [data-slot="pane-tab-close"]\').remove()')
    await shellPage('document.querySelector(\'[data-tab-id="session:new3"] .tab-close\').click()')
    await waitFor('Delete close fallback', () => data.hermes.tabs.length === 4)
    command('tab-1'); await waitFor('Cmd+1 target', () => data.hermes.tabs[0].active === true)
    command('close-tab'); await new Promise(resolve => setTimeout(resolve, 50)); assert(data.hermes.tabs.length === 4, 'Pinned tab was closed')
    command('tab-9'); await waitFor('last tab', () => data.hermes.tabs[3].active === true)
    command('previous-tab'); await waitFor('previous tab', () => data.hermes.tabs[2].active === true)
    for (const [route, spot] of [['/profiles', 'profiles'], ['/connections', 'capabilities'], ['/capabilities', 'market'], ['/artifacts', 'artifacts'], ['/cron', 'cron'], ['/', 'chat']]) {
      await shellPage(`document.querySelector('[data-route="${route}"]').click()`)
      await waitFor(`rail ${route}`, async () => await page('window.navClicks.at(-1)') === spot && await page('location.hash') === `#${route}` && await shellPage(`document.querySelector('[data-route="${route}"]').classList.contains('active')`))
    }
    await unchanged()
    assert(await page('!document.querySelector(\'[aria-label="Hermes Market"]\').hasAttribute("data-nav-spot")'), 'Market fixture incorrectly has a nav spot')
    await page('window.savedMarket = document.querySelector(\'[aria-label="Hermes Market"]\'); window.savedMarket.remove()')
    await shellPage('document.querySelector(\'[data-route="/capabilities"]\').click()')
    await waitFor('market hash fallback', () => data.url.endsWith('#/capabilities'))
    await page('document.querySelector(\'[data-slot="global-nav"]\').append(window.savedMarket); window.savedConnections = document.querySelector(\'[aria-label="Connections"]\'); window.savedConnections.remove()')
    await shellPage('document.querySelector(\'[data-route="/connections"]\').click()')
    await waitFor('connections hash fallback', () => data.url.endsWith('#/connections'))
    await page('document.querySelector(\'[data-slot="global-nav"]\').append(window.savedConnections)')
    let cmdKAllowed = false
    wc.once('before-input-event', (event, input) => { cmdKAllowed = input.key.toLowerCase() === 'k' && input.meta && !event.defaultPrevented })
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'K', modifiers: ['meta'] }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'K', modifiers: ['meta'] })
    await waitFor('Cmd+K passthrough', () => cmdKAllowed)
    await shellPage('document.querySelector(\'[data-route="/cron"]\').click()')
    await waitFor('non-chat hides tab strip', async () => data.url.endsWith('#/cron') && data.hermes.tabs.length === 0 && await page('!document.querySelector("#chat-strip") && !document.querySelector("[data-slot=portal-session-tab]")'))
    command('new-tab')
    await waitFor('optimistic pending tab', async () => await shellPage('!!document.querySelector(\'[data-tab-id="__pending_new__"].active .spinner\')'))
    await waitFor('new tab after returning to chat', () => data.hermes.tabs.length === 5 && data.hermes.tabs[4].active && !data.pendingNewTab)
    assert(await shellPage('!document.querySelector(\'[data-tab-id="__pending_new__"]\')'), 'Pending new tab did not clear after real tab arrived')
    assert(await page('window.navClicks.at(-1) === "chat" && location.hash === "#/"'), 'New tab did not return to chat')
    await page('window.navClicksBeforeShortcut = window.navClicks.length; document.querySelector("#chat-strip button[aria-label]")?.remove()')
    await shellPage('document.querySelector("#new-tab").click()')
    await waitFor('new tab via Cmd+Ctrl+T without clicking chat nav', () => data.hermes.tabs.length === 6 && data.hermes.tabs[5].active)
    assert(await page('window.shortcutNewTabCount === 1 && window.navClicks.length === window.navClicksBeforeShortcut'), 'New tab on chat route clicked chat nav instead of dispatching shortcut')
    await shellPage('document.querySelector(\'[data-route="/settings"]\').click()')
    await waitFor('settings hash fallback', () => data.url.endsWith('#/settings'))
    await unchanged()
    const target = `${state.baseUrl}/popup?source=chat#/session/42`
    const firstUrl = wc.getURL()
    await page(`window.open(${JSON.stringify(target)}, '_blank')`)
    await waitFor('second window', () => windows.size === 2)
    const second = [...windows].find(item => item !== instance)!
    const parentBounds = win.getBounds(), childBounds = second.win.getBounds()
    assert(childBounds.x === parentBounds.x + 28 && childBounds.y === parentBounds.y + 28, 'Second window is not offset from its parent')
    await waitFor('second window URL', () => !second.data.view.webContents.isLoading() && second.data.view.webContents.getURL() === target)
    assert(second.data.view.webContents.session === wc.session, 'Windows do not share the Mira session')
    assert(wc.getURL() === firstUrl, 'Popup replaced the original URL')
    await unchanged()
    await waitFor('second shell', () => !second.win.webContents.isLoading() && second.data.hermes.singleTitle === 'Robot scene graphs')
    await page(workspaceFixture)
    await second.data.view.webContents.executeJavaScript(workspaceFixture)
    await waitFor('workspace discovery in both windows', () => data.hermes.profiles?.length === 2 && second.data.hermes.profiles?.length === 2)
    await second.win.webContents.executeJavaScript('window.mira.action("workspace", "profile:work · This device")')
    await waitFor('shared workspace without navigation', async () => await page('document.documentElement.getAttribute("data-mira-workspace-mode") === "profile" && document.querySelectorAll(\'[data-slot="agent-group"]\')[1].getAttribute("data-mira-workspace-match") === "true"') && await second.data.view.webContents.executeJavaScript('document.documentElement.getAttribute("data-mira-workspace-mode") === "profile"'))
    assert(wc.getURL() === firstUrl, 'Changing another window workspace navigated this window')
    await second.win.webContents.executeJavaScript('window.mira.action("workspace", "all")')
    await waitFor('shared workspace reset', async () => await page('!document.documentElement.hasAttribute("data-mira-workspace-mode")'))
    await page('document.querySelector("#workspace-fixture").remove()')
    await second.data.view.webContents.executeJavaScript('document.querySelector("#workspace-fixture").remove()')
    await second.win.webContents.executeJavaScript('document.querySelector(\'[data-route="/cron"]\').click()')
    await waitFor('second window non-chat route', () => second.data.url.endsWith('#/cron'))
    await second.win.webContents.executeJavaScript('document.querySelector("#new-tab").click()')
    await waitFor('second window single chat restored and new tab opened', () => second.data.hermes.tabs.length === 2)
    assert(second.data.url.endsWith('#/'), 'Second window did not navigate back to chat')
    assert(data.hermes.tabs.length === 6, 'Second window action affected first window')
    const newWindowItem = Menu.getApplicationMenu()?.getMenuItemById('new-window')
    assert(newWindowItem?.accelerator === 'CommandOrControl+N', 'New Window menu shortcut missing')
    const secondWC = second.data.view.webContents
    second.win.close()
    await waitFor('second window cleanup', () => windows.size === 1 && second.win.isDestroyed() && secondWC.isDestroyed())
    assert(!win.isDestroyed() && wc.getURL() === firstUrl, 'Closing second window affected first')
    newWindowItem!.click(null, win, shellWC)
    await waitFor('new window menu action', () => windows.size === 2)
    const menuWindow = [...windows].find(item => item !== instance)!
    await waitFor('menu window loaded', () => menuWindow.data.view.webContents.getURL() === routeUrl(state.baseUrl))
    menuWindow.win.close()
    await waitFor('menu window cleanup', () => windows.size === 1)
    await unchanged()
    safeLoad(wc, `${state.baseUrl}/offline/#/cron`)
    await waitFor('error page', () => !!data?.failedUrl && wc.getURL().startsWith('file:') && !wc.isLoading())
    assert(await page('!!document.querySelector("#retry") && !!document.querySelector("#change-server")'), 'Error page controls missing')
    goOnline(); await page('window.dispatchEvent(new Event("online"))')
    await waitFor('online retry', () => !data?.failedUrl && wc.getURL().includes('/offline/') && !wc.isLoading())
    assert(offlineRequests() >= 2, 'The failed page was not retried')
    // Kanban: navigating to /kanban clicks the kanban nav spot and sets the hash (capture fresh nonce after the offline reload)
    const kanbanNonce = await page('window.__bootNonce')
    await shellPage('document.querySelector(\'[data-route="/kanban"]\').click()')
    await waitFor('kanban route', async () => data.url.endsWith('#/kanban') && await page('window.navClicks.at(-1) === "kanban" && location.hash === "#/kanban"') && await shellPage('document.querySelector(\'[data-route="/kanban"]\').classList.contains("active")'))
    assert(await page('window.__bootNonce') === kanbanNonce, 'Kanban navigation reloaded the page')
    // Navigate back to chat for notification assertions — click rail [data-route="/"] (exercises isOnChatRoute + navigate('/'))
    await shellPage('document.querySelector(\'[data-route="/"]\').click()')
    await waitFor('back to chat after kanban', async () => data.url.endsWith('#/') && await page('location.hash === "#/"') && await shellPage('document.querySelector(\'[data-route="/"]\').classList.contains("active")'))
    // Notifications: unread count flows from fixture into shell snapshot and badge
    await waitFor('notification count in snapshot', () => data.hermes.notificationCount === 3)
    await waitFor('notifications badge rendered', async () => await shellPage('document.querySelector("#notifications-btn .notif-badge")?.textContent === "3"'))
    await shellPage('document.querySelector("#notifications-btn").click()')
    await waitFor('notification tray inside viewport', async () => {
      const result = await page(`(() => {
        const r = document.querySelector('[data-slot=notification-tray]')?.getBoundingClientRect()
        if (!r) return false
        return !!(r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight)
      })()`)
      return !!result
    })
    // --- Sidebar sites smoke: real rail click, Basic Auth prompt, real z-order, return without reload ---
    state.sites = [{ id: '__smoke_site__', label: 'Smoke Site', url: `http://127.0.0.1:${sitePort}/protected` }]
    installMenu()
    instance.update()
    const bootNonceBeforeSite = await page('window.__bootNonce')
    const topView = () => instance.win.contentView.children.at(-1)
    const siteButton = `document.querySelector('#sites-rail [data-site-id="__smoke_site__"]')`
    await waitFor('site rail button', async () => await shellPage(`!!${siteButton} && !document.querySelector('#sites-rail').hidden`))
    await shellPage(`${siteButton}.click()`)
    await waitFor('basic auth prompt', async () => !!activeAuthPrompt && !activeAuthPrompt.isDestroyed() && !activeAuthPrompt.webContents.isLoading()
      && await activeAuthPrompt.webContents.executeJavaScript('!!window.authPrompt && !!document.getElementById("ok")'))
    await activeAuthPrompt!.webContents.executeJavaScript('document.getElementById("u").value = "smoke"; document.getElementById("p").value = "smoke-pass"; document.getElementById("r").checked = false; document.getElementById("ok").click(); true')
    await waitFor('site view on top and authenticated', async () => {
      const top = topView()
      if (!(top instanceof WebContentsView) || top === data.view) return false
      const swc = top.webContents
      return !swc.isLoading() && swc.getURL().endsWith(`:${sitePort}/protected`) && await swc.executeJavaScript('document.body?.id === "smoke-site"')
    })
    await waitFor('site button active', async () => await shellPage(`${siteButton}.classList.contains('active')`))
    assert(instance.activeSiteId() === '__smoke_site__', 'Site view not marked active')
    await shellPage(`document.querySelector('[data-route="/kanban"]').click()`)
    await waitFor('hermes view back on top', async () => topView() === data.view && !instance.activeSiteId() && await shellPage(`!${siteButton}.classList.contains('active')`))
    assert(await page('window.__bootNonce') === bootNonceBeforeSite, 'Site view switch reloaded the Hermes page')
    console.log('SMOKE PASS: workspace rail/discovery/filtering/shortcuts/reload, chat tabs, row gestures, rail navigation, kanban route, notifications bell, independent windows, offline retry, sidebar sites')
    clearTimeout(timeout); closeServer(); app.exit(0)
  } catch (error) {
    console.error('SMOKE FAILED:', error)
    try { console.error('Smoke page state:', data.url, data.hermes, await data.view.webContents.executeJavaScript('({hash: location.hash, nav: window.navClicks, header: document.querySelector("#header")?.innerHTML})')) } catch { /* page may have gone away */ }
    app.exit(1)
  }
}

app.whenReady().then(async () => {
  statePath = join(app.getPath('userData'), 'state.json'); state = loadState(statePath)
  credPath = join(app.getPath('userData'), 'site-credentials.json'); loadCreds()
  let smokeServer: ReturnType<typeof createServer> | undefined
  let smokeSiteServer: ReturnType<typeof createServer> | undefined
  let smokeOffline = true, smokeOfflineRequests = 0, smokeSitePort = 0
  if (smoke) {
    process.on('uncaughtException', error => { console.error('SMOKE FAILED: uncaught exception', error); app.exit(1) })
    process.on('unhandledRejection', error => { console.error('SMOKE FAILED: unhandled rejection', error); app.exit(1) })
    smokeServer = createServer((request, response) => {
      if (request.url?.startsWith('/offline/')) { smokeOfflineRequests++; if (smokeOffline) { response.destroy(); return } }
      response.writeHead(200, { 'Content-Type': 'text/html' }); response.end(smokeFixture)
    })
    await new Promise<void>((resolve, reject) => { smokeServer!.once('error', reject); smokeServer!.listen(0, '127.0.0.1', resolve) })
    const address = smokeServer.address()
    if (!address || typeof address === 'string') throw new Error('Could not start smoke server')
    state.baseUrl = `http://127.0.0.1:${address.port}`; state.tabs = [routeUrl(state.baseUrl)]; state.activeIndex = 0
    // Second server for site smoke (with a Basic Auth protected route)
    smokeSiteServer = createServer((request, response) => {
      if (request.url === '/protected') {
        const auth = request.headers['authorization']
        if (!auth || !auth.startsWith('Basic ')) {
          response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Smoke Site"', 'Content-Type': 'text/html' })
          response.end('<html><body>Unauthorized</body></html>'); return
        }
      }
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.end('<html><body id="smoke-site">Smoke Site OK</body></html>')
    })
    await new Promise<void>((resolve, reject) => { smokeSiteServer!.once('error', reject); smokeSiteServer!.listen(0, '127.0.0.1', resolve) })
    const siteAddress = smokeSiteServer.address()
    if (!siteAddress || typeof siteAddress === 'string') throw new Error('Could not start smoke site server')
    smokeSitePort = siteAddress.port
    // Sites are added to state just before the site smoke assertions to avoid affecting layout tests
  }
  nativeTheme.themeSource = state.theme
  const allowed = new Set(['media', 'notifications', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen'])
  const shared = session.fromPartition('persist:mira')
  shared.setPermissionCheckHandler((wc, permission, origin) => (!wc || !!fromApp(wc)) && sameOrigin(origin, state.baseUrl) && allowed.has(permission))
  shared.setPermissionRequestHandler((wc, permission, callback, details) => callback(!!fromApp(wc) && sameOrigin(details.requestingUrl, state.baseUrl) && sameOrigin(wc.getURL(), state.baseUrl) && allowed.has(permission)))
  ipcMain.on('shell:action', (event, action: string, payload: unknown) => {
    const owner = fromShell(event.sender)
    if (!owner) return
    if (action === 'ready') owner.update()
    else if (action === 'navigate' && payload && typeof payload === 'object') { const value = payload as { route?: unknown }; if (typeof value.route === 'string') owner.navigate(value.route) }
    else if (action === 'select-tab' && typeof payload === 'string') owner.select(payload)
    else if (action === 'close-tab' && typeof payload === 'string') owner.closeTab(payload)
    else if (action === 'workspace' && typeof payload === 'string') owner.setWorkspace(normalizeWorkspaceFilter(payload))
    else if (action === 'tab-menu' && typeof payload === 'string') owner.tabMenu(payload)
    else if (action === 'hide-inner-nav' && typeof payload === 'boolean') { state.hideInnerNav = payload; for (const item of windows) { item.applyCSS(); item.update() } scheduleSave() }
    else if (action === 'online') owner.online()
    else if (action === 'show-site' && typeof payload === 'string') owner.showSite(payload)
    else if (action === 'show-hermes') owner.showHermes()
    else if (['new-tab', 'toggle-chats', 'notifications', 'back', 'forward', 'reload', 'preferences'].includes(action)) owner.command(action)
  })
  ipcMain.handle('shell:preferences', (event, value: unknown) => {
    const owner = fromShell(event.sender)
    if (!owner || !value || typeof value !== 'object') return 'Invalid preferences.'
    const input = value as Record<string, unknown>
    let base: string
    try { if (typeof input.baseUrl !== 'string') throw new Error(); base = normalizeBaseUrl(input.baseUrl) } catch { return 'Enter a valid HTTP or HTTPS server URL without credentials.' }
    if (typeof input.sidebarVisible !== 'boolean' || typeof input.hideInnerNav !== 'boolean' || !['system', 'light', 'dark'].includes(String(input.theme))) return 'Invalid preferences.'
    const old = state.baseUrl
    state.baseUrl = base; state.sidebarVisible = input.sidebarVisible; state.hideInnerNav = input.hideInnerNav; state.theme = input.theme as Theme
    if (Array.isArray(input.sites)) { state.sites = sanitizeSites(input.sites); installMenu() }
    nativeTheme.themeSource = state.theme
    for (const item of windows) {
      const data = item.data
      if (base !== old && (sameOrigin(data.url, old) || data.failedUrl)) { const url = routeUrl(base, routeFromUrl(data.url)); data.url = url; data.failedUrl = undefined; data.retryOnOnline = false; safeLoad(data.view.webContents, url) }
      else item.applyCSS()
      item.layout()
    }
    owner.togglePrefs(false); persist(); return null
  })
  ipcMain.on('tab:hermes-tabs', (event, value: unknown) => {
    const owner = fromApp(event.sender)
    if (!owner || !sameOrigin(event.sender.getURL(), state.baseUrl) || !isHermesSnapshot(value)) return
    const pending = owner.data.pendingNewTab
    if (pending) {
      const hasNew = value.tabs.some(tab => !pending.knownIds.has(tab.id))
      const activeId = value.tabs.find(tab => tab.active)?.id
      const switched = !!activeId && activeId !== pending.prevActiveId
      if (hasNew || switched) clearPendingNewTab(owner.data)
    }
    owner.data.hermes = value; owner.update()
    if (process.platform === 'darwin' && app.dock && !smoke) {
      const count = Math.max(0, ...[...windows].map(w => w.data.hermes.notificationCount ?? 0))
      app.dock.setBadge(count > 0 ? String(count) : '')
    }
  })
  ipcMain.on('tab:open-link', (event, url: unknown) => { if (typeof url === 'string') fromApp(event.sender)?.openLink(url) })
  ipcMain.on('tab:retry', event => { const owner = fromApp(event.sender); if (owner?.data.failedUrl && event.sender.getURL().startsWith('file:')) owner.retry() })
  ipcMain.on('tab:preferences', event => { const owner = fromApp(event.sender); if (owner?.data.failedUrl && event.sender.getURL().startsWith('file:')) { owner.togglePrefs(true); owner.win.show(); owner.win.focus() } })
  ipcMain.on('tab:online', event => fromApp(event.sender)?.online())
  ipcMain.on('tab:notification-click', event => { const owner = fromApp(event.sender); if (owner && sameOrigin(event.sender.getURL(), state.baseUrl)) { owner.win.show(); owner.win.focus(); owner.data.view.webContents.focus() } })
  nativeTheme.on('updated', () => { for (const item of windows) { item.win.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#252525' : '#f7f6f3'); item.update() } })
  installMenu(); const primary = createMiraWindow()
  if (smoke) void runSmoke(primary, () => { smokeOffline = false }, () => smokeOfflineRequests, () => { smokeServer?.close(); smokeSiteServer?.close() }, smokeSitePort)
}).catch(error => { console.error('Startup failed:', error); app.exit(1) })
app.on('before-quit', () => { quitting = true; clearTimeout(saveTimer); persist() })
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
app.on('activate', () => { const owner = focused(); if (owner) { owner.win.show(); owner.win.focus() } else createMiraWindow() })
