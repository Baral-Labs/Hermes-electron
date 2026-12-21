// Stateful stand-in for Hermes's React-owned navigation, session rows and tabs.
export const smokeFixture = `<!doctype html>
<meta charset="utf-8">
<title>Hermes</title>
<style>[data-zone-tabstrip], [data-slot="portal-session-tab"] { height: 36px; border: 1px solid; } [data-window-drag-handle] { height: 38px }</style>
<div data-slot="global-nav" class="portal-rail portal-global-nav">
  <button data-nav-spot="chat">Chats</button><button data-nav-spot="profiles">Agents</button><button data-nav-spot="capabilities" aria-label="Connections">Connections</button><button aria-label="Hermes Market">Hermes Market</button><button data-nav-spot="artifacts">Library</button><button data-nav-spot="cron">Routines</button><button data-nav-spot="kanban">Kanban</button><button data-nav-spot="notifications" aria-label="Notifications, 3 unread"><span data-slot="rail-alert" data-tone="news"></span><span data-slot="nav-unread-count">3</span></button>
</div>
<aside><div data-session-key="42"><a href="#/chat/42" data-slot="row-button">m365 proxy<span> conversation</span></a><button aria-label="Actions">⋯</button></div><div data-session-key="99"><a href="#/chat/99" data-slot="row-button">Another chat</a></div></aside>
<div id="workspace-fixture">
  <div data-slot="pinned-section" data-open="false"><button>Pinned</button></div>
  <div data-slot="agent-section">
    <div data-slot="agent-group" aria-label="personal · This device" aria-current="true"><div data-slot="agent-heading" data-working="true"><button class="portal-agent-collapse" aria-expanded="false">personal</button></div></div>
    <div data-slot="agent-group"><div data-slot="agent-heading" data-working="false" data-active-agent><button class="portal-agent-collapse" aria-expanded="false">work · This device</button></div></div>
  </div>
</div>
<div data-zone-tabstrip id="tool-strip"><div role="tablist"><div data-slot="pane-tab" data-tree-tab="tool:1" role="tab">Tool</div></div></div>
<div data-window-drag-handle id="header"></div>
<header id="conversation"><button data-slot="portal-chats-toggle" aria-expanded="true" aria-label="Hide chats">Chats</button><button aria-label="Show right sidebar">Tools</button></header>
<footer data-slot="portal-status-bar"><span>Agentic</span><button data-slot="portal-status-bar-toggle">⬒</button></footer>
<script>
const statusBar = document.querySelector('footer');
statusBar.hidden = localStorage.getItem('hermes.desktop.interfaceMode.v1') === 'simple';
statusBar.firstElementChild.hidden = localStorage.getItem('hermes.desktop.portalStatusBar.v1') !== 'true';
statusBar.querySelector('button').onclick = () => {
  const items = statusBar.firstElementChild;
  items.hidden = !items.hidden;
  localStorage.setItem('hermes.desktop.portalStatusBar.v1', String(!items.hidden));
};
const chats = document.querySelector('[data-slot="portal-chats-toggle"]');
const sidebar = document.querySelector('aside');
chats.onclick = () => {
  sidebar.hidden = !sidebar.hidden;
  chats.setAttribute('aria-expanded', String(!sidebar.hidden));
  chats.ariaLabel = sidebar.hidden ? 'Show chats' : 'Hide chats';
};
window.__bootNonce = Math.random(); window.notificationHookReady = window.__miraNotifications; window.navClicks = []; window.gestures = [];
const workspaceFixture = document.querySelector('#workspace-fixture');
workspaceFixture.querySelector('[data-slot="pinned-section"] button').onclick = () => workspaceFixture.querySelector('[data-slot="pinned-section"]').setAttribute('data-open', 'true');
workspaceFixture.querySelectorAll('[data-slot="agent-group"] button').forEach(button => button.onclick = () => button.setAttribute('aria-expanded', 'true'));
window.fixtureWorkspace = () => document.body.append(workspaceFixture);
let tabs = [{id:'workspace', title:'Robot scene graphs', pinned:true}];
let active = 'workspace', next = 0, onChat = true;
const header = document.querySelector('#header');
function addButton() {
  const button = document.createElement('button'); button.setAttribute('aria-label','New chat tab'); button.innerHTML = '<span class="codicon-add">+</span>';
  button.addEventListener('pointerdown', () => window.addPointerDown = true);
  button.addEventListener('click', () => { if (!window.addPointerDown) return; window.addPointerDown = false; const tab = {id:'session:new'+(++next), title:'New chat '+next, closeable:true}; tabs.push(tab); active=tab.id; render(); });
  return button;
}
function render() {
  header.replaceChildren();
  if (!onChat) return;
  if (tabs.length === 1) {
    const single = document.createElement('div'); single.setAttribute('data-slot','portal-session-tab');
    const title = document.createElement('span'); title.className = 'portal-session-tab-title'; title.textContent = tabs[0].title;
    single.append(title, addButton()); header.append(single); return;
  }
  const strip = document.createElement('div'); strip.setAttribute('data-zone-tabstrip',''); strip.id = 'chat-strip';
  const list = document.createElement('div'); list.setAttribute('role','tablist'); list.id = 'list'; strip.append(list, addButton()); header.append(strip);
  for (const tab of tabs) {
    const el = document.createElement('div'); el.setAttribute('data-slot','pane-tab'); el.setAttribute('data-tree-tab',tab.id); el.setAttribute('role','tab'); el.setAttribute('aria-label',tab.title); el.setAttribute('data-active',String(active===tab.id));
    if (tab.pinned) el.setAttribute('data-pinned-tab','');
    if (tab.closeable) el.setAttribute('data-closeable','');
    el.textContent = tab.title;
    const close = () => { tabs = tabs.filter(t => t.id !== tab.id); if (active === tab.id) active = tabs[0]?.id; render(); };
    el.addEventListener('keydown', e => { if (e.target !== el) return; if (e.key === 'Enter') { active = tab.id; render(); } if (e.key === 'Delete' && tab.closeable) close(); });
    if (tab.closeable) { const wrap = document.createElement('span'); wrap.setAttribute('data-slot','pane-tab-close'); const button = document.createElement('button'); button.textContent = '×'; button.addEventListener('click', close); wrap.append(button); el.append(wrap); }
    list.append(el);
  }
}
document.querySelectorAll('[data-session-key]').forEach(row => {
  const button = row.querySelector('[data-slot="row-button"]');
  const open = e => { e.preventDefault(); const title = row.dataset.sessionKey === '42' ? 'm365 proxy' : 'Another chat'; const newTab = e.metaKey || e.button === 1; window.gestures.push({id:row.dataset.sessionKey, meta:e.metaKey, button:e.button, newTab});
    if (newTab) { const tab = {id:'session:row'+(++next), title, closeable:true}; tabs.push(tab); active=tab.id; }
    else tabs.find(tab => tab.id === active).title = title;
    onChat = true; render();
  };
  button.addEventListener('click', open); button.addEventListener('auxclick', e => { if (e.button === 1) open(e); });
});
const paths = {chat:'/', profiles:'/profiles', capabilities:'/connections', artifacts:'/artifacts', cron:'/cron', kanban:'/kanban'};
document.querySelectorAll('[data-nav-spot]').forEach(button => button.addEventListener('click', () => {
  const spot = button.dataset.navSpot;
  window.navClicks.push(spot);
  if (spot === 'notifications') { window.notifTrayOpen = (window.notifTrayOpen || 0) + 1; return; }
  if (spot === 'chat' && onChat && location.hash === '#/') { chats.click(); return; }
  if (paths[spot]) { location.hash = '#' + paths[spot]; onChat = spot === 'chat'; if (onChat) setTimeout(render, 40); else render(); }
}));
document.querySelector('[aria-label="Hermes Market"]').addEventListener('click', () => { window.navClicks.push('market'); location.hash = '#/capabilities'; onChat = false; render(); });
window.addEventListener('keydown', e => {
  if (e.key.toLowerCase() === 't' && ((e.metaKey && e.ctrlKey) || e.altKey)) {
    window.shortcutNewTabCount = (window.shortcutNewTabCount || 0) + 1;
    const tab = {id:'session:new'+(++next), title:'New chat '+next, closeable:true};
    tabs.push(tab); active = tab.id; onChat = true; render();
  }
}, { capture: true });
render();
window.fixtureRender = render;
window.fixtureReset = () => { tabs = [{id:'workspace', title:'Robot scene graphs', pinned:true}]; active = 'workspace'; next = 0; onChat = true; window.gestures = []; render(); };
</script>`
