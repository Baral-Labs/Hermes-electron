import { contextBridge, ipcRenderer, webFrame } from 'electron'
import type { HermesSnapshot } from './tabs'
import { parseAgentGroupLabel, profileIdFromFilter, normalizeWorkspaceFilter, type HermesProfile, type WorkspaceFilter } from './workspaces'

// Hermes reads these atoms at module initialization. Simple omits both the
// status bar and plugin nav entries like Kanban; absence of the mode key selects Advanced.
// Migrate once per partition (including existing partitions) so both work out of the box.
if (location.protocol === 'https:' || location.protocol === 'http:') {
  try {
    const seeded = 'hermes.electron.advancedSeeded.v1'
    const bar = 'hermes.desktop.portalStatusBar.v1'
    const mode = 'hermes.desktop.interfaceMode.v1'
    if (!localStorage.getItem(seeded) || localStorage.getItem(bar) === null) {
      localStorage.setItem(seeded, '1')
      localStorage.setItem(bar, 'true')
      if (localStorage.getItem(mode) === 'simple') localStorage.removeItem(mode)
    }
  } catch { /* Storage may be disabled. */ }
}

contextBridge.exposeInMainWorld('miraTab', {
  notificationClick: () => ipcRenderer.send('tab:notification-click'),
  online: () => ipcRenderer.send('tab:online'),
  retry: () => ipcRenderer.send('tab:retry'),
  preferences: () => ipcRenderer.send('tab:preferences')
})

// Install before the page's own scripts so even early notifications get the click listener.
void webFrame.executeJavaScript(`(() => {
  if (window.__miraNotifications || !window.Notification) return;
  window.__miraNotifications = true;
  const Original = window.Notification;
  window.Notification = new Proxy(Original, { construct(target, args, newTarget) {
    const notification = Reflect.construct(target, args, newTarget);
    notification.addEventListener('click', () => window.miraTab?.notificationClick());
    return notification;
  }});
})()`).catch(() => {})

window.addEventListener('online', () => ipcRenderer.send('tab:online'))

