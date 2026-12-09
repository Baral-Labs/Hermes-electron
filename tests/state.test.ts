import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultState, loadState, sanitizeState, saveState } from '../src/state'

describe('state persistence', () => {
  it('round-trips state and handles missing or corrupt data', () => {
    const directory = mkdtempSync(join(tmpdir(), 'mira-state-test-'))
    try {
      const path = join(directory, 'state.json')
      expect(loadState(path)).toEqual(defaultState())
      const state = { ...defaultState(), theme: 'dark' as const, tabs: ['https://hermes.example.com/#/cron'], bounds: { x: 10, y: 20, width: 1000, height: 700 } }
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
})
