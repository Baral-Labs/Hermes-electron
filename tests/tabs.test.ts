import { describe, expect, it } from 'vitest'
import { adjacentTab, tabByNumber, type HermesTab } from '../src/tabs'

const tabs: HermesTab[] = [
  { id: 'workspace', title: 'Robot scene graphs', active: false, closeable: false, pinned: true },
  { id: 'session:42', title: 'm365 proxy', active: true, closeable: true, pinned: false },
  { id: 'session:3', title: 'Chat', active: false, closeable: true, pinned: false }
]
describe('mirrored tab targets', () => {
  it('selects by index and uses 9 for the last tab', () => {
    expect(tabByNumber(tabs, 1)).toEqual(tabs[0])
    expect(tabByNumber(tabs, 2)).toEqual(tabs[1])
    expect(tabByNumber(tabs, 9)).toEqual(tabs[2])
    expect(tabByNumber(tabs, 8)).toBeUndefined()
  })
  it('cycles without changing Hermes-owned state', () => {
    expect(adjacentTab(tabs, -1)).toEqual(tabs[0])
    expect(adjacentTab(tabs, 1)).toEqual(tabs[2])
    expect(adjacentTab([tabs[2]], 1)).toEqual(tabs[2])
    expect(adjacentTab([], 1)).toBeUndefined()
    expect(tabs[1].active).toBe(true)
  })
})
