import { contextBridge, ipcRenderer, webFrame } from 'electron'
import type { HermesSnapshot } from './tabs'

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
function scan() {
  scheduled = false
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
    title: document.title, singleTitle, hash: location.hash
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

const nonChatPrefixes = ['/profiles', '/agents', '/connections', '/capabilities', '/artifacts', '/cron', '/settings', '/command-center', '/session-import', '/messaging', '/webhooks', '/inbox', '/starmap', '/design-system']
function isOnChatRoute(): boolean {
  const raw = (location.hash || '#/').replace(/^#/, '').split('?')[0] || '/'
  return !nonChatPrefixes.some(prefix => raw === prefix || raw.startsWith(`${prefix}/`))
}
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

ipcRenderer.on('tab:command', (_event, action: string, value?: string) => {
  const strip = primaryStrip()
  if (action === 'activate' && value) {
    tabElement(strip, value)?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  } else if (action === 'close' && value) {
    const el = tabElement(strip, value)
    if (!el?.hasAttribute('data-closeable')) return
    const button = el.querySelector<HTMLButtonElement>('[data-slot="pane-tab-close"] button')
    if (button) button.click()
    else el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))
  } else if (action === 'new') {
    openNewTab()
  } else if (action === 'navigate' && value) {
    const spots: Record<string, string> = { '/': 'chat', '/profiles': 'profiles', '/connections': 'capabilities', '/artifacts': 'artifacts', '/cron': 'cron' }
    const spot = spots[value]
    const nav = document.querySelector('[data-slot="global-nav"]')
    const button = value === '/capabilities'
      ? Array.from(nav?.querySelectorAll<HTMLButtonElement>('button') || []).find(el => /hermes market/i.test(el.getAttribute('aria-label') || '') || /hermes market/i.test(el.textContent?.trim() || ''))
      : (spot && nav?.querySelector<HTMLElement>(`[data-nav-spot="${spot}"]`)) || (value === '/connections' ? nav?.querySelector<HTMLElement>('button[aria-label="Connections"]') : null)
    if (button) button.click()
    else location.hash = `#${value}`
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
