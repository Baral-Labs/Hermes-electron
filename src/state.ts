import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DEFAULT_BASE_URL, normalizeBaseUrl, routeUrl } from './routes'
import { normalizeWorkspaceFilter, type WorkspaceFilter } from './workspaces'

export type Theme = 'system' | 'light' | 'dark'
export interface State {
  stateVersion: 2
  baseUrl: string
  sidebarVisible: boolean
  hideInnerNav: boolean
  theme: Theme
  workspaceFilter: WorkspaceFilter
  tabs: string[]
  activeIndex: number
  bounds?: { x?: number; y?: number; width: number; height: number }
}
export function defaultState(): State {
  return { stateVersion: 2, baseUrl: DEFAULT_BASE_URL, sidebarVisible: true, hideInnerNav: true, theme: 'system', workspaceFilter: 'all', tabs: [routeUrl(DEFAULT_BASE_URL)], activeIndex: 0 }
}
export function sanitizeState(value: unknown): State {
  const defaults = defaultState()
  if (!value || typeof value !== 'object') return defaults
  const input = value as Record<string, unknown>
  let baseUrl = defaults.baseUrl
  try { if (typeof input.baseUrl === 'string') baseUrl = normalizeBaseUrl(input.baseUrl) } catch { /* use default */ }
  const tabs = Array.isArray(input.tabs) ? input.tabs.filter((url): url is string => {
    if (typeof url !== 'string') return false
    try { return ['http:', 'https:'].includes(new URL(url).protocol) } catch { return false }
  }).slice(0, 50) : []
  const activeIndex = typeof input.activeIndex === 'number' && Number.isInteger(input.activeIndex) ? Math.max(0, Math.min(input.activeIndex, Math.max(0, tabs.length - 1))) : 0
  let bounds: State['bounds']
  if (input.bounds && typeof input.bounds === 'object') {
    const b = input.bounds as Record<string, unknown>
    if (typeof b.width === 'number' && Number.isFinite(b.width) && b.width >= 400 && typeof b.height === 'number' && Number.isFinite(b.height) && b.height >= 300) {
      bounds = { width: Math.round(b.width), height: Math.round(b.height) }
      if (typeof b.x === 'number' && Number.isFinite(b.x) && typeof b.y === 'number' && Number.isFinite(b.y)) { bounds.x = Math.round(b.x); bounds.y = Math.round(b.y) }
    }
  }
  return {
    stateVersion: 2, baseUrl, sidebarVisible: typeof input.sidebarVisible === 'boolean' ? input.sidebarVisible : true,
    hideInnerNav: input.stateVersion === 2 && typeof input.hideInnerNav === 'boolean' ? input.hideInnerNav : true,
    theme: input.theme === 'light' || input.theme === 'dark' ? input.theme : 'system',
    workspaceFilter: normalizeWorkspaceFilter(input.workspaceFilter),
    tabs: tabs.length ? tabs : [routeUrl(baseUrl)], activeIndex, bounds
  }
}
export function loadState(path: string): State {
  try { return sanitizeState(JSON.parse(readFileSync(path, 'utf8'))) } catch { return defaultState() }
}
export function saveState(path: string, state: State): void {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.tmp`
  writeFileSync(temp, JSON.stringify(state, null, 2), 'utf8')
  renameSync(temp, path)
}
