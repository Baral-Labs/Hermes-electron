import { ROUTES, matchRoute } from './routes'
import type { ShellSnapshot, Site } from './types'

// ── Icon colors ────────────────────────────────────────────────────────────
// Each route/action maps to a CSS custom property set on the button via data-icon-color.
// The SVGs use currentColor; the button's color is set to var(--icon-color).
const ICON_COLORS: Record<string, string> = {
  '/':              '#0a84ff',
  '/kanban':        '#5e5ce6',
  '/profiles':      '#30b0c7',
  '/connections':   '#34c759',
  '/capabilities':  '#ff9500',
  '/artifacts':     '#d97706',
  '/cron':          '#ff375f',
  notifications:    '#ff6b4a',
  '/settings':      '#6e7681',
  gear:             '#6e7681',
  pin:              '#eab308',
  grid:             '#7c86a2',
}
const ICON_COLORS_DARK: Record<string, string> = {
  '/':              '#007aff',
  '/kanban':        '#5856d6',
  '/profiles':      '#00a3bf',
  '/connections':   '#28a745',
  '/capabilities':  '#e87a00',
  '/artifacts':     '#f59e0b',
  '/cron':          '#e11d48',
  notifications:    '#f97316',
  '/settings':      '#8e8e93',
  gear:             '#8e8e93',
  pin:              '#ca8a04',
  grid:             '#6b7a9f',
}
const icons: Record<string, string> = {
  'toggle-chats': '<rect x="1.5" y="2.5" width="15" height="13" rx="2"/><path d="M6.5 2.5v13"/><path stroke-width="1.3" d="M3.5 6h1M3.5 9h1M3.5 12h1"/>',
  brand: '<path d="M2 13.5 4.75 5l4.5 5 4.5-5L16 13.5"/><path d="M4.75 5 9 15.5l4.25-10.5"/>',
  back: '<path d="m11 3.5-5.5 5.5 5.5 5.5"/>', forward: '<path d="m7 3.5 5.5 5.5-5.5 5.5"/>', reload: '<path d="M15 5.5v4h-4"/><path d="M14.5 9.5a6 6 0 1 1-1.5-4l3 4"/>', plus: '<path d="M9 3.5v11M3.5 9h11"/>',
  '/': '<path d="M2.5 4h13v9H7l-4.5 2.5V4Z"/><path d="M5.5 7.5h7M5.5 10h5"/>',
  '/kanban': '<rect x="1.5" y="1.5" width="3.5" height="10" rx=".8"/><rect x="7.25" y="1.5" width="3.5" height="6.5" rx=".8"/><rect x="13" y="1.5" width="3.5" height="8" rx=".8"/>',
  '/profiles': '<circle cx="9" cy="5.5" r="2.5"/><path d="M2.5 15.5v-.5a6.5 6.5 0 0 1 13 0v.5"/>',
  '/capabilities': '<path d="M6.5 2v5.5M11.5 2v5.5M4.5 7.5h9v2.5a4.5 4.5 0 0 1-4.5 4.5v3.5M13.5 7.5h2M2.5 7.5h2"/>',
  '/connections': '<circle cx="6" cy="9" r="4.5"/><circle cx="12" cy="9" r="4.5"/>',
  '/artifacts': '<path d="M2.5 3.5h13v12h-13zM2.5 7h13M5.5 3.5v12"/>',
  '/cron': '<circle cx="9" cy="9" r="7"/><path d="M9 5v4.5l2.5 1.5M6 1.5h6"/>',
  '/settings': '<path d="M2.5 5.5h13M2.5 12.5h13"/><circle cx="6.5" cy="5.5" r="1.8"/><circle cx="11.5" cy="12.5" r="1.8"/>',
  notifications: '<path d="M9 2a5.5 5.5 0 0 0-5.5 5.5c0 2.5-.8 4-1.5 5h14c-.7-1-1.5-2.5-1.5-5A5.5 5.5 0 0 0 9 2Z"/><path d="M7.5 12.5a1.5 1.5 0 0 0 3 0"/>',
  pin: '<path d="M9 14v4M3.5 14h11v-1.5L11 9.5V4.5l.8-.8V2.5H6.2v1.2l.8.8v5L3.5 12.5V14Z"/>',
  grid: '<rect x="2" y="2" width="5.5" height="5.5" rx=".8"/><rect x="10.5" y="2" width="5.5" height="5.5" rx=".8"/><rect x="2" y="10.5" width="5.5" height="5.5" rx=".8"/><rect x="10.5" y="10.5" width="5.5" height="5.5" rx=".8"/>',
  gear: '<circle cx="9" cy="9" r="2.5"/><path d="M14.5 9a5.5 5.5 0 0 0-.08-.8l1.2-.95-1.2-2.05-1.4.47a5.5 5.5 0 0 0-1.35-.78L11.3 3.5H8.7l-.37 1.39a5.5 5.5 0 0 0-1.35.78l-1.4-.47-1.2 2.05 1.2.95A5.5 5.5 0 0 0 5.5 9a5.5 5.5 0 0 0 .08.8l-1.2.95 1.2 2.05 1.4-.47a5.5 5.5 0 0 0 1.35.78l.37 1.39h2.6l.37-1.39a5.5 5.5 0 0 0 1.35-.78l1.4.47 1.2-2.05-1.2-.95A5.5 5.5 0 0 0 14.5 9Z"/>'
}
const svg = (name: string) => `<svg viewBox="0 0 18 18" aria-hidden="true">${icons[name]}</svg>`
const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const action = (name: string, value?: unknown) => window.mira.action(name, value)
let last: ShellSnapshot | undefined
let prefsWereOpen = false
let workspaceContents = ''
let sitesContents = ''