const tabSelector = '[data-slot="pane-tab"][data-tree-tab]'
function primaryStrip(): HTMLElement | undefined {
  const strips = Array.from(document.querySelectorAll<HTMLElement>('[data-zone-tabstrip]')).filter(strip => {
    const list = strip.querySelector('[role="tablist"]')
    return list && list.getAttribute('aria-orientation') !== 'vertical' && strip.querySelector(tabSelector)
  })
  return strips.find(strip => strip.querySelector('[data-tree-tab="workspace"], [data-tree-tab^="session:"]'))
}
function tabElement(strip: HTMLElement | undefined, id: string): HTMLElement | null {
  return strip?.querySelector<HTMLElement>(`${tabSelector}[data-tree-tab="${CSS.escape(id)}"]`) ?? null
}
let lastSnapshot = ''
let scheduled = false
let currentWorkspace: WorkspaceFilter = 'all'
let pendingWorkspaceUntil = 0
function chatsButton() {
  // Prefer the header: the active global-nav destination can have the same label.
  return document.querySelector<HTMLButtonElement>('button:is([data-slot="portal-chats-toggle"], [data-slot="portal-simple-chats-toggle"])') ??
    document.querySelector<HTMLButtonElement>('button:is([aria-label="Hide chats"], [aria-label="Show chats"], [aria-label="Show sidebar"], [aria-label="Hide sidebar"]):not([data-nav-spot], [data-slot="global-nav"] *)')
}
function chatsOpen(button = chatsButton()): boolean | undefined {
  if (!button) return undefined
  return button.hasAttribute('aria-expanded') ? button.getAttribute('aria-expanded') === 'true' : button.ariaLabel?.startsWith('Hide')
}
function toggleChats() {
  const button = chatsButton()
  if (button) return button.click()
  // Hermes view.toggleSidebar defaults to Mod+B.
  const mac = navigator.platform.toLowerCase().includes('mac')
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }))
}
function showChats() {
  const button = chatsButton()
  if (chatsOpen(button) === false) button?.click()
}
const agentGroupSelector = '[data-slot="agent-group"]'
function agentGroupLabel(group: Element): string {
  return group.getAttribute('aria-label')?.trim() || group.querySelector('[data-slot="agent-heading"]')?.textContent?.trim() || ''
}
function matchingAgentGroup(filter: WorkspaceFilter): Element | undefined {
  const id = profileIdFromFilter(filter)
  if (!id) return undefined
  return Array.from(document.querySelectorAll(agentGroupSelector)).find(group => parseAgentGroupLabel(agentGroupLabel(group)).id === id)
}
function applyWorkspace(filter: WorkspaceFilter) {
  currentWorkspace = normalizeWorkspaceFilter(filter)
  const match = matchingAgentGroup(currentWorkspace)
  document.querySelectorAll(agentGroupSelector).forEach(group => {
    if (group === match) {
      if (group.getAttribute('data-mira-workspace-match') !== 'true') group.setAttribute('data-mira-workspace-match', 'true')
    } else if (group.hasAttribute('data-mira-workspace-match')) group.removeAttribute('data-mira-workspace-match')
  })
  const mode = currentWorkspace === 'all' ? null : currentWorkspace === 'pinned' ? 'pinned' : match ? 'profile' : null
  const root = document.documentElement
  if (mode && root.getAttribute('data-mira-workspace-mode') !== mode) root.setAttribute('data-mira-workspace-mode', mode)
  else if (!mode && root.hasAttribute('data-mira-workspace-mode')) root.removeAttribute('data-mira-workspace-mode')
}
function scan() {
  scheduled = false
  applyWorkspace(currentWorkspace)
  if (pendingWorkspaceUntil) activateWorkspace()
  const profiles: HermesProfile[] = Array.from(document.querySelectorAll(agentGroupSelector)).flatMap(group => {
    const ariaLabel = agentGroupLabel(group)
    if (!ariaLabel) return []
    const working = group.querySelector('[data-slot="agent-heading"][data-working]')
    return [{ ...parseAgentGroupLabel(ariaLabel), working: !!working && working.getAttribute('data-working') !== 'false', active: group.getAttribute('aria-current') === 'true' || !!group.querySelector('[data-slot="agent-heading"][data-active-agent]') }]
  })
  const strip = primaryStrip()
  const single = !strip ? document.querySelector<HTMLElement>('[data-slot="portal-session-tab"]') : null
  const mirrored = strip || single
  document.querySelectorAll('[data-mira-mirrored-strip]').forEach(el => { if (el !== mirrored) el.removeAttribute('data-mira-mirrored-strip') })
  if (mirrored && mirrored.getAttribute('data-mira-mirrored-strip') !== 'true') mirrored.setAttribute('data-mira-mirrored-strip', 'true')
  const singleTitle = single?.querySelector('.portal-session-tab-title')?.textContent?.trim()
  const snapshot: HermesSnapshot = {
    tabs: strip ? Array.from(strip.querySelectorAll<HTMLElement>(tabSelector)).map(el => ({
      id: el.getAttribute('data-tree-tab') || '',
      title: el.getAttribute('aria-label')?.trim() || el.textContent?.trim() || 'Chat',
      active: el.getAttribute('data-active') === 'true' || el.getAttribute('aria-selected') === 'true',
      closeable: el.hasAttribute('data-closeable'), pinned: el.hasAttribute('data-pinned-tab')
    })).filter(tab => tab.id) : [],
    title: document.title, singleTitle, hash: location.hash, chatsOpen: chatsOpen(),
    profiles, hasPinned: !!document.querySelector('[data-slot="pinned-section"]'),
    notificationCount: (() => {
      const bell = document.querySelector<HTMLElement>('[data-nav-spot="notifications"]')
      if (!bell) return 0
      const count = bell.querySelector('[data-slot="nav-unread-count"]')?.textContent?.trim()
      if (count) { const n = parseInt(count, 10); return Number.isFinite(n) ? n : 1 }
      return bell.querySelector('[data-slot="rail-alert"]') ? 1 : 0
    })()
  }
  const serialized = JSON.stringify(snapshot)
  if (serialized !== lastSnapshot) { lastSnapshot = serialized; ipcRenderer.send('tab:hermes-tabs', snapshot) }
}
function scheduleScan() {
  if (scheduled) return
  scheduled = true
  // A timer also runs when the app is backgrounded, unlike requestAnimationFrame.
  setTimeout(scan, 20)
}
window.addEventListener('DOMContentLoaded', () => {
  new MutationObserver(scheduleScan).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })
  scheduleScan()
})
window.addEventListener('hashchange', scheduleScan)

