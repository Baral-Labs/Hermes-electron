import type { State } from './state'
import type { HermesProfile, WorkspaceFilter } from './workspaces'
export interface ShellTab { id: string; title: string; url: string; loading: boolean; active: boolean; closeable: boolean; pinned: boolean; canGoBack: boolean; canGoForward: boolean }
export interface ShellSnapshot { tabs: ShellTab[]; sidebarVisible: boolean; chatsOpen?: boolean; prefsOpen: boolean; hideInnerNav: boolean; theme: State['theme']; dark: boolean; baseUrl: string; platform: NodeJS.Platform; profiles?: HermesProfile[]; hasPinned?: boolean; workspaceFilter?: WorkspaceFilter; notificationCount?: number }
export interface ShellAPI {
  onState(callback: (state: ShellSnapshot) => void): void
  action(action: string, payload?: unknown): void
  savePreferences(value: { baseUrl: string; sidebarVisible: boolean; hideInnerNav: boolean; theme: State['theme'] }): Promise<string | null>
}
declare global { interface Window { mira: ShellAPI; miraTab?: { notificationClick(): void; online(): void; retry(): void; preferences(): void } } }