function renderSites(state: ShellSnapshot) {
  const sites = state.sites ?? []
  const activeSiteId = state.activeSiteId
  const rail = byId('sites-rail')
  const divider = byId('sites-divider')
  const key = JSON.stringify(sites.map(s => [s.id, s.label, s.url]))
  if (key !== sitesContents) {
    sitesContents = key
    rail.replaceChildren()
    for (const site of sites) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'site-button'
      btn.dataset.siteId = site.id
      btn.title = site.label
      btn.setAttribute('aria-label', site.label)
      btn.onclick = () => action('show-site', site.id)
      // Favicon image with fallback to initial
      const img = document.createElement('img')
      img.className = 'site-favicon'
      img.alt = ''
      try {
        const origin = new URL(site.url).origin
        img.src = `${origin}/favicon.ico`
      } catch { img.style.display = 'none' }
      const initial = document.createElement('span')
      initial.className = 'site-initial'
      initial.textContent = (site.label.trim()[0] ?? '?').toUpperCase()
      img.onerror = () => { img.style.display = 'none'; initial.style.display = '' }
      img.onload = () => { initial.style.display = 'none' }
      btn.append(img, initial)
      rail.append(btn)
    }
  }
  rail.hidden = sites.length === 0
  divider.hidden = sites.length === 0
  rail.querySelectorAll<HTMLButtonElement>('[data-site-id]').forEach(btn => {
    const selected = btn.dataset.siteId === activeSiteId
    btn.classList.toggle('active', selected)
    btn.setAttribute('aria-pressed', String(selected))
  })
  // When a Hermes nav action fires, switch back from site view
  if (!activeSiteId) {
    document.querySelectorAll<HTMLButtonElement>('.rail-button[data-route], .workspace-button, #brand, #new-tab').forEach(el => {
      (el as HTMLElement).onclick = (el as any).__origOnclick ?? (el as HTMLElement).onclick
    })
  }
}

for (const name of ['toggle-chats', 'back', 'forward', 'reload'] as const) { byId(name).innerHTML = svg(name); byId(name).onclick = () => action(name) }
byId('new-tab').innerHTML = svg('plus')
byId('new-tab').onclick = () => action('new-tab')
byId('brand').innerHTML = svg('brand')
byId('preferences').innerHTML = svg('gear')
byId('preferences').onclick = () => action('preferences')
byId('preferences').style.setProperty('--icon-color', ICON_COLORS['gear'])
byId('preferences').dataset.iconColorDark = ICON_COLORS_DARK['gear']
byId('close-preferences').onclick = () => action('preferences')
byId('notifications-btn').innerHTML = svg('notifications')
byId('notifications-btn').onclick = () => action('notifications')
byId('notifications-btn').style.setProperty('--icon-color', ICON_COLORS['notifications'])
byId('notifications-btn').dataset.iconColorDark = ICON_COLORS_DARK['notifications']