const nonChatPrefixes = ['/kanban', '/profiles', '/agents', '/connections', '/capabilities', '/artifacts', '/cron', '/settings', '/command-center', '/session-import', '/messaging', '/webhooks', '/inbox', '/starmap', '/design-system']
function isOnChatRoute(): boolean {
  const raw = (location.hash || '#/').replace(/^#/, '').split('?')[0] || '/'
  return !nonChatPrefixes.some(prefix => raw === prefix || raw.startsWith(`${prefix}/`))
}
function selectWorkspace(value: unknown) {
  const filter = normalizeWorkspaceFilter(value)
  applyWorkspace(filter)
  if (!isOnChatRoute()) {
    const chat = document.querySelector<HTMLElement>('[data-slot="global-nav"] [data-nav-spot="chat"]')
    if (chat) chat.click(); else location.hash = '#/'
  } else showChats()
  if (filter === 'all') return
  pendingWorkspaceUntil = Date.now() + 5000
  activateWorkspace()
}
// Retry on DOM changes during hydration. A timeout only cancels the request:
// collapsed, filtered and virtualized lists may all have no mounted rows.
// Even “No chats yet” only checks secondary-connection hydration in Hermes.
// Leave creation to the explicit + button when no row can be confirmed.
function activateWorkspace() {
  if (Date.now() >= pendingWorkspaceUntil) { pendingWorkspaceUntil = 0; return }
  if (!isOnChatRoute()) return
  if (currentWorkspace === 'pinned') {
    const pinned = document.querySelector('[data-slot="pinned-section"]')
    if (!pinned) return
    pendingWorkspaceUntil = 0
    if (pinned.getAttribute('data-open') === 'false') pinned.querySelector<HTMLButtonElement>('button')?.click()
    return
  }
  const group = matchingAgentGroup(currentWorkspace)
  if (!group) return
  const disclosure = group.querySelector<HTMLButtonElement>('[data-slot="agent-heading"] button.portal-agent-collapse[aria-expanded="false"]')
  if (disclosure) { disclosure.click(); return }
  if (group.getAttribute('aria-current') === 'true' || group.querySelector('[aria-current="page"]')) {
    pendingWorkspaceUntil = 0
    return
  }
  const row = group.querySelector<HTMLElement>('[data-session-key]')
  if (!row) return
  pendingWorkspaceUntil = 0
  const target = row.querySelector<HTMLElement>('[data-slot="row-button"]') ?? row
  target.click()
}
window.addEventListener('click', event => {
  if ((event.target as Element | null)?.closest?.('[data-session-key], .portal-agent-new')) pendingWorkspaceUntil = 0
}, true)
function dispatchNewTabShortcut() {
  const isMac = navigator.platform.toLowerCase().includes('mac')
  window.dispatchEvent(new KeyboardEvent('keydown', {
    key: 't',
    code: 'KeyT',
    metaKey: isMac,
    ctrlKey: isMac,
    altKey: !isMac,
    bubbles: true,
    cancelable: true
  }))
}
function newTabButton(): HTMLButtonElement | null {
  const strip = primaryStrip()
  return (strip && Array.from(strip.querySelectorAll<HTMLButtonElement>('button')).find(el =>
    !el.closest('[data-slot="pane-tab"], [data-slot="zone-minimize"]') &&
    (!!el.querySelector('.codicon-add') || /new/i.test(el.getAttribute('aria-label') || '')))) ||
    document.querySelector<HTMLButtonElement>('[data-slot="portal-session-tab"] button')
}
function openNewTab() {
  const click = (button: HTMLButtonElement) => {
    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }))
    button.click()
  }
  const button = newTabButton()
  if (button) { click(button); return }
  // Clicking the Chats nav item while already on Chats minimizes the Chats sidebar.
  if (isOnChatRoute()) { dispatchNewTabShortcut(); return }
  const chat = document.querySelector<HTMLElement>('[data-slot="global-nav"] [data-nav-spot="chat"]')
  if (chat) chat.click(); else location.hash = '#/'
  const deadline = Date.now() + 400
  const wait = () => {
    const next = newTabButton()
    if (next) click(next)
    else if (Date.now() < deadline) setTimeout(wait, 20)
    else dispatchNewTabShortcut()
  }
  wait()
}

