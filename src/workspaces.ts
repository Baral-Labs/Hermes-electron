export type WorkspaceFilter = 'all' | 'pinned' | `profile:${string}`

export interface HermesProfile { id: string; label: string; gateway: string; working: boolean; active: boolean }

export function parseAgentGroupLabel(ariaLabel: string): { id: string; label: string; gateway: string } {
  const id = ariaLabel.trim()
  const [label, gateway] = id.split('·')
  return { id, label: label.trim() || id, gateway: gateway?.trim() || '' }
}

export function profileFilter(id: string): WorkspaceFilter {
  return `profile:${id}`
}

export function profileIdFromFilter(filter: WorkspaceFilter): string | null {
  if (!filter.startsWith('profile:')) return null
  return filter.slice('profile:'.length) || null
}

export function normalizeWorkspaceFilter(value: unknown): WorkspaceFilter {
  if (typeof value !== 'string') return 'all'
  const filter = value.trim()
  if (filter.length > 200) return 'all'
  if (filter === 'all' || filter === 'pinned') return filter
  if (filter.startsWith('profile:') && filter.length > 'profile:'.length) return filter as WorkspaceFilter
  return 'all'
}

export function resolveWorkspaceFilter(filter: WorkspaceFilter, profiles: readonly HermesProfile[], hasPinned: boolean): WorkspaceFilter {
  if (filter === 'all') return 'all'
  if (filter === 'pinned') return hasPinned ? 'pinned' : 'all'
  if (profiles.length === 0 || profiles.some(profile => profile.id === profileIdFromFilter(filter))) return filter
  return 'all'
}

export function profileByShortcut(profiles: readonly HermesProfile[], index: number): HermesProfile | undefined {
  return Number.isInteger(index) && index >= 1 && index <= 9 ? profiles[index - 1] : undefined
}