function navigate(event: MouseEvent, route: string) {
  if (event.type === 'auxclick' && event.button !== 1) return
  if (event.type === 'click' && event.button !== 0) return
  event.preventDefault()
  action('navigate', { route })
}
for (const name of ['click', 'auxclick'] as const) byId('brand').addEventListener(name, e => navigate(e as MouseEvent, '/'))
for (const route of ROUTES) {
  const button = document.createElement('button')
  button.className = 'rail-button'
  button.dataset.route = route.path
  button.title = `${route.label}${route.shortcut ? ` (${route.shortcut})` : ''}`
  button.setAttribute('aria-label', route.label)
  button.innerHTML = svg(route.path)
  if (ICON_COLORS[route.path]) {
    button.style.setProperty('--icon-color', ICON_COLORS[route.path])
    button.dataset.iconColorDark = ICON_COLORS_DARK[route.path]
  }
  for (const name of ['click', 'auxclick'] as const) button.addEventListener(name, e => navigate(e as MouseEvent, route.path))
  byId(route.path === '/settings' ? 'settings-nav' : 'navigation').append(button)
}
byId('titlebar').addEventListener('dblclick', event => {
  if (!(event.target as Element).closest('button, .tab')) action('new-tab')
})

function profileTint(label: string): number {
  let hash = 0
  for (const char of label.toLowerCase()) hash = (Math.imul(hash, 31) + char.codePointAt(0)!) >>> 0
  return hash % 8
}

function renderWorkspaces(state: ShellSnapshot) {
  const rail = byId('workspace-rail')
  const profiles = state.profiles ?? [], hasPinned = !!state.hasPinned, filter = state.workspaceFilter ?? 'all'
  const visible = profiles.length > 0 || hasPinned
  const showPinned = hasPinned || filter === 'pinned'
  rail.hidden = !visible
  byId('workspace-divider').hidden = !visible
  const contents = JSON.stringify([profiles.map(({ id, label, working }) => [id, label, working]), showPinned, visible])
  if (contents !== workspaceContents) {
    workspaceContents = contents
    rail.replaceChildren()
    const makeButton = (workspace: string, label: string, title: string) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'workspace-button'
      button.dataset.workspace = workspace
      button.title = title
      button.setAttribute('aria-label', label)
      button.onclick = () => action('workspace', workspace)
      rail.append(button)
      return button
    }
    if (showPinned) {
      const button = makeButton('pinned', 'Pinned chats', 'Pinned chats (⌘⌥P)')
      button.classList.add('workspace-pinned')
      button.innerHTML = svg('pin')
    }
    profiles.forEach((profile, index) => {
      const button = makeButton(`profile:${profile.id}`, `${profile.label}${profile.working ? ', working' : ''}`, `${profile.label}${index < 9 ? ` (⌘⌥${index + 1})` : ''}`)
      button.classList.add('workspace-profile', `workspace-tint-${profileTint(profile.label)}`)
      const initials = document.createElement('span')
      initials.textContent = profile.label.trim().split(/\s+/u).filter(Boolean).slice(0, 2).map(word => Array.from(word)[0].toUpperCase()).join('') || '?'
      button.append(initials)
      if (profile.working) {
        const status = document.createElement('span')
        status.className = 'workspace-status'
        status.setAttribute('aria-label', 'Working')
        button.append(status)
      }
    })
    if (visible) {
      const button = makeButton('all', 'All profiles', 'All profiles (⌘⌥0)')
      button.classList.add('workspace-all')
      button.innerHTML = svg('grid')
    }
  }
  rail.querySelectorAll<HTMLButtonElement>('[data-workspace]').forEach(button => {
    const selected = button.dataset.workspace === filter
    button.classList.toggle('active', selected)
    button.setAttribute('aria-pressed', String(selected))
  })
}