ipcRenderer.on('tab:command', (_event, action: string, value?: string, restore?: boolean) => {
  const strip = primaryStrip()
  pendingWorkspaceUntil = 0
  if (action === 'workspace') {
    if (restore) applyWorkspace(normalizeWorkspaceFilter(value))
    else selectWorkspace(value)
  } else if (action === 'activate' && value) {
    tabElement(strip, value)?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  } else if (action === 'close' && value) {
    const el = tabElement(strip, value)
    if (!el?.hasAttribute('data-closeable')) return
    const button = el.querySelector<HTMLButtonElement>('[data-slot="pane-tab-close"] button')
    if (button) button.click()
    else el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))
  } else if (action === 'new') {
    openNewTab()
  } else if (action === 'toggle-chats') {
    toggleChats()
  } else if (action === 'navigate' && value) {
    if (value === '/' && isOnChatRoute()) return showChats()
    const spots: Record<string, string> = { '/': 'chat', '/profiles': 'profiles', '/connections': 'capabilities', '/artifacts': 'artifacts', '/cron': 'cron', '/kanban': 'kanban' }
    const spot = spots[value]
    const nav = document.querySelector('[data-slot="global-nav"]')
    const navButtons = () => Array.from(nav?.querySelectorAll<HTMLElement>('button, a') || [])
    const button = value === '/capabilities'
      ? navButtons().find(el => /hermes market/i.test(el.getAttribute('aria-label') || '') || /hermes market/i.test(el.textContent?.trim() || ''))
      : (spot && nav?.querySelector<HTMLElement>(`[data-nav-spot="${spot}"]`)) || (value === '/connections' ? nav?.querySelector<HTMLElement>('button[aria-label="Connections"]') : null)
        || (value === '/kanban' ? navButtons().find(el => /kanban/i.test(el.getAttribute('aria-label') || '') || /kanban/i.test(el.textContent?.trim() || '')) : null)
    if (button) button.click()
    else location.hash = `#${value}`
  } else if (action === 'notifications') {
    const bell = document.querySelector<HTMLElement>('[data-nav-spot="notifications"] button, [data-nav-spot="notifications"]')
    if (bell) {
      bell.focus({ preventScroll: true })
      bell.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }))
      bell.click()
    }
  }
})
// Let Hermes handle ordinary clicks; turn a double-click into its native Cmd+Click gesture.
window.addEventListener('dblclick', event => {
  const target = event.target as Element | null
  const row = target?.closest<HTMLElement>('[data-session-key]')
  if (!row) return
  const rowButton = row.matches('[data-slot="row-button"]') ? row : row.querySelector<HTMLElement>('[data-slot="row-button"]')
  const action = target?.closest('button, [role="button"], [role="menuitem"], [data-slot*="menu"]')
  if (action && action !== row && action !== rowButton) return
  event.preventDefault(); event.stopImmediatePropagation()
  ;(rowButton || row).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true, button: 0 }))
}, true)
// Catch modified links before a SPA router can consume them. Other links keep their normal behavior.
for (const name of ['click', 'auxclick'] as const) {
  window.addEventListener(name, event => {
    const mouse = event as MouseEvent
    if (!((name === 'click' && mouse.button === 0 && (mouse.metaKey || mouse.ctrlKey)) || (name === 'auxclick' && mouse.button === 1))) return
    if ((mouse.target as Element | null)?.closest?.('[data-session-key]')) return
    const anchor = (mouse.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
    if (!anchor || !/^https?:$/.test(anchor.protocol)) return
    mouse.preventDefault()
    mouse.stopImmediatePropagation()
    ipcRenderer.send('tab:open-link', anchor.href)
  }, true)
}
window.addEventListener('DOMContentLoaded', () => {
  if (location.protocol !== 'file:' || !location.pathname.endsWith('/error.html')) return
  const params = new URLSearchParams(location.search)
  const message = document.getElementById('error-message')
  const url = document.getElementById('error-url')
  if (message) message.textContent = params.get('message') || 'The server could not be reached.'
  if (url) url.textContent = params.get('url') || ''
  document.getElementById('retry')?.addEventListener('click', () => ipcRenderer.send('tab:retry'))
  document.getElementById('change-server')?.addEventListener('click', () => ipcRenderer.send('tab:preferences'))
})
