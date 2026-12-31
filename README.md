# Hermes-electron

A lightweight macOS Electron wrapper for the [Hermes Agent](https://github.com/NousResearch/hermes-agent) web app. It runs one sandboxed `WebContentsView` per window sharing a persistent session, mirrors Hermes's chat tabs into a native macOS top tab bar, and puts Hermes's navigation in a slim persistent sidebar rail without bundling the full desktop runtime.

## Why this instead of other options

- **Official Hermes Desktop (`Hermes.app`):** The official desktop app is ~2.5 GB and slow to launch. `Hermes-electron` is ~259 MB (116 MB DMG), opens fast, and connects directly to an already-running `hermes webapp` over localhost, Tailscale, or HTTPS.
- **Safari or a normal browser tab:** Safari/WebKit hits WebSocket, clipboard, microphone, and layout quirks with the webapp, steals desktop shortcuts (`Cmd+W`, `Cmd+T`, `Cmd+1-9`, `Cmd+R`), and buries chats inside browser tabs.
- **Chrome or Brave PWA:** A PWA gives you Chromium in a standalone window, but no native macOS top tab bar mirroring Hermes's chat tabs, no VS Code-style double-click-to-open-tab on chat rows, no persistent rail hiding the duplicate web nav, and weaker window and shortcut control.
- **Tauri or a SwiftUI `WKWebView` wrapper:** Smaller on disk (~10 MB), but on macOS both use WebKit (the same engine as Safari), so you inherit the same Safari/WebKit bugs. Electron bundles Chromium, which avoids them.

## Download

Grab the latest macOS (Apple Silicon) `.dmg` from the [GitHub Releases](https://github.com/Baral-Labs/Hermes-electron/releases/latest) page and drag `Hermes Electron.app` into `/Applications`.

Builds are unsigned and not notarized by Apple, so macOS blocks the first launch. Either approve it in **System Settings > Privacy & Security > Open Anyway**, or run:

```sh
xattr -rd com.apple.quarantine "/Applications/Hermes Electron.app"
```

## Connecting to your Hermes server

By default, the app points at `http://127.0.0.1:9119` (the default `hermes webapp` port). To connect to a remote machine (over Tailscale, LAN, or a custom HTTPS domain), open Shell Preferences from the bottom-left gear icon or **⌘,** and set your **Server URL**.

Cookies and web storage persist across restarts. The server URL, window bounds, and preferences are saved in `state.json` under `app.getPath('userData')` (`~/Library/Application Support/Hermes Electron` on macOS).

## Tabs, sidebar, and shortcuts

- **Mirrored native tabs:** Hermes's internal chat tabs are mirrored into the native top tab bar with zero page reloads when switching, creating, or closing tabs.
- **VS Code-style chat rows:** Single-click a chat in the sidebar to switch inside the active tab; double-click or **⌘Click** to open it in a new tab.
- **Persistent rail:** Click any rail icon to navigate without a full reload. Hermes's built-in left sidebar is hidden by default and can be toggled back on in Shell Preferences. Toggle the shell rail with **⌘⇧S**.
- **Multi-window:** Right-click a chat and choose Open in New Window (or press **⌘N**) to open an independent window sharing the same login session. External HTTP(S) links open in your default browser.

| Shortcut | Action |
| --- | --- |
| ⌘N | New window |
| ⌘T / ⌘W | New / close chat tab |
| ⌘1-8 / ⌘9 | Select tab / last tab |
| ⌘⇧[ / ⌘⇧] | Previous / next tab |
| Ctrl⇧Tab / CtrlTab | Previous / next tab |
| ⌘[ / ⌘] | Back / forward |
| ⌘R / ⌘⇧R | Reload / hard reload |
| ⌘= / ⌘- / ⌘0 | Zoom in / out / reset |
| ⌘⇧S / ⌘, | Toggle sidebar / shell preferences |
| ⌘⌥S | Cycle through sidebar sites |
| ⌘⌥I | Developer tools for the active tab |

**⌘K** is left untouched for Hermes's own command palette.

## Sidebar sites

Add any HTTP/HTTPS site as a quick-access button in the left rail, above the workspace filter buttons.

1. Open **Shell Preferences** (⌘,).
2. Scroll to **Sidebar sites**, enter a label and URL (e.g. `Dashboard` / `https://dashboard.example.com`), and click **Add**.
3. Reorder with the ↑/↓ buttons, remove with ×, then click **Save preferences**.

Each site gets its own persistent `WebContentsView` (partition `persist:mira-sites`). Clicking its rail button shows it in place of the Hermes view; clicking any Hermes rail item, tab, or pressing ⌘T switches back — with zero page reloads on either side.

Sites behind HTTP Basic Auth show a password prompt when first loaded. You can opt to remember the credentials; they are stored encrypted using Electron's `safeStorage` in `site-credentials.json` under the app's userData folder.

Google sign-in pages (`accounts.google.com`) stay in the app — in the site view or in a child window sharing the sites session — so sites that only offer "Sign in with Google" work. Sign-in flows that use other identity providers, and ordinary external links, still open in your default browser.

**⌘⌥S** cycles through your sites. Each site also appears in **View > [label]** in the menu bar.

## Build from source

Requires Node.js 22+, npm, and macOS for packaging.

```sh
npm install --legacy-peer-deps
npm start                 # development launch
npm run typecheck
npm test
npm run smoke             # headless Electron smoke test against a local Hermes fixture
npm run pack              # dist/mac-arm64/Hermes Electron.app
npm run dist              # clean dist/ + arm64 DMG and unpacked app
```

Always bump `package.json` (and `package-lock.json`) before building a new release.

## License

Licensed under the [GNU General Public License v3.0](LICENSE).