function render(state: ShellSnapshot) {
  const toggle = byId('toggle-chats')
  const label = state.chatsOpen === undefined ? 'Toggle Chats Sidebar' : state.chatsOpen ? 'Hide chats' : 'Show chats'
  toggle.title = `${label} (⌘\\)`
  toggle.setAttribute('aria-label', label)
  if (state.chatsOpen === undefined) toggle.removeAttribute('aria-expanded')
  else toggle.setAttribute('aria-expanded', String(state.chatsOpen))
  const wasOpen = prefsWereOpen
  prefsWereOpen = state.prefsOpen
  last = state
  document.documentElement.classList.toggle('dark', state.dark)
  document.querySelectorAll<HTMLElement>('[data-icon-color-dark]').forEach(el => {
    const lightKey = el.dataset.route ?? (el.id === 'notifications-btn' ? 'notifications' : el.id === 'preferences' ? 'gear' : '')
    el.style.setProperty('--icon-color', state.dark ? el.dataset.iconColorDark! : (ICON_COLORS[lightKey] ?? el.dataset.iconColorDark!))
  })
  document.body.classList.toggle('non-mac', state.platform !== 'darwin')
  document.body.classList.toggle('no-sidebar', !state.sidebarVisible)
  byId('rail').hidden = !state.sidebarVisible
  renderSites(state)
  renderWorkspaces(state)
  byId('preferences-panel').hidden = !state.prefsOpen
  if (state.prefsOpen && !wasOpen) {
    byId<HTMLInputElement>('base-url').value = state.baseUrl
    byId<HTMLInputElement>('sidebar-visible').checked = state.sidebarVisible
    byId<HTMLInputElement>('hide-inner-nav').checked = state.hideInnerNav
    byId<HTMLSelectElement>('theme').value = state.theme
    byId('form-error').textContent = ''
    renderSitePrefs(state.sites ?? [])
  }
  const active = state.tabs.find(tab => tab.active)
  const activeRoute = active ? matchRoute(active.url).path : '/'
  document.querySelectorAll<HTMLButtonElement>('.rail-button[data-route]').forEach(button => {
    const selected = button.dataset.route === activeRoute
    button.classList.toggle('active', selected)
    if (selected) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current')
  })
  const notifCount = state.notificationCount ?? 0
  const notifBtn = byId('notifications-btn')
  notifBtn.setAttribute('aria-label', notifCount > 0 ? `Notifications (${notifCount} unread)` : 'Notifications')
  notifBtn.title = notifCount > 0 ? `Notifications (${notifCount} unread)` : 'Notifications'
  const existingBadge = notifBtn.querySelector('.notif-badge')
  if (notifCount > 0) {
    if (!existingBadge) { const b = document.createElement('span'); b.className = 'notif-badge'; notifBtn.append(b) }
    notifBtn.querySelector('.notif-badge')!.textContent = String(notifCount)
  } else { existingBadge?.remove() }
  byId<HTMLButtonElement>('back').disabled = !active?.canGoBack
  byId<HTMLButtonElement>('forward').disabled = !active?.canGoForward
  const tabs = byId('tabs')
  tabs.replaceChildren()
  for (const tab of state.tabs) {
    const item = document.createElement('div')
    item.className = `tab${tab.active ? ' active' : ''}`
    item.setAttribute('role', 'tab')
    item.setAttribute('aria-selected', String(tab.active))
    item.tabIndex = 0
    item.title = tab.title
    const icon = document.createElement('span')
    icon.className = tab.loading ? 'spinner' : 'tab-icon'
    if (!tab.loading) icon.innerHTML = svg('brand')
    const title = document.createElement('span')
    title.className = 'tab-title'
    title.textContent = tab.title
    item.dataset.tabId = tab.id
    item.append(icon, title)
    if (tab.closeable) {
      const close = document.createElement('button')
      close.className = 'tab-close'
      close.title = 'Close tab (⌘W)'
      close.setAttribute('aria-label', `Close ${tab.title}`)
      close.textContent = '×'
      close.onclick = event => { event.stopPropagation(); action('close-tab', tab.id) }
      item.append(close)
    }
    item.onclick = () => action('select-tab', tab.id)
    item.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); action('select-tab', tab.id) } }
    item.oncontextmenu = event => { event.preventDefault(); action('tab-menu', tab.id) }
    item.onauxclick = event => { if (event.button === 1) action('close-tab', tab.id) }
    tabs.append(item)
  }
  // A small no-drag strip accepts double-clicks; the remaining empty title bar stays draggable.
  const blank = document.createElement('div')
  blank.className = 'tab-blank'
  blank.title = 'Double-click to open a new tab'
  tabs.append(blank)
}
let pendingSites: Site[] = []

