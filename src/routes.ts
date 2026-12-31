export const DEFAULT_BASE_URL = 'http://127.0.0.1:9119'
export const ROUTES = [
  { path: '/', label: 'Chats', shortcut: '⌘T' },
  { path: '/kanban', label: 'Kanban', shortcut: '' },
  { path: '/profiles', label: 'Agents', shortcut: '' },
  { path: '/connections', label: 'Connections', shortcut: '' },
  { path: '/capabilities', label: 'Hermes Market', shortcut: '' },
  { path: '/artifacts', label: 'Library', shortcut: '' },
  { path: '/cron', label: 'Routines', shortcut: '' },
  { path: '/settings', label: 'Settings', shortcut: '' }
] as const

export function normalizeBaseUrl(value: string): string {
  const url = new URL(value.trim())
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Enter a valid HTTP or HTTPS server URL without credentials.')
  url.search = ''
  url.hash = ''
  url.pathname = url.pathname.replace(/\/+$/, '') || '/'
  return url.toString().replace(/\/$/, '')
}

export function routeUrl(baseUrl: string, route = '/'): string {
  return `${normalizeBaseUrl(baseUrl)}/#${route.startsWith('/') ? route : `/${route}`}`
}

export function sameOrigin(a: string, b: string): boolean {
  try { return new URL(a).origin === new URL(b).origin } catch { return false }
}

// Identity-provider pages that must stay in-app so the resulting session
// cookie lands in the app's partition instead of the default browser's.
// Google only for now; other providers (Microsoft, GitHub, Apple, Okta,
// Auth0, …) still go to the default browser on top-level navigation.
// Note: do not spoof a plain Chrome user agent for these. Google rejects
// sign-in from a browser claiming to be stock Chrome while its other
// signals say Chromium; Electron's own unmodified UA is accepted.
const AUTH_HOSTS = new Set(['accounts.google.com', 'accounts.youtube.com'])

export function isAuthUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && AUTH_HOSTS.has(url.hostname)
  } catch { return false }
}

// Popups that may stay in-app: identity-provider pages and blank popups that
// OAuth SDKs open and then navigate to the provider. Ordinary external links,
// including feature popups and shift-click new windows, still go to the
// default browser. Blank popups opened without a features string arrive as
// foreground-tab and are intentionally denied.
export function isAuthPopup(target: string, disposition: string): boolean {
  if (isAuthUrl(target)) return true
  return disposition === 'new-window' && target === 'about:blank'
}

export function routeFromUrl(value: string): string {
  try {
    const hash = new URL(value).hash.slice(1).split('?')[0]
    return hash.startsWith('/') ? hash : '/'
  } catch { return '/' }
}

export function matchRoute(value: string): typeof ROUTES[number] {
  const route = routeFromUrl(value)
  return ROUTES.find(item => item.path !== '/' && (route === item.path || route.startsWith(`${item.path}/`))) ?? ROUTES[0]
}

export function canNavigateHash(current: string, base: string): boolean {
  if (!sameOrigin(current, base)) return false
  try {
    const url = new URL(current)
    return !/(?:^|\/)(?:login|log-in|signin|sign-in|auth|error)(?:\/|$)/i.test(`${url.pathname}${url.hash.slice(1).split('?')[0]}`)
  } catch { return false }
}
