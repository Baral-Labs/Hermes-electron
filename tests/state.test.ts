import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultState, loadState, sanitizeState, sanitizeSite, sanitizeSites, saveState } from '../src/state'

describe('state persistence', () => {
  it('round-trips state and handles missing or corrupt data', () => {
    const directory = mkdtempSync(join(tmpdir(), 'mira-state-test-'))
    try {
      const path = join(directory, 'state.json')
      expect(loadState(path)).toEqual(defaultState())
      const state = { ...defaultState(), theme: 'dark' as const, workspaceFilter: 'profile:work · This device' as const, tabs: ['https://hermes.example.com/#/cron'], bounds: { x: 10, y: 20, width: 1000, height: 700 } }
      saveState(path, state)
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(state)
      expect(loadState(path)).toEqual(state)
      writeFileSync(path, '{bad json')
      expect(loadState(path)).toEqual(defaultState())
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
  it('sanitizes invalid preferences, URLs and active index', () => {
    const result = sanitizeState({ baseUrl: 'javascript:alert(1)', tabs: ['file:///etc/passwd', 'https://example.com/#/cron'], activeIndex: 99, sidebarVisible: false, theme: 'purple', bounds: { width: -2, height: 900 } })
    expect(result.baseUrl).toBe(defaultState().baseUrl)
    expect(result.tabs).toEqual(['https://example.com/#/cron'])
    expect(result.activeIndex).toBe(0)
    expect(result.sidebarVisible).toBe(false)
    expect(result.theme).toBe('system')
    expect(result.bounds).toBeUndefined()
  })
  it('migrates the broken v1 nav preference once, but respects v2 choices', () => {
    expect(defaultState().hideInnerNav).toBe(true)
    expect(sanitizeState({ hideInnerNav: false }).hideInnerNav).toBe(true)
    expect(sanitizeState({ stateVersion: 2, hideInnerNav: false }).hideInnerNav).toBe(false)
    expect(sanitizeState({ stateVersion: 2 }).hideInnerNav).toBe(true)
  })
  it('sanitizes persisted workspace filters and defaults older states to all', () => {
    expect(defaultState().workspaceFilter).toBe('all')
    expect(sanitizeState({}).workspaceFilter).toBe('all')
    expect(sanitizeState({ workspaceFilter: ' pinned ' }).workspaceFilter).toBe('pinned')
    expect(sanitizeState({ workspaceFilter: ' profile:work · This device ' }).workspaceFilter).toBe('profile:work · This device')
    for (const workspaceFilter of ['', 'profile:', 'profile:   ', 'unknown', 123, null, `profile:${'x'.repeat(193)}`]) {
      expect(sanitizeState({ workspaceFilter }).workspaceFilter).toBe('all')
    }
  })
})

describe('sanitizeSite', () => {
  it('accepts valid http and https sites', () => {
    expect(sanitizeSite({ id: 'a', label: 'Dashboard', url: 'https://dashboard.example.com' }))
      .toEqual({ id: 'a', label: 'Dashboard', url: 'https://dashboard.example.com/' })
    expect(sanitizeSite({ id: 'b', label: 'Local', url: 'http://127.0.0.1:8080/' }))
      .toMatchObject({ id: 'b', label: 'Local' })
  })
  it('rejects non-http protocols', () => {
    expect(sanitizeSite({ id: 'c', label: 'Bad', url: 'ftp://example.com' })).toBeNull()
    expect(sanitizeSite({ id: 'd', label: 'Bad', url: 'javascript:alert(1)' })).toBeNull()
    expect(sanitizeSite({ id: 'e', label: 'Bad', url: 'file:///etc/passwd' })).toBeNull()
  })
  it('rejects URLs with credentials', () => {
    expect(sanitizeSite({ id: 'f', label: 'Cred', url: 'https://user:pass@example.com' })).toBeNull()
  })
  it('rejects invalid input', () => {
    expect(sanitizeSite(null)).toBeNull()
    expect(sanitizeSite({ id: '', label: 'x', url: 'https://example.com' })).toBeNull()
    expect(sanitizeSite({ id: 'x', label: 123, url: 'https://example.com' })).toBeNull()
    expect(sanitizeSite({ id: 'x', label: 'x', url: 'not-a-url' })).toBeNull()
  })
  it('trims labels and caps at 64 chars', () => {
    const long = 'A'.repeat(80)
    const result = sanitizeSite({ id: 'g', label: `  ${long}  `, url: 'https://example.com' })
    expect(result?.label.length).toBe(64)
    expect(result?.label.startsWith('A')).toBe(true)
  })
})

describe('sanitizeSites', () => {
  it('returns empty array for non-array input', () => {
    expect(sanitizeSites(null)).toEqual([])
    expect(sanitizeSites('string')).toEqual([])
    expect(sanitizeSites({})).toEqual([])
  })
  it('filters invalid entries and deduplicates by id', () => {
    const sites = sanitizeSites([
      { id: 'a', label: 'A', url: 'https://a.example.com' },
      { id: 'a', label: 'A dup', url: 'https://a2.example.com' },
      { id: 'b', label: 'Bad proto', url: 'ftp://b.example.com' },
      { id: 'c', label: 'C', url: 'https://c.example.com' },
    ])
    expect(sites.map(s => s.id)).toEqual(['a', 'c'])
  })
  it('caps at 12 entries', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ id: `s${i}`, label: `S${i}`, url: `https://s${i}.example.com` }))
    expect(sanitizeSites(many)).toHaveLength(12)
  })
  it('round-trips through sanitizeState', () => {
    const sites = [{ id: 'x', label: 'X', url: 'https://x.example.com/' }]
    expect(sanitizeState({ sites }).sites).toEqual(sites)
    expect(sanitizeState({}).sites).toEqual([])
  })
})
