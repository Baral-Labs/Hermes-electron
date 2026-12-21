import type { HermesProfile } from './workspaces'

export interface HermesTab { id: string; title: string; active: boolean; closeable: boolean; pinned: boolean }
export interface HermesSnapshot { tabs: HermesTab[]; title: string; hash: string; singleTitle?: string; profiles?: HermesProfile[]; hasPinned?: boolean; chatsOpen?: boolean; notificationCount?: number }

/** Hermes owns tab order and selection; the shell only computes targets. */
export function tabByNumber(tabs: HermesTab[], number: number): HermesTab | undefined {
  return number === 9 ? tabs.at(-1) : tabs[number - 1]
}
export function adjacentTab(tabs: HermesTab[], delta: number): HermesTab | undefined {
  if (!tabs.length) return undefined
  const index = tabs.findIndex(tab => tab.active)
  return tabs[((index < 0 ? 0 : index) + delta + tabs.length) % tabs.length]
}
