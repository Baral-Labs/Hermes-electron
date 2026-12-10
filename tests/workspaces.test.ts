import { describe, expect, it } from 'vitest'
import { normalizeWorkspaceFilter, parseAgentGroupLabel, profileByShortcut, profileFilter, profileIdFromFilter, resolveWorkspaceFilter, type HermesProfile } from '../src/workspaces'

const profiles: readonly HermesProfile[] = [
  { id: 'personal · This device', label: 'personal', gateway: 'This device', working: false, active: true },
  { id: 'work · This device', label: 'work', gateway: 'This device', working: true, active: false }
]

describe('workspace filters', () => {
  it('parses agent group labels while keeping the trimmed full label as the id', () => {
    expect(parseAgentGroupLabel('  personal · This device  ')).toEqual({ id: 'personal · This device', label: 'personal', gateway: 'This device' })
    expect(parseAgentGroupLabel('work · This device')).toEqual({ id: 'work · This device', label: 'work', gateway: 'This device' })
    expect(parseAgentGroupLabel('  personal  ')).toEqual({ id: 'personal', label: 'personal', gateway: '' })
    expect(parseAgentGroupLabel(' · gateway ')).toEqual({ id: '· gateway', label: '· gateway', gateway: 'gateway' })
    expect(parseAgentGroupLabel('name ·  · extra')).toEqual({ id: 'name ·  · extra', label: 'name', gateway: '' })
    expect(parseAgentGroupLabel('  ')).toEqual({ id: '', label: '', gateway: '' })
  })

  it('constructs profile filters and extracts nonempty ids', () => {
    expect(profileFilter(profiles[1].id)).toBe('profile:work · This device')
    expect(profileIdFromFilter(profileFilter(profiles[1].id))).toBe(profiles[1].id)
    expect(profileIdFromFilter('profile:')).toBeNull()
    expect(profileIdFromFilter('all')).toBeNull()
    expect(profileIdFromFilter('pinned')).toBeNull()
  })

  it('normalizes valid filters and rejects malformed or overlong values', () => {
    expect(normalizeWorkspaceFilter(' all ')).toBe('all')
    expect(normalizeWorkspaceFilter('\tpinned\n')).toBe('pinned')
    expect(normalizeWorkspaceFilter(' profile:work · This device ')).toBe('profile:work · This device')
    const maxLength = `profile:${'x'.repeat(192)}`
    expect(maxLength.length).toBe(200)
    expect(normalizeWorkspaceFilter(` ${maxLength} `)).toBe(maxLength)
    for (const invalid of [undefined, null, false, 42, {}, '', 'All', 'profile:', 'profile:  ', 'other:work', `${maxLength}x`]) {
      expect(normalizeWorkspaceFilter(invalid)).toBe('all')
    }
  })

  it('resolves pinned and profile filters against available workspaces', () => {
    const personal = profileFilter(profiles[0].id)
    const missing = profileFilter('missing')
    expect(resolveWorkspaceFilter('all', profiles, false)).toBe('all')
    expect(resolveWorkspaceFilter('pinned', profiles, true)).toBe('pinned')
    expect(resolveWorkspaceFilter('pinned', profiles, false)).toBe('all')
    expect(resolveWorkspaceFilter(personal, profiles, false)).toBe(personal)
    expect(resolveWorkspaceFilter(missing, [], false)).toBe(missing)
    expect(resolveWorkspaceFilter(missing, profiles, true)).toBe('all')
  })

  it('selects profiles using only one-based shortcuts from 1 to 9', () => {
    expect(profileByShortcut(profiles, 1)).toBe(profiles[0])
    expect(profileByShortcut(profiles, 2)).toBe(profiles[1])
    expect(profileByShortcut(profiles, 3)).toBeUndefined()
    const tenProfiles = Array.from({ length: 10 }, (_, index) => ({ ...profiles[0], id: String(index) }))
    expect(profileByShortcut(tenProfiles, 9)).toBe(tenProfiles[8])
    for (const index of [0, -1, 1.5, 10, NaN, Infinity]) {
      expect(profileByShortcut(tenProfiles, index)).toBeUndefined()
    }
  })
})
