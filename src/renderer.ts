import { ROUTES, matchRoute } from './routes'
import type { ShellSnapshot } from './types'

const icons: Record<string, string> = {
  brand: '<path d="M3 16 6.5 6l5.5 6 5.5-6L21 16"/><path d="M6.5 6 12 18l5.5-12"/>',
  back: '<path d="m14 5-7 7 7 7"/>', forward: '<path d="m10 5 7 7-7 7"/>', reload: '<path d="M20 7v5h-5"/><path d="M19 12a7 7 0 1 1-2-5l3 5"/>', plus: '<path d="M12 5v14M5 12h14"/>',
  '/': '<path d="M4 5h16v11H9l-5 3V5Z"/><path d="M8 9h8M8 12h6"/>',
  '/profiles': '<circle cx="12" cy="8" r="3"/><path d="M5 20v-1a7 7 0 0 1 14 0v1H5Z"/>',
  '/capabilities': '<path d="M9 3v6M15 3v6M7 9h10v3a5 5 0 0 1-5 5v4M17 9h2M5 9h2"/>',
  '/connections': '<circle cx="9" cy="12" r="6"/><circle cx="15" cy="12" r="6"/>',
  '/artifacts': '<path d="M4 5h16v14H4zM4 9h16M8 5v14"/>',
  '/cron': '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2M8 3h8"/>',
  '/settings': '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="17" r="2"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1l1.5-1.2-1.5-2.6-1.8.6a7 7 0 0 0-1.7-1L15 5h-3l-.5 1.8a7 7 0 0 0-1.7 1L8 7.2 6.5 9.8 8 11a7 7 0 0 0 0 2l-1.5 1.2L8 16.8l1.8-.6a7 7 0 0 0 1.7 1L12 19h3l.4-1.8a7 7 0 0 0 1.7-1l1.8.6 1.5-2.6-1.5-1.2a7 7 0 0 0 .1-1Z"/>'
}
const svg = (name: string) => `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name]}</svg>`
const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const action = (name: string, value?: unknown) => window.mira.action(name, value)
let last: ShellSnapshot | undefined
let prefsWereOpen = false

for (const name of ['back', 'forward', 'reload'] as const) { byId(name).innerHTML = svg(name); byId(name).onclick = () => action(name) }
byId('new-tab').innerHTML = svg('plus')
byId('new-tab').onclick = () => action('new-tab')
byId('brand').innerHTML = svg('brand')
byId('preferences').innerHTML = svg('gear')
byId('preferences').onclick = () => action('preferences')
byId('close-preferences').onclick = () => action('preferences')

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
  for (const name of ['click', 'auxclick'] as const) button.addEventListener(name, e => navigate(e as MouseEvent, route.path))
  byId(route.path === '/settings' ? 'settings-nav' : 'navigation').append(button)
}
byId('titlebar').addEventListener('dblclick', event => {
  if (!(event.target as Element).closest('button, .tab')) action('new-tab')
})

function render(state: ShellSnapshot) {
  const wasOpen = prefsWereOpen
  prefsWereOpen = state.prefsOpen
  last = state
  document.documentElement.classList.toggle('dark', state.dark)
  document.body.classList.toggle('non-mac', state.platform !== 'darwin')
  document.body.classList.toggle('no-sidebar', !state.sidebarVisible)
  byId('rail').hidden = !state.sidebarVisible
  byId('preferences-panel').hidden = !state.prefsOpen
  if (state.prefsOpen && !wasOpen) {
    byId<HTMLInputElement>('base-url').value = state.baseUrl
    byId<HTMLInputElement>('sidebar-visible').checked = state.sidebarVisible
    byId<HTMLInputElement>('hide-inner-nav').checked = state.hideInnerNav
    byId<HTMLSelectElement>('theme').value = state.theme
    byId('form-error').textContent = ''
  }
  const active = state.tabs.find(tab => tab.active)
  const activeRoute = active ? matchRoute(active.url).path : '/'
  document.querySelectorAll<HTMLButtonElement>('.rail-button[data-route]').forEach(button => {
    const selected = button.dataset.route === activeRoute
    button.classList.toggle('active', selected)
    if (selected) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current')
  })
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
window.mira.onState(render)
byId<HTMLInputElement>('hide-inner-nav').onchange = event => action('hide-inner-nav', (event.target as HTMLInputElement).checked)
byId<HTMLFormElement>('preferences-form').onsubmit = async event => {
  event.preventDefault()
  const error = await window.mira.savePreferences({
    baseUrl: byId<HTMLInputElement>('base-url').value,
    sidebarVisible: byId<HTMLInputElement>('sidebar-visible').checked,
    hideInnerNav: byId<HTMLInputElement>('hide-inner-nav').checked,
    theme: byId<HTMLSelectElement>('theme').value as 'system' | 'light' | 'dark'
  })
  if (error) byId('form-error').textContent = error
}
window.addEventListener('online', () => action('online'))
action('ready')