function renderSitePrefs(sites: Site[]) {
  pendingSites = sites.map(s => ({ ...s }))
  const list = byId('sites-list')
  list.replaceChildren()
  pendingSites.forEach((site, idx) => {
    const row = document.createElement('div')
    row.className = 'site-row'
    row.dataset.idx = String(idx)
    const labelInput = document.createElement('input')
    labelInput.type = 'text'
    labelInput.className = 'site-label-input'
    labelInput.value = site.label
    labelInput.placeholder = 'Label'
    labelInput.oninput = () => { pendingSites[idx].label = labelInput.value }
    const urlInput = document.createElement('input')
    urlInput.type = 'url'
    urlInput.className = 'site-url-input'
    urlInput.value = site.url
    urlInput.placeholder = 'https://…'
    urlInput.oninput = () => { pendingSites[idx].url = urlInput.value }
    const upBtn = document.createElement('button')
    upBtn.type = 'button'
    upBtn.className = 'site-move-btn'
    upBtn.title = 'Move up'
    upBtn.textContent = '↑'
    upBtn.disabled = idx === 0
    upBtn.onclick = () => { if (idx > 0) { [pendingSites[idx - 1], pendingSites[idx]] = [pendingSites[idx], pendingSites[idx - 1]]; renderSitePrefs(pendingSites) } }
    const downBtn = document.createElement('button')
    downBtn.type = 'button'
    downBtn.className = 'site-move-btn'
    downBtn.title = 'Move down'
    downBtn.textContent = '↓'
    downBtn.disabled = idx === pendingSites.length - 1
    downBtn.onclick = () => { if (idx < pendingSites.length - 1) { [pendingSites[idx], pendingSites[idx + 1]] = [pendingSites[idx + 1], pendingSites[idx]]; renderSitePrefs(pendingSites) } }
    const removeBtn = document.createElement('button')
    removeBtn.type = 'button'
    removeBtn.className = 'site-remove-btn'
    removeBtn.title = 'Remove'
    removeBtn.textContent = '×'
    removeBtn.onclick = () => { pendingSites.splice(idx, 1); renderSitePrefs(pendingSites) }
    row.append(labelInput, urlInput, upBtn, downBtn, removeBtn)
    list.append(row)
  })
}

byId('sites-add').onclick = () => {
  const label = byId<HTMLInputElement>('sites-new-label').value.trim()
  const url = byId<HTMLInputElement>('sites-new-url').value.trim()
  if (!label || !url) return
  try { const u = new URL(url); if (!['http:', 'https:'].includes(u.protocol)) return } catch { return }
  const id = `site-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  pendingSites.push({ id, label, url })
  byId<HTMLInputElement>('sites-new-label').value = ''
  byId<HTMLInputElement>('sites-new-url').value = ''
  renderSitePrefs(pendingSites)
}

window.mira.onState(render)
byId<HTMLInputElement>('hide-inner-nav').onchange = event => action('hide-inner-nav', (event.target as HTMLInputElement).checked)
byId<HTMLFormElement>('preferences-form').onsubmit = async event => {
  event.preventDefault()
  const error = await window.mira.savePreferences({
    baseUrl: byId<HTMLInputElement>('base-url').value,
    sidebarVisible: byId<HTMLInputElement>('sidebar-visible').checked,
    hideInnerNav: byId<HTMLInputElement>('hide-inner-nav').checked,
    theme: byId<HTMLSelectElement>('theme').value as 'system' | 'light' | 'dark',
    sites: pendingSites
  })
  if (error) byId('form-error').textContent = error
}
window.addEventListener('online', () => action('online'))
action('ready')
