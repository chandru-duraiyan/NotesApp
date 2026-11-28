(() => {
  'use strict';

  // ── Splash screen (purely visual, plays on every load) ──
  const splashScreen = document.getElementById('splashScreen');
  if (splashScreen) {
    splashScreen.addEventListener('animationend', e => {
      if (e.animationName === 'splashFadeOut') splashScreen.remove();
    });
  }

  // ── State ────────────────────────────────────
  let notes      = [];
  let folders    = [];
  let tags       = [];
  let activeId   = null;
  let saveTimer  = null;
  let currentView = 'home';      // 'home' | 'starred' | 'archive' | 'trash' | <folderId>
  let homeQuery  = '';
  let deleteConfirmNoteId = null;
  let deleteFolderId    = null;
  let bulkMode          = false;
  let selectedNoteIds   = new Set();
  let homeViewMode      = localStorage.getItem('notes-view-mode') || 'card';
  let pendingNewFolder  = null;  // { parentId: string | null } | null
  let pendingRenameId   = null;  // string | null
  let sortMode          = localStorage.getItem('notes-sort') || 'modified';   // 'modified' | 'name' | 'created'
  let expanded          = new Set(safeJson(localStorage.getItem('notes-tree-open'), []));  // folder ids open in the sidebar tree
  let curStats          = new Map();   // folderId → { notes, folders, direct, subs, activity } (recomputed every render)
  let showPaths         = false;       // true while searching: results show which folder they live in
  let drag              = null;        // { kind: 'notes' | 'folder', ids: string[] } while a drag is in flight

  function safeJson(str, fallback) { try { return JSON.parse(str) ?? fallback; } catch { return fallback; } }

  // ── Default settings ─────────────────────────
  const DEFAULTS = {
    theme:           'light',
    font:            'inter',
    fontSize:        15,
    lineHeight:      'normal',
    accent:          'indigo',
    customAccentHex: '#6366f1',
    sidebarWidth:    'medium',
    editorWidth:     'medium',
    displayName:     '',
  };

  const TAG_COLORS = ['#f97316','#3b82f6','#22c55e','#8b5cf6','#ec4899','#06b6d4','#f59e0b','#6b7280'];

  // ── DOM refs ─────────────────────────────────
  const $ = id => document.getElementById(id);

  const notesHome        = $('notesHome');
  const homeGreeting      = $('homeGreeting');
  const homeContext       = $('homeContext');
  const homeSearchInput   = $('homeSearchInput');
  const homeSearchClear   = $('homeSearchClear');
  const homeSections      = $('homeSections');
  const btnCreate         = $('btnCreate');
  const editor           = $('editor');
  const editorBody        = $('editorBody');
  const noteTitle          = $('noteTitle');
  const noteContent        = $('noteContent');
  const saveStatus         = $('saveStatus');
  const editorFooter       = $('editorFooter');
  const btnEditorStar      = $('btnEditorStar');
  const deleteModal        = $('deleteModal');
  const deleteModalTitle   = $('deleteModalTitle');
  const deleteModalBody    = $('deleteModalBody');
  const settingsPanel      = $('settingsPanel');
  const settingsOverlay    = $('settingsOverlay');
  const fontSizeSlider     = $('fontSizeSlider');
  const fontSizeValue      = $('fontSizeValue');
  const folderTree         = $('folderTree');
  const recentList         = $('recentList');
  const displayNameInput   = $('displayNameInput');
  const tagManager         = $('tagManager');
  const btnSelect          = $('btnSelect');
  const editorCrumbs       = $('editorCrumbs');
  const sortSelect         = $('sortSelect');

  // ── API ──────────────────────────────────────
  // Every call rejects on a non-2xx response, so callers can't mistake an
  // error body ({ error: '…' }) for a saved note.
  const json = r => r.ok ? r.json() : r.json().catch(() => ({})).then(b => { throw new Error(b.error || `HTTP ${r.status}`); });
  const JSON_HDR = { 'Content-Type': 'application/json' };
  const crud = base => ({
    getAll: ()      => fetch(base).then(json),
    create: data    => fetch(base,            { method:'POST',   headers:JSON_HDR, body:JSON.stringify(data) }).then(json),
    update: (id, d) => fetch(`${base}/${id}`, { method:'PUT',    headers:JSON_HDR, body:JSON.stringify(d)    }).then(json),
    remove: id      => fetch(`${base}/${id}`, { method:'DELETE' }).then(json),
  });
  const api        = crud('/api/notes');
  const foldersApi = crud('/api/folders');
  const tagsApi    = crud('/api/tags');

  // ── Helpers ──────────────────────────────────
  function esc(str) {
    return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }

  function fmt(iso) {
    const d = new Date(iso), now = new Date(), diff = now - d;
    if (diff < 60000)     return 'Just now';
    if (diff < 3600000)   return `${Math.floor(diff/60000)}m ago`;
    if (diff < 86400000)  return `${Math.floor(diff/3600000)}h ago`;
    if (diff < 604800000) return d.toLocaleDateString([],{weekday:'short', month:'short', day:'numeric'});
    return d.toLocaleDateString([],{month:'short', day:'numeric', year:'numeric'});
  }

  function getNote(id) { return notes.find(n => n.id === id); }

  function getFolderPath(folderId) {
    return folderChain(folderId).map(f => f.name).join(' / ');
  }

  // ── Folder-tree utilities (the vault is a tree; these are its primitives) ──
  const folderById = id => folders.find(f => f.id === id);

  function folderChain(folderId) {                       // root → … → folder
    const chain = [];
    let cur = folderById(folderId);
    while (cur && chain.length < 64) { chain.unshift(cur); cur = cur.parentId ? folderById(cur.parentId) : null; }
    return chain;
  }

  function childFolders(parentId) {
    return folders.filter(f => (f.parentId || null) === (parentId || null));
  }

  function descendantFolderIds(id) {                     // includes id itself
    const out = new Set([id]);
    (function walk(pid) { childFolders(pid).forEach(c => { out.add(c.id); walk(c.id); }); })(id);
    return out;
  }

  const liveNotes = () => notes.filter(n => !n.archived && !n.trashed);

  // One pass over notes + folders → deep counts and "last activity" for every folder.
  function folderStats() {
    const kids = new Map();
    folders.forEach(f => { const p = f.parentId || null; if (!kids.has(p)) kids.set(p, []); kids.get(p).push(f.id); });
    const direct = new Map(), lastMod = new Map();
    liveNotes().forEach(n => {
      if (!n.folderId) return;
      direct.set(n.folderId, (direct.get(n.folderId) || 0) + 1);
      const t = +new Date(n.updatedAt) || 0;
      if (t > (lastMod.get(n.folderId) || 0)) lastMod.set(n.folderId, t);
    });
    const stats = new Map();
    const calc = id => {
      const subs = kids.get(id) || [];
      let nc = direct.get(id) || 0, fc = 0;
      let act = Math.max(lastMod.get(id) || 0, +new Date(folderById(id)?.updatedAt) || 0);
      for (const c of subs) { const s = calc(c); nc += s.notes; fc += 1 + s.folders; act = Math.max(act, s.activity); }
      const s = { notes: nc, folders: fc, direct: direct.get(id) || 0, subs: subs.length, activity: act };
      stats.set(id, s);
      return s;
    };
    (kids.get(null) || []).forEach(calc);
    return stats;
  }

  const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

  function cmpFolders(a, b) {                            // pinned first, then by the chosen sort
    if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
    if (sortMode === 'name')    return byName(a.name, b.name);
    if (sortMode === 'created') return new Date(b.createdAt) - new Date(a.createdAt);
    return (curStats.get(b.id)?.activity || 0) - (curStats.get(a.id)?.activity || 0);
  }

  function sortNotes(list) {
    const l = [...list];
    if (sortMode === 'name')    return l.sort((a, b) => byName(a.title || 'Untitled', b.title || 'Untitled'));
    if (sortMode === 'created') return l.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return l.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  }

  function revealFolder(id) {                            // open every ancestor (and the folder) in the sidebar tree
    if (!id) return;
    folderChain(id).forEach(f => expanded.add(f.id));
    persistExpanded();
  }
  function persistExpanded() { try { localStorage.setItem('notes-tree-open', JSON.stringify([...expanded])); } catch {} }

  // Editor HTML as stored: blocks that were emptied out (no text, no <br>) are dropped.
  function contentHtml(el) {
    const c = el.cloneNode(true);
    for (let i = 0; i < 2; i++) c.querySelectorAll('div:empty, blockquote:empty, h1:empty, h2:empty, h3:empty, pre:empty, p:empty, li:empty').forEach(n => n.remove());
    return c.innerHTML.replace(/\u200b/g, '');
  }

  // Plain-text cache so search doesn't re-parse every note's HTML on each keystroke.
  const plainCache = new Map();                          // id → { stamp, text }
  function plainText(n) {
    const hit = plainCache.get(n.id);
    if (hit && hit.stamp === n.updatedAt) return hit.text;
    const text = stripHtml(n.content || '');
    plainCache.set(n.id, { stamp: n.updatedAt, text });
    return text;
  }

  function folderLabel(folderId) { return folderId ? getFolderPath(folderId) : 'Vault'; }

  // Strip HTML tags to get plain text (for word count / previews)
  function stripHtml(html) {
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    return tmp.textContent || tmp.innerText || '';
  }

  function getPreviewText(note) {
    return stripHtml(note.content).trim().slice(0, 160) || 'No additional text yet.';
  }

  function colorForTag(tagName) {
    const t = tags.find(t => t.name === tagName);
    return t ? t.color : '#9ca3af';
  }

  function greetingText() {
    const h = new Date().getHours();
    const part = h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
    const name = (settings.displayName || '').trim();
    return `${part}${name ? ', ' + name : ''} 👋`;
  }

  // Floating panel position helper (shared by nmenu / notif panel)
  function positionFloat(el, anchor) {
    const r = anchor.getBoundingClientRect();
    el.style.top  = (r.bottom + 4) + 'px';
    el.style.left = r.left + 'px';
    el.style.display = 'block';
    requestAnimationFrame(() => {
      const dr = el.getBoundingClientRect();
      if (dr.right > window.innerWidth - 8)  el.style.left = (window.innerWidth - dr.width - 8) + 'px';
      if (dr.bottom > window.innerHeight - 8) el.style.top  = (r.top - dr.height - 4) + 'px';
    });
  }

  // ═══════════════════════════════════════════
  // FORMATTING
  // ═══════════════════════════════════════════

  // Commands that have a queryable state
  const QUERYABLE = ['bold','italic','underline','strikeThrough','insertUnorderedList','insertOrderedList','justifyLeft','justifyCenter','justifyRight'];

  function execFmt(cmd) {
    noteContent.focus();
    document.execCommand(cmd, false, null);
    scheduleSave();
  }

  // ═══════════════════════════════════════════
  // SETTINGS
  // ═══════════════════════════════════════════
  let settings = { ...DEFAULTS };

  function loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem('notes-settings') || '{}');
      settings = { ...DEFAULTS, ...saved };
    } catch { settings = { ...DEFAULTS }; }
  }

  function saveSettings() {
    localStorage.setItem('notes-settings', JSON.stringify(settings));
  }

  function hexToRgb(hex) {
    const m = hex.replace('#', '').match(/.{1,2}/g).map(x => parseInt(x, 16));
    return { r: m[0], g: m[1], b: m[2] };
  }
  function darkenHex(hex, amt = 0.15) {
    const { r, g, b } = hexToRgb(hex);
    const f = v => Math.max(0, Math.round(v * (1 - amt)));
    return `rgb(${f(r)},${f(g)},${f(b)})`;
  }
  function rgbaFromHex(hex, alpha) {
    const { r, g, b } = hexToRgb(hex);
    return `rgba(${r},${g},${b},${alpha})`;
  }

  function applySettings() {
    const html = document.documentElement;
    html.setAttribute('data-theme',        settings.theme);
    html.setAttribute('data-font',         settings.font);
    html.setAttribute('data-line-height',  settings.lineHeight);
    html.setAttribute('data-sidebar',      settings.sidebarWidth);
    html.setAttribute('data-editor-width', settings.editorWidth);
    html.style.setProperty('--font-size',  settings.fontSize + 'px');

    if (settings.accent === 'custom') {
      const hex = settings.customAccentHex || DEFAULTS.customAccentHex;
      html.removeAttribute('data-accent');
      html.style.setProperty('--accent', hex);
      html.style.setProperty('--accent-dim', darkenHex(hex));
      html.style.setProperty('--accent-subtle', rgbaFromHex(hex, .12));
    } else {
      html.setAttribute('data-accent', settings.accent);
      html.style.removeProperty('--accent');
      html.style.removeProperty('--accent-dim');
      html.style.removeProperty('--accent-subtle');
    }

    syncSettingsUI();
  }

  function syncSettingsUI() {
    document.querySelectorAll('#themeGrid .theme-card').forEach(el =>
      el.classList.toggle('active', el.dataset.theme === settings.theme));
    document.querySelectorAll('#fontOptions .font-card').forEach(el =>
      el.classList.toggle('active', el.dataset.font === settings.font));
    fontSizeSlider.value         = settings.fontSize;
    fontSizeValue.textContent    = settings.fontSize + 'px';
    document.querySelectorAll('#lineHeightOptions .seg-btn').forEach(el =>
      el.classList.toggle('active', el.dataset.lh === settings.lineHeight));
    document.querySelectorAll('#accentOptions .accent-dot').forEach(el =>
      el.classList.toggle('active', el.dataset.accent === settings.accent));
    $('customAccentSwatch').classList.toggle('active', settings.accent === 'custom');
    $('customAccentPicker').value = settings.customAccentHex;
    document.querySelectorAll('#sidebarWidthOptions .seg-btn').forEach(el =>
      el.classList.toggle('active', el.dataset.width === settings.sidebarWidth));
    document.querySelectorAll('#editorWidthOptions .seg-btn').forEach(el =>
      el.classList.toggle('active', el.dataset.ew === settings.editorWidth));
    displayNameInput.value = settings.displayName;
  }

  function resetSettings() {
    settings = { ...DEFAULTS };
    saveSettings();
    applySettings();
  }

  function openSettings() {
    settingsPanel.classList.remove('hidden');
    settingsOverlay.classList.remove('hidden');
    syncSettingsUI();
  }

  function closeSettings() {
    settingsPanel.classList.add('hidden');
    settingsOverlay.classList.add('hidden');
  }

  // ═══════════════════════════════════════════
  // VIEW HELPERS
  // ═══════════════════════════════════════════
  const VIEW_KEYWORDS = ['home', 'starred', 'archive', 'trash'];
  function isFolderView(v) { return !VIEW_KEYWORDS.includes(v); }

  function refreshAll() {
    renderSidebar();
    if (!notesHome.classList.contains('hidden')) renderHome();
    if (activeId) renderCrumbs(getNote(activeId));
  }

  // ═══════════════════════════════════════════
  // SIDEBAR RENDER
  // ═══════════════════════════════════════════
  const ICO_FILE  = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`;
  const ICO_STARF = `<svg class="note-row-star" width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;

  function renderSidebarCounts() {
    $('countStarred').textContent = notes.filter(n => n.starred && !n.archived && !n.trashed).length;
    $('countArchive').textContent = notes.filter(n => n.archived && !n.trashed).length;
    $('countTrash').textContent   = notes.filter(n => n.trashed).length;
  }

  function noteRowHtml(n) {
    return `
      <button class="note-row${n.id === activeId ? ' active' : ''}" data-id="${n.id}">
        ${ICO_FILE}
        <span class="note-row-title">${esc(n.title || 'Untitled')}</span>
        ${n.starred ? ICO_STARF : ''}
      </button>`;
  }

  const ICO_FOLDER_SVG  = `<svg class="folder-ico" width="12" height="12" viewBox="0 0 24 24" fill="currentColor" stroke="none"><path d="M4 5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-9l-2-2H4z" opacity=".9"/></svg>`;
  const ICO_FOLDER_LG   = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`;
  const ICO_FOLDER_TILE = `<svg width="64" height="54" viewBox="0 0 64 54" fill="currentColor"><path d="M0 12C0 8.7 2.7 6 6 6h18l4 6h30c3.3 0 6 2.7 6 6v30c0 3.3-2.7 6-6 6H6C2.7 54 0 51.3 0 48V12z"/><path d="M0 18h64V12H0z" opacity=".18"/></svg>`;
  const ICO_FOLDER_ROW  = `<svg width="18" height="15" viewBox="0 0 64 54" fill="currentColor"><path d="M0 12C0 8.7 2.7 6 6 6h18l4 6h30c3.3 0 6 2.7 6 6v30c0 3.3-2.7 6-6 6H6C2.7 54 0 51.3 0 48V12z"/></svg>`;
  const ICO_NOTE_ROW    = `<svg width="14" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`;
  const ICO_OPTS_SVG    = `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="none"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg>`;

  function folderMetaText(f) {
    const st = curStats.get(f.id) || { notes: 0, folders: 0 };
    return [
      `${st.notes} note${st.notes !== 1 ? 's' : ''}`,
      st.folders ? `${st.folders} folder${st.folders !== 1 ? 's' : ''}` : '',
    ].filter(Boolean).join(' · ');
  }

  function folderItemRowHtml(f) {
    const metaStr = folderMetaText(f);
    const where = (showPaths && f.parentId) ? getFolderPath(f.parentId) : '';
    const nameHtml = pendingRenameId === f.id
      ? `<input class="folder-rename-main" data-id="${f.id}" value="${esc(f.name)}" />`
      : null;

    if (homeViewMode === 'card') {
      return `
        <div class="folder-icon-tile${currentView === f.id ? ' active' : ''}" data-folder-id="${f.id}" data-drop="${f.id}" draggable="true">
          <div class="fit-icon">${ICO_FOLDER_TILE}</div>
          ${nameHtml || `<span class="fit-name">${esc(f.name)}</span>`}
          <span class="fit-meta">${where ? esc(where) : metaStr}</span>
          ${f.pinned ? `<span class="fit-pin"></span>` : ''}
          <button class="fir-opts" data-id="${f.id}" title="Folder options">${ICO_OPTS_SVG}</button>
        </div>`;
    }

    return `
      <div class="file-list-row${currentView === f.id ? ' active' : ''}" data-folder-id="${f.id}" data-drop="${f.id}" draggable="true">
        <div class="flr-name-cell">
          <span class="flr-ico flr-ico--folder">${ICO_FOLDER_ROW}</span>
          ${nameHtml || `<span class="flr-name">${esc(f.name)}</span>`}
          ${where ? `<span class="flr-path">${esc(where)}</span>` : ''}
          ${f.pinned ? `<span class="flr-pin-dot"></span>` : ''}
        </div>
        <span class="flr-date">${fmt(new Date(curStats.get(f.id)?.activity || f.updatedAt || f.createdAt || Date.now()).toISOString())}</span>
        <span class="flr-count">${metaStr}</span>
        <span class="flr-kind">Folder</span>
        <div class="flr-actions">
          <button class="fir-opts" data-id="${f.id}" title="Folder options">${ICO_OPTS_SVG}</button>
        </div>
      </div>`;
  }

  const ICO_CHEV = `<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 6 15 12 9 18"/></svg>`;
  const ICO_VAULT = `<svg class="folder-ico" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9.5 12 3l9 6.5V20a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M9 21v-7h6v7"/></svg>`;

  function treeNoteHtml(n, depth) {
    return `<button class="tree-note note-row${n.id === activeId ? ' active' : ''}" data-id="${n.id}" draggable="true" style="padding-left:${10 + depth * 14 + 14}px" title="${esc(folderLabel(n.folderId))}">
      ${ICO_FILE}<span class="note-row-title">${esc(n.title || 'Untitled')}</span>${n.starred ? ICO_STARF : ''}
    </button>`;
  }

  function treeFolderHtml(f, depth) {
    const st    = curStats.get(f.id) || { notes: 0, subs: 0, direct: 0 };
    const open  = expanded.has(f.id);
    const subs  = childFolders(f.id).sort((a, b) => (!!b.pinned - !!a.pinned) || byName(a.name, b.name));
    const kids  = open ? liveNotes().filter(n => n.folderId === f.id).sort((a, b) => byName(a.title || 'Untitled', b.title || 'Untitled')) : [];
    const hasKids = st.subs > 0 || st.direct > 0;
    let html = `
      <div class="tree-row folder-row${currentView === f.id && !activeId ? ' active' : ''}" data-folder-id="${f.id}" data-drop="${f.id}" draggable="true" style="padding-left:${6 + depth * 14}px">
        <button class="tree-chev${open ? ' open' : ''}${hasKids ? '' : ' tree-chev--empty'}" data-toggle="${f.id}" tabindex="-1" aria-label="Toggle folder">${ICO_CHEV}</button>
        ${ICO_FOLDER_SVG}
        <span class="folder-name">${esc(f.name)}</span>
        ${f.pinned ? `<span class="folder-pin-dot"></span>` : ''}
        <span class="folder-count">${st.notes || ''}</span>
        <button class="fir-opts tree-opts" data-id="${f.id}" title="Folder options">${ICO_OPTS_SVG}</button>
      </div>`;
    if (open) html += subs.map(c => treeFolderHtml(c, depth + 1)).join('') + kids.map(n => treeNoteHtml(n, depth + 1)).join('');
    return html;
  }

  function renderFolderTree() {
    // Pinned shortcuts
    const pinned = folders.filter(f => f.pinned).sort((a, b) => byName(a.name, b.name));
    $('pinnedBlock').classList.toggle('hidden', !pinned.length);
    $('pinnedList').innerHTML = pinned.map(f => `
      <div class="folder-row pinned-row${currentView === f.id && !activeId ? ' active' : ''}" data-folder-id="${f.id}" data-drop="${f.id}" title="${esc(getFolderPath(f.id))}" style="padding-left:8px">
        ${ICO_FOLDER_SVG}<span class="folder-name">${esc(f.name)}</span>
        <span class="folder-count">${curStats.get(f.id)?.notes || ''}</span>
      </div>`).join('');

    // Full tree: Vault root, then every folder (expandable), notes under open folders
    const roots = childFolders(null).sort((a, b) => (!!b.pinned - !!a.pinned) || byName(a.name, b.name));
    folderTree.innerHTML = `
      <div class="tree-row tree-root folder-row${currentView === 'home' && !activeId ? ' active' : ''}" data-view="home" data-drop="root" style="padding-left:8px">
        ${ICO_VAULT}<span class="folder-name">All notes</span>
        <span class="folder-count">${liveNotes().length || ''}</span>
      </div>
      ${roots.length ? roots.map(f => treeFolderHtml(f, 0)).join('') : `<div class="folder-empty-hint">No folders yet — create one to organise notes.</div>`}`;
  }

  function renderRecentList() {
    const recent = sortNotesByUpdated(liveNotes()).slice(0, 6);
    recentList.innerHTML = recent.length
      ? recent.map(n => `
          <button class="recent-item${n.id === activeId ? ' active' : ''}" data-id="${n.id}">
            <span class="recent-item-title">${esc(n.title || 'Untitled')}</span>
            ${n.folderId ? `<span class="recent-item-path">${esc(getFolderPath(n.folderId))}</span>` : ''}
          </button>`).join('')
      : `<div class="recent-empty">No notes yet</div>`;
  }
  const sortNotesByUpdated = list => [...list].sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));

  function renderSidebar() {
    curStats = folderStats();
    renderSidebarCounts();
    renderFolderTree();
    renderRecentList();
    document.querySelectorAll('.qnav-item[data-quick]').forEach(el =>
      el.classList.toggle('active', el.dataset.quick === currentView && !activeId));
  }

  // ═══════════════════════════════════════════
  // HOME DASHBOARD RENDER
  // ═══════════════════════════════════════════
  function homeEmptyHtml(title, sub) {
    return `
      <div class="home-empty">
        <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
        <p>${title}</p>
        <span>${sub}</span>
      </div>`;
  }

  function emptyHintForView() {
    if (currentView === 'starred') return 'Star notes to see them here.';
    if (currentView === 'archive') return 'Archived notes show up here.';
    if (currentView === 'trash')   return 'Deleted notes show up here.';
    if (isFolderView(currentView)) return 'No notes in this folder yet.';
    return 'Create a note to get started.';
  }

  function contextText() {
    if (currentView === 'home')    return 'All your notes, organized.';
    if (currentView === 'starred') return "Notes you've starred.";
    if (currentView === 'archive') return 'Archived notes.';
    if (currentView === 'trash')   return 'Deleted notes — restore or delete forever.';
    const f = folders.find(f => f.id === currentView);
    return f ? getFolderPath(f.id) : 'All your notes, organized.';
  }

  function updateHomeHeader() {
    const isFolder = isFolderView(currentView);

    if (isFolder) {
      homeGreeting.classList.add('hidden');
      const parts = folderChain(currentView);
      homeContext.innerHTML = `<nav class="breadcrumb">
        <span class="bc-link" data-view="home" data-drop="root">Home</span>
        ${parts.map((f, i) => `
          <span class="bc-sep">/</span>
          ${i < parts.length - 1
            ? `<span class="bc-link" data-view="${f.id}" data-drop="${f.id}">${esc(f.name)}</span>`
            : `<span class="bc-current">${esc(f.name)}</span>`}
        `).join('')}
      </nav>`;
    } else {
      homeGreeting.classList.remove('hidden');
      homeGreeting.textContent = greetingText();
      homeContext.textContent  = contextText();
    }

    const isSpecial = currentView === 'archive' || currentView === 'trash';
    btnCreate.classList.toggle('hidden', isSpecial);
    const btnFolderMain = $('btnNewFolderMain');
    if (btnFolderMain) btnFolderMain.classList.toggle('hidden', isSpecial || currentView === 'starred');
    btnSelect.classList.toggle('active', bulkMode);
    sortSelect.value = sortMode;
    document.querySelectorAll('.view-toggle-btn').forEach(b =>
      b.classList.toggle('active', b.dataset.vmode === homeViewMode));
  }

  function getBaseList() {
    let list;
    if (currentView === 'home')         list = notes.filter(n => !n.folderId && !n.archived && !n.trashed);
    else if (currentView === 'starred') list = notes.filter(n => n.starred && !n.archived && !n.trashed);
    else if (currentView === 'archive') list = notes.filter(n => n.archived && !n.trashed);
    else if (currentView === 'trash')   list = notes.filter(n => n.trashed);
    else                                list = notes.filter(n => n.folderId === currentView && !n.archived && !n.trashed);
    return sortNotes(list);
  }

  // Searching inside Home or a folder is recursive: it covers every sub-folder below.
  function isTreeView() { return currentView === 'home' || isFolderView(currentView); }

  function noteMatches(n, q) {
    const hay = (n.title + ' ' + plainText(n)).toLowerCase();
    return q.toLowerCase().split(/\s+/).filter(Boolean).every(t => hay.includes(t));
  }

  function getFilteredHomeList() {
    if (!homeQuery) return getBaseList();
    let list;
    if (isTreeView()) {
      const scope = currentView === 'home' ? null : descendantFolderIds(currentView);
      list = liveNotes().filter(n => !scope || scope.has(n.folderId));
    } else {
      list = getBaseList();
    }
    return sortNotes(list.filter(n => noteMatches(n, homeQuery)));
  }

  function pathChipHtml(n, cls) {
    return showPaths ? `<span class="${cls}" title="${esc(folderLabel(n.folderId))}">${esc(folderLabel(n.folderId))}</span>` : '';
  }

  function noteCardHtml(n) {
    if (deleteConfirmNoteId === n.id) {
      return `
        <div class="note-card note-card--confirm">
          <div class="note-card-confirm-body">
            <p>Delete "<strong>${esc(n.title || 'Untitled')}</strong>" forever?</p>
            <div class="note-card-confirm-actions">
              <button class="cf-cancel" data-id="${n.id}">Cancel</button>
              <button class="cf-danger" data-id="${n.id}">Delete forever</button>
            </div>
          </div>
        </div>`;
    }

    const isSelected = bulkMode && selectedNoteIds.has(n.id);
    const bulkClass  = bulkMode ? ` nc-selectable${isSelected ? ' nc-selected' : ''}` : '';
    const cbHtml     = bulkMode ? `
      <div class="note-card-cb">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
      </div>` : '';

    const color = n.color || (n.tag ? colorForTag(n.tag) : null);
    const preview = esc(getPreviewText(n));
    const starBtn = (bulkMode || currentView === 'trash' || currentView === 'archive') ? '' : `
      <button class="note-card-star${n.starred ? ' active' : ''}" data-action="star" data-id="${n.id}" title="Star">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="${n.starred ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
      </button>`;

    const icoRestore = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>`;
    const icoTrash    = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`;
    const icoMenu     = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.5" fill="currentColor" stroke="none"/></svg>`;

    let quickHtml;
    if (currentView === 'trash') {
      quickHtml = `
        <button class="note-card-quick" data-action="restore" data-id="${n.id}" title="Restore">${icoRestore}</button>
        <button class="note-card-quick note-card-quick--danger" data-action="delete-forever" data-id="${n.id}" title="Delete forever">${icoTrash}</button>`;
    } else if (currentView === 'archive') {
      quickHtml = `
        <button class="note-card-quick" data-action="unarchive" data-id="${n.id}" title="Unarchive">${icoRestore}</button>
        <button class="note-card-menu" data-action="menu" data-id="${n.id}" title="More">${icoMenu}</button>`;
    } else {
      quickHtml = `<button class="note-card-menu" data-action="menu" data-id="${n.id}" title="More">${icoMenu}</button>`;
    }

    return `
      <div class="note-card${bulkClass}" data-id="${n.id}" draggable="true" style="${color ? `--card-accent:${color}` : ''}">
        ${cbHtml}
        <div class="note-card-top">
          <h4 class="note-card-title">${esc(n.title || 'Untitled')}</h4>
          ${starBtn}
        </div>
        <p class="note-card-preview">${preview}</p>
        ${pathChipHtml(n, 'nc-path')}
        <div class="note-card-foot">
          <span class="note-card-time">${fmt(n.updatedAt)}</span>
          <div class="note-card-quick-group">${quickHtml}</div>
        </div>
      </div>`;
  }

  function noteListItemHtml(n) {
    if (deleteConfirmNoteId === n.id) {
      return `
        <div class="note-item note-item--confirm" data-id="${n.id}">
          <p>Delete "<strong>${esc(n.title || 'Untitled')}</strong>" forever?</p>
          <div class="note-card-confirm-actions">
            <button class="cf-cancel" data-id="${n.id}">Cancel</button>
            <button class="cf-danger" data-id="${n.id}">Delete forever</button>
          </div>
        </div>`;
    }

    const isSelected = bulkMode && selectedNoteIds.has(n.id);
    const bulkClass  = bulkMode ? ` nc-selectable${isSelected ? ' nc-selected' : ''}` : '';
    const cbHtml     = bulkMode ? `
      <div class="note-item-cb">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
      </div>` : '';

    const color   = n.color || (n.tag ? colorForTag(n.tag) : null);
    const preview = getPreviewText(n);

    const starBtn = (bulkMode || currentView === 'trash' || currentView === 'archive') ? '' : `
      <button class="note-item-star${n.starred ? ' active' : ''}" data-action="star" data-id="${n.id}" title="Star">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="${n.starred ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
      </button>`;

    const icoRestore = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>`;
    const icoTrash   = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`;
    const icoMenu    = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.5" fill="currentColor" stroke="none"/></svg>`;

    let quickHtml;
    if (currentView === 'trash') {
      quickHtml = `
        <button class="note-item-quick" data-action="restore" data-id="${n.id}" title="Restore">${icoRestore}</button>
        <button class="note-item-quick note-item-quick--danger" data-action="delete-forever" data-id="${n.id}" title="Delete forever">${icoTrash}</button>`;
    } else if (currentView === 'archive') {
      quickHtml = `
        <button class="note-item-quick" data-action="unarchive" data-id="${n.id}" title="Unarchive">${icoRestore}</button>
        <button class="note-item-menu" data-action="menu" data-id="${n.id}" title="More">${icoMenu}</button>`;
    } else {
      quickHtml = `<button class="note-item-menu" data-action="menu" data-id="${n.id}" title="More">${icoMenu}</button>`;
    }

    if (homeViewMode === 'list') {
      const wordCount = preview ? preview.split(/\s+/).filter(Boolean).length : 0;
      return `
        <div class="file-list-row${bulkClass}" data-id="${n.id}" draggable="true" style="${color ? `--card-accent:${color}` : ''}">
          <div class="flr-name-cell">
            ${cbHtml}
            <span class="flr-ico flr-ico--note">${ICO_NOTE_ROW}</span>
            <span class="flr-name">${esc(n.title || 'Untitled')}</span>
            ${pathChipHtml(n, 'flr-path')}
            ${n.starred ? `<span class="flr-star-dot" title="Starred"></span>` : ''}
          </div>
          <span class="flr-date">${fmt(n.updatedAt)}</span>
          <span class="flr-count">${wordCount ? `${wordCount} w` : '—'}</span>
          <span class="flr-kind">Note</span>
          <div class="flr-actions">
            ${starBtn}
            <div style="display:flex;gap:2px">${quickHtml}</div>
          </div>
        </div>`;
    }

    return `
      <div class="note-item${bulkClass}" data-id="${n.id}" draggable="true" style="${color ? `--card-accent:${color}` : ''}">
        ${cbHtml}
        <div class="note-item-main">
          <span class="note-item-title">${esc(n.title || 'Untitled')}</span>
          <span class="note-item-preview">${esc(preview)}</span>
          ${pathChipHtml(n, 'nc-path')}
        </div>
        <div class="note-item-meta">
          <span class="note-item-time">${fmt(n.updatedAt)}</span>
          ${starBtn}
          <div style="display:flex;gap:2px">${quickHtml}</div>
        </div>
      </div>`;
  }

  function sectionHtml(tagName, list) {
    const color = tagName ? colorForTag(tagName) : '#9ca3af';
    const label = tagName || 'Untagged';
    const head  = `
      <div class="note-section-head">
        <span class="note-section-dot" style="background:${color}"></span>
        <span class="note-section-title">${esc(label)}</span>
        <span class="note-section-count">${list.length}</span>
        <button class="note-section-add" data-tag="${esc(tagName)}" title="New note in ${esc(label)}">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
        </button>
      </div>`;

    if (homeViewMode === 'list') {
      return `
        <div class="file-list-section-label" style="--sec-color:${color}">
          <span class="fls-dot" style="background:${color}"></span>
          ${esc(label)}
          <span class="fls-count">${list.length}</span>
        </div>
        ${list.map(noteListItemHtml).join('')}`;
    }

    return `
      <div class="note-section">
        ${head}
        <div class="note-card-grid">
          <button class="note-card note-card--new" data-tag="${esc(tagName)}">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
            New note
          </button>
          ${list.map(noteCardHtml).join('')}
        </div>
      </div>`;
  }

  function renderHome() {
    curStats = folderStats();
    updateHomeHeader();

    const isHome   = currentView === 'home';
    const isFolder = isFolderView(currentView);
    const searching = !!homeQuery && (isHome || isFolder);
    showPaths = searching;
    // The whole listing is a drop zone for "move into the folder I'm looking at"
    if (isHome || isFolder) homeSections.dataset.drop = isFolder ? currentView : 'root';
    else delete homeSections.dataset.drop;

    // Special views (starred, archive, trash): flat note list
    if (!isHome && !isFolder) {
      const list = getFilteredHomeList();
      if (!list.length) {
        homeSections.innerHTML = homeEmptyHtml(
          homeQuery ? 'No matching notes' : 'Nothing here',
          homeQuery ? 'Try a different search' : emptyHintForView());
        return;
      }
      homeSections.innerHTML = homeViewMode === 'list'
        ? `<div class="file-list-header">
            <span class="flh-name">Name</span>
            <span class="flh-date">Modified</span>
            <span class="flh-count">Words</span>
            <span class="flh-kind">Kind</span>
            <span class="flh-actions"></span>
          </div>
          <div class="file-list">${list.map(noteListItemHtml).join('')}</div>`
        : `<div class="note-card-grid">${list.map(noteCardHtml).join('')}</div>`;
      return;
    }

    // Home or folder view: folder list + notes
    const parentId = isFolder ? currentView : null;
    let sortedFolders;
    if (searching) {
      const scope = isFolder ? descendantFolderIds(currentView) : null;
      const q = homeQuery.toLowerCase();
      sortedFolders = folders.filter(f => (!scope || (scope.has(f.id) && f.id !== currentView)) && f.name.toLowerCase().includes(q)).sort(cmpFolders);
    } else {
      sortedFolders = childFolders(parentId).sort(cmpFolders);
    }
    const noteList = getFilteredHomeList();
    const flat = isFolder || searching;           // flat list instead of tag sections

    const hasPendingFolder = !searching && pendingNewFolder && (pendingNewFolder.parentId || null) === parentId;
    const newFolderHtml = hasPendingFolder
      ? homeViewMode === 'card'
        ? `<div class="folder-icon-tile folder-icon-tile--new">
            <div class="fit-icon" style="opacity:.4">${ICO_FOLDER_TILE}</div>
            <input class="folder-new-input-main fit-name" data-parent-id="${parentId || ''}" placeholder="Folder name…" />
          </div>`
        : `<div class="file-list-row file-list-row--new">
            <div class="flr-name-cell">
              <span class="flr-ico flr-ico--folder" style="opacity:.4">${ICO_FOLDER_ROW}</span>
              <input class="folder-new-input-main" data-parent-id="${parentId || ''}" placeholder="Folder name…" />
            </div>
          </div>`
      : '';

    let html = '';

    const hasFolderSection = sortedFolders.length || hasPendingFolder;

    if (homeViewMode === 'list' && (hasFolderSection || noteList.length)) {
      // Unified Finder-style list: single header + all sections as rows
      const LIST_HEADER = `<div class="file-list-header">
        <span class="flh-name">Name</span>
        <span class="flh-date">Modified</span>
        <span class="flh-count">Items</span>
        <span class="flh-kind">Kind</span>
        <span class="flh-actions"></span>
      </div>`;

      let listBody = '';

      if (hasFolderSection) {
        const folderItems = sortedFolders.map(f => folderItemRowHtml(f)).join('') + newFolderHtml;
        listBody += `<div class="file-list-section-label">
          <svg width="11" height="9" viewBox="0 0 64 54" fill="currentColor" style="opacity:.5"><path d="M0 12C0 8.7 2.7 6 6 6h18l4 6h30c3.3 0 6 2.7 6 6v30c0 3.3-2.7 6-6 6H6C2.7 54 0 51.3 0 48V12z"/></svg>
          Folders
          <span class="fls-count">${sortedFolders.length}</span>
        </div>${folderItems}`;
      }

      if (noteList.length) {
        if (flat) {
          const noteLabel = searching ? 'Matching notes' : 'Notes in this folder';
          listBody += `<div class="file-list-section-label">
            <svg width="14" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="opacity:.5"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
            ${noteLabel}
            <span class="fls-count">${noteList.length}</span>
          </div>${noteList.map(noteListItemHtml).join('')}`;
        } else {
          const groups = {};
          noteList.forEach(n => { const key = n.tag || ''; (groups[key] = groups[key] || []).push(n); });
          const orderedKeys = [
            ...tags.map(t => t.name).filter(name => groups[name]),
            ...Object.keys(groups).filter(k => k && !tags.some(t => t.name === k)),
            ...(groups[''] ? [''] : []),
          ];
          listBody += orderedKeys.map(key => sectionHtml(key, groups[key])).join('');
        }
      }

      html += `<div class="home-section home-section--unified-list">
        ${LIST_HEADER}
        <div class="file-list">${listBody}</div>
      </div>`;

    } else {
      // Card mode: folders + notes as separate sections
      if (hasFolderSection) {
        const folderItems = sortedFolders.map(f => folderItemRowHtml(f)).join('') + newFolderHtml;
        html += `<div class="home-section home-section--folders">
          <div class="home-section-head">
            <span class="home-section-title">Folders</span>
            <span class="home-section-count">${sortedFolders.length}</span>
          </div>
          <div class="folder-icon-grid">${folderItems}</div>
        </div>`;
      }

      if (noteList.length) {
        html += `<div class="home-section home-section--notes">`;
        if (hasFolderSection) {
          const noteLabel = searching ? 'Matching notes' : isFolder ? 'Notes in this folder' : 'Notes';
          html += `<div class="home-section-head">
            <span class="home-section-title">${noteLabel}</span>
            <span class="home-section-count">${noteList.length}</span>
          </div>`;
        }
        if (flat) {
          html += `<div class="note-card-grid">${noteList.map(noteCardHtml).join('')}</div>`;
        } else {
          const groups = {};
          noteList.forEach(n => { const key = n.tag || ''; (groups[key] = groups[key] || []).push(n); });
          const orderedKeys = [
            ...tags.map(t => t.name).filter(name => groups[name]),
            ...Object.keys(groups).filter(k => k && !tags.some(t => t.name === k)),
            ...(groups[''] ? [''] : []),
          ];
          html += orderedKeys.map(key => sectionHtml(key, groups[key])).join('');
        }
        html += `</div>`;
      }
    }

    if (!hasFolderSection && !noteList.length) {
      const emptyTitle = homeQuery ? 'No matching notes' : 'Nothing here';
      const emptySub   = homeQuery ? (isFolder ? 'Nothing matches in this folder or its sub-folders.' : 'Try a different search')
        : (isFolder ? 'This folder is empty — drag notes here, or create one.' : 'Create a folder or note to get started.');
      html += homeEmptyHtml(emptyTitle, emptySub);
    }

    homeSections.innerHTML = html;

    if (pendingRenameId) {
      const inp = homeSections.querySelector(`.folder-rename-main[data-id="${CSS.escape(pendingRenameId)}"]`);
      if (inp) { inp.focus(); inp.select(); }
    }
    if (pendingNewFolder) {
      const inp = homeSections.querySelector('.folder-new-input-main');
      if (inp) inp.focus();
    }
  }

  // ═══════════════════════════════════════════
  // NAVIGATION + ROUTING
  // Every location is a URL (#/f/<folderId>, #/n/<noteId>, #/starred …) so the
  // browser Back button works and a reload lands where you were.
  // ═══════════════════════════════════════════
  function routeHash() {
    if (activeView === 'tasks') return taskSel ? '#/tasks/' + taskSel : '#/tasks';
    if (activeId) return '#/n/' + activeId;
    if (currentView === 'home') return '#/';
    return isFolderView(currentView) ? '#/f/' + currentView : '#/' + currentView;
  }

  // mode: 'push' (new history entry) | 'replace' | 'none' (only remember it — used when the URL already changed, e.g. Back)
  function syncHash(mode = 'push') {
    const h = routeHash();
    try { localStorage.setItem('notes-last-route', h); } catch {}
    if (mode === 'none' || (location.hash || '#/') === h) return;
    history[mode === 'replace' ? 'replaceState' : 'pushState'](null, '', h);
  }

  function goTo(view, { push = true } = {}) {
    if (bulkMode) exitBulkMode();
    flushSave();
    currentView = view;
    homeQuery = ''; homeSearchInput.value = ''; homeSearchClear.classList.add('hidden');
    activeId = null;
    editor.classList.add('hidden');
    notesHome.classList.remove('hidden');
    if (activeView !== 'notes') switchView('notes', { push: false, refresh: false });
    if (isFolderView(view)) revealFolder(view);
    renderSidebar();
    renderHome();
    syncHash(push ? 'push' : 'none');
  }

  function applyHash(hash, opts = { push: false }) {
    const t = (hash || '').match(/^#\/tasks(?:\/([\w-]+))?$/);
    if (t) return openTasks(t[1] || null, opts);
    const m = (hash || '').match(/^#\/(?:(f|n)\/([\w-]+)|(starred|archive|trash))?$/);
    if (m && m[1] === 'n' && getNote(m[2])) return openNote(m[2], opts);
    if (m && m[1] === 'f' && folderById(m[2])) return goTo(m[2], opts);
    if (m && m[3]) return goTo(m[3], opts);
    goTo('home', opts);
  }

  window.addEventListener('popstate', () => applyHash(location.hash));

  // ═══════════════════════════════════════════
  // OPEN / CLOSE NOTE
  // ═══════════════════════════════════════════
  // Which list should "Back" return to for this note?
  function viewForNote(n) {
    if (currentView === 'starred' && n.starred && !n.archived && !n.trashed) return 'starred';
    if (n.trashed)  return 'trash';
    if (n.archived) return 'archive';
    return n.folderId || 'home';
  }

  function openNote(id, { push = true } = {}) {
    const note = getNote(id);
    if (!note) return;
    if (activeId && activeId !== id) flushSave();
    if (activeView !== 'notes') switchView('notes', { push: false, refresh: false });
    if (bulkMode) exitBulkMode();
    activeId = id;
    currentView = viewForNote(note);
    if (note.folderId) revealFolder(note.folderId);

    notesHome.classList.add('hidden');
    editor.classList.remove('hidden');

    noteTitle.value      = note.title === 'Untitled' ? '' : note.title;
    noteContent.innerHTML = note.content || '';
    rich.linkify(noteContent);

    saveStatus.textContent = '';
    saveStatus.className   = 'save-badge';
    btnEditorStar.classList.toggle('active', !!note.starred);

    updateFooter(note);
    renderCrumbs(note);
    renderSidebar();
    autoGrow(noteTitle);
    syncHash(push ? 'push' : 'none');

    setTimeout(() => {
      if (activeId !== id) return;
      autoGrow(noteTitle);
      const blank = !note.content && (!note.title || note.title === 'Untitled');
      if (blank) { noteTitle.focus(); return; }
      noteContent.focus();
      if (note.content) placeCaret(noteContent, false);
    }, 30);
  }

  function closeEditor() { goTo(currentView); }

  // Slim breadcrumb in the top bar: Vault / Work / Integrity / <this note>
  function renderCrumbs(note) {
    if (!note) { editorCrumbs.innerHTML = ''; $('noteProps').innerHTML = ''; return; }
    const chain = folderChain(note.folderId);
    editorCrumbs.innerHTML = `
      <span class="crumb crumb-link" data-view="home" data-drop="root">Vault</span>
      ${chain.map(f => `<span class="crumb-sep">/</span><span class="crumb crumb-link" data-view="${f.id}" data-drop="${f.id}">${esc(f.name)}</span>`).join('')}
      <span class="crumb-sep">/</span><span class="crumb crumb-current">${esc(note.title && note.title !== 'Untitled' ? note.title : 'Untitled')}</span>
      <button class="crumb-move" id="btnCrumbMove" title="Move this note to another folder">Move</button>`;
    renderNoteProps(note);
  }

  // Property chips under the title: tag, task fields (for task notes), last edited.
  function renderNoteProps(note) {
    const hasTag = !!note.tag;
    let html = hasTag
      ? `<button class="np-chip" data-np="tag"><span class="t-dot" style="background:${colorForTag(note.tag)}"></span>${esc(note.tag)}</button>`
      : `<button class="np-chip np-chip--ghost" data-np="tag"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.59 13.41 11 22l-9-9L11 4l9.59 9.41z"/><circle cx="7.5" cy="7.5" r="1" fill="currentColor" stroke="none"/></svg>Add tag</button>`;
    if (note.task) {
      html += `<span class="np-sep"></span>
        <button class="np-chip" data-np="status">${statusPill(note)}</button>
        <button class="np-chip" data-np="priority">${priorityPill(note).replace('t-pri--none', 't-pri--none t-pri--show')}</button>
        <button class="np-chip" data-np="due">${dueChip(note).replace(' empty', ' empty t-due--show')}</button>
        <button class="np-chip np-chip--accent" data-np="open-tasks">Open in Tasks</button>`;
    }
    html += `<span class="np-meta">Edited ${fmt(note.updatedAt)}</span>`;
    $('noteProps').innerHTML = html;
  }

  function updateFooter(note) {
    if (!note) return;
    const plain = plainText(note) || stripHtml(note.content);
    const words = plain.trim() ? plain.trim().split(/\s+/).length : 0;
    const chars = plain.length;
    editorFooter.textContent =
      `${words} word${words !== 1 ? 's' : ''}  ·  ${chars} char${chars !== 1 ? 's' : ''}  ·  Edited ${fmt(note.updatedAt)}`;
  }

  // ═══════════════════════════════════════════
  // CREATE NOTE
  // ═══════════════════════════════════════════
  async function createNote(opts = {}) {
    const folderId = opts.folderId !== undefined ? opts.folderId : (isFolderView(currentView) ? currentView : null);
    const tag = opts.tag || '';
    try {
      const note = await api.create({ title: 'Untitled', content: '', tag, folderId });
      notes.unshift(note);
      openNote(note.id);
    } catch (err) { toast(`Couldn't create note — ${err.message}`); }
  }

  // ═══════════════════════════════════════════
  // AUTO-SAVE
  // The DOM is read synchronously when a save *starts*, so flushSave() can be
  // called right before the editor closes or switches note without losing the
  // last few hundred milliseconds of typing.
  // ═══════════════════════════════════════════
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveStatus.textContent = 'Saving…';
    saveStatus.className   = 'save-badge';
    saveTimer = setTimeout(() => { saveTimer = null; if (activeId) saveNote(activeId); }, 700);
  }

  function flushSave() {
    if (!saveTimer) return Promise.resolve();
    clearTimeout(saveTimer); saveTimer = null;
    return activeId ? saveNote(activeId) : Promise.resolve();
  }

  async function saveNote(id) {
    const note = getNote(id);
    if (!note) return;
    const title   = noteTitle.value.trim() || 'Untitled';
    const content = contentHtml(noteContent);       // save HTML

    try {
      const updated = await api.update(id, { title, content });
      const idx = notes.findIndex(n => n.id === id);
      if (idx !== -1) notes[idx] = { ...notes[idx], ...updated };
      notes.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));

      if (id === activeId) {
        saveStatus.textContent = 'Saved';
        saveStatus.className   = 'save-badge saved';
        setTimeout(() => { if (saveStatus.textContent === 'Saved') { saveStatus.textContent = ''; saveStatus.className = 'save-badge'; } }, 2000);
        updateFooter(getNote(id));
      }
      renderSidebar();
    } catch {
      if (id === activeId) {
        saveStatus.textContent = 'Not saved — retrying';
        saveStatus.className   = 'save-badge failed';
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => { saveTimer = null; if (activeId === id) saveNote(id); }, 3000);
      }
    }
  }

  // Tab closing / reloading mid-edit: fire the save with keepalive so it still lands.
  function saveOnLeave() {
    if (!saveTimer || !activeId) return;
    clearTimeout(saveTimer); saveTimer = null;
    const body = JSON.stringify({ title: noteTitle.value.trim() || 'Untitled', content: contentHtml(noteContent) });
    fetch(`/api/notes/${activeId}`, {
      method: 'PUT', headers: JSON_HDR, body,
      keepalive: body.length < 60000,               // browsers cap keepalive bodies at 64 KB
    }).then(() => { saveStatus.textContent = ''; }).catch(() => {});
  }
  window.addEventListener('pagehide', saveOnLeave);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveOnLeave(); });

  // ═══════════════════════════════════════════
  // ORGANIZE ACTIONS (star / archive / trash / color / tag / folder)
  // ═══════════════════════════════════════════
  async function toggleStar(id) {
    const note = getNote(id); if (!note) return;
    note.starred = !note.starred;
    await api.update(id, { starred: note.starred });
    if (id === activeId) btnEditorStar.classList.toggle('active', note.starred);
    refreshAll();
  }

  async function setArchived(id, val) {
    const note = getNote(id); if (!note) return;
    note.archived = val;
    if (val) note.trashed = false;
    await api.update(id, { archived: val, trashed: note.trashed });
    refreshAll();
  }

  async function setTrashed(id, val) {
    const note = getNote(id); if (!note) return;
    note.trashed = val;
    if (val) note.archived = false;
    await api.update(id, { trashed: val, archived: note.archived });
    if (id === activeId && val) closeEditor();
    refreshAll();
  }

  async function setNoteColor(id, color) {
    const note = getNote(id); if (!note) return;
    note.color = color || null;
    await api.update(id, { color: note.color });
    refreshAll();
  }

  async function setNoteTag(id, tagName) {
    const note = getNote(id); if (!note) return;
    note.tag = tagName || '';
    await api.update(id, { tag: note.tag });
    refreshAll();
  }

  function setNoteFolder(id, folderId) { return moveNotesTo([id], folderId || null); }

  async function toggleFolderPin(id, pinned) {
    const f = folders.find(f => f.id === id); if (!f) return;
    f.pinned = pinned;
    try { await foldersApi.update(id, { pinned }); } catch (err) { f.pinned = !pinned; toast(`Couldn't update folder — ${err.message}`); }
    renderSidebar();
    if (!notesHome.classList.contains('hidden')) renderHome();
  }

  // ═══════════════════════════════════════════
  // MOVING THINGS AROUND THE TREE
  // One code path serves drag-and-drop, the "Move to…" pickers and bulk move.
  // ═══════════════════════════════════════════
  async function moveNotesTo(ids, folderId) {
    folderId = folderId || null;
    const moves = ids.map(getNote).filter(n => n && (n.folderId || null) !== folderId)
                     .map(n => ({ id: n.id, from: n.folderId || null }));
    if (!moves.length) return;

    const apply = async (list, to) => {
      await Promise.all(list.map(m => api.update(m.id, { folderId: to(m) })));
      list.forEach(m => { const n = getNote(m.id); if (n) n.folderId = to(m); });
      if (folderId) revealFolder(folderId);
      if (bulkMode) exitBulkMode();
      refreshAll();
    };

    try {
      await apply(moves, () => folderId);
      const what = moves.length === 1 ? `“${getNote(moves[0].id)?.title || 'Untitled'}”` : `${moves.length} notes`;
      toast(`Moved ${what} to ${folderId ? '“' + folderById(folderId).name + '”' : 'the vault root'}`, {
        undo: () => apply(moves, m => m.from).catch(err => toast(`Undo failed — ${err.message}`)),
      });
    } catch (err) {
      toast(`Couldn't move — ${err.message}`);
      [notes, folders] = await Promise.all([api.getAll(), foldersApi.getAll()]);
      refreshAll();
    }
  }

  async function moveFolderTo(id, parentId) {
    parentId = parentId || null;
    const f = folderById(id);
    if (!f || (f.parentId || null) === parentId) return;
    if (parentId && descendantFolderIds(id).has(parentId)) { toast("A folder can't be moved into itself."); return; }

    const from = f.parentId || null;
    const apply = async to => {
      const upd = await foldersApi.update(id, { parentId: to });
      Object.assign(f, upd);
      if (to) revealFolder(to);
      refreshAll();
    };
    try {
      await apply(parentId);
      toast(`Moved “${f.name}” to ${parentId ? '“' + folderById(parentId).name + '”' : 'the vault root'}`, {
        undo: () => apply(from).catch(err => toast(`Undo failed — ${err.message}`)),
      });
    } catch (err) { toast(`Couldn't move folder — ${err.message}`); }
  }

  async function deleteForever(id) {
    await api.remove(id);
    notes = notes.filter(n => n.id !== id);
    deleteConfirmNoteId = null;
    if (id === activeId) closeEditor();
    refreshAll();
  }

  // ═══════════════════════════════════════════
  // BULK SELECT
  // ═══════════════════════════════════════════
  function enterBulkMode() {
    deleteConfirmNoteId = null;
    bulkMode = true;
    selectedNoteIds.clear();
    btnSelect.classList.add('active');
    renderHome();
    bulkBar.render();
  }

  function exitBulkMode() {
    bulkMode = false;
    selectedNoteIds.clear();
    btnSelect.classList.remove('active');
    bulkBar.hide();
  }

  function toggleCardSelect(id) {
    const el = homeSections.querySelector(
      `.note-card[data-id="${CSS.escape(id)}"], .note-item[data-id="${CSS.escape(id)}"]`
    );
    if (selectedNoteIds.has(id)) {
      selectedNoteIds.delete(id);
      if (el) el.classList.remove('nc-selected');
    } else {
      selectedNoteIds.add(id);
      if (el) el.classList.add('nc-selected');
    }
    bulkBar.render();
  }

  async function bulkMoveToTrash() {
    const ids = [...selectedNoteIds];
    await Promise.all(ids.map(id => {
      const n = getNote(id); if (!n) return;
      n.trashed = true; n.archived = false;
      return api.update(id, { trashed: true, archived: false });
    }));
    exitBulkMode(); refreshAll();
  }

  async function bulkArchive() {
    const ids = [...selectedNoteIds];
    await Promise.all(ids.map(id => {
      const n = getNote(id); if (!n) return;
      n.archived = true; n.trashed = false;
      return api.update(id, { archived: true, trashed: false });
    }));
    exitBulkMode(); refreshAll();
  }

  async function bulkUnarchive() {
    const ids = [...selectedNoteIds];
    await Promise.all(ids.map(id => {
      const n = getNote(id); if (!n) return;
      n.archived = false;
      return api.update(id, { archived: false });
    }));
    exitBulkMode(); refreshAll();
  }

  async function bulkRestore() {
    const ids = [...selectedNoteIds];
    await Promise.all(ids.map(id => {
      const n = getNote(id); if (!n) return;
      n.trashed = false;
      return api.update(id, { trashed: false });
    }));
    exitBulkMode(); refreshAll();
  }

  async function bulkDeleteForever() {
    const ids = [...selectedNoteIds];
    await Promise.all(ids.map(id => api.remove(id)));
    ids.forEach(id => { notes = notes.filter(n => n.id !== id); });
    exitBulkMode(); refreshAll();
  }

  async function bulkStar() {
    const ids = [...selectedNoteIds];
    const allStarred = ids.every(id => getNote(id)?.starred);
    const newVal = !allStarred;
    await Promise.all(ids.map(id => {
      const n = getNote(id); if (!n) return;
      n.starred = newVal;
      return api.update(id, { starred: newVal });
    }));
    exitBulkMode(); refreshAll();
  }

  function bulkMoveToFolder(folderId) { return moveNotesTo([...selectedNoteIds], folderId || null); }

  // ── Bulk action bar ────────────────────────
  const bulkBar = (() => {
    const el = document.createElement('div');
    el.className = 'bulk-bar';
    document.body.appendChild(el);

    const fp = document.createElement('div');
    fp.className = 'bulk-fp';
    document.body.appendChild(fp);

    document.addEventListener('mousedown', ev => {
      if (!fp.contains(ev.target) && !ev.target.closest('[data-bulk-act="move-folder"]')) {
        fp.style.display = 'none';
      }
    });

    fp.addEventListener('click', ev => {
      const btn = ev.target.closest('.bulk-fp-item');
      if (!btn) return;
      fp.style.display = 'none';
      bulkMoveToFolder(btn.dataset.fid || null);
    });

    const icoTrash   = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`;
    const icoArchive = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="5" rx="1"/><path d="M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9"/><line x1="10" y1="13" x2="14" y2="13"/></svg>`;
    const icoFolder  = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`;
    const icoStar    = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
    const icoRestore = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>`;

    function render() {
      const count = selectedNoteIds.size;
      const list  = getBaseList();
      const allSelected = list.length > 0 && list.every(n => selectedNoteIds.has(n.id));
      const countLabel  = count === 0 ? 'None selected' : `${count} selected`;
      const selAllLabel = allSelected ? 'Deselect all' : 'Select all';

      let actionsHtml = '';
      if (count > 0) {
        if (currentView === 'trash') {
          actionsHtml = `
            <div class="bulk-sep"></div>
            <button class="bulk-act" data-bulk-act="restore">${icoRestore} Restore</button>
            <button class="bulk-act bulk-act--danger" data-bulk-act="delete-forever">${icoTrash} Delete forever</button>`;
        } else if (currentView === 'archive') {
          actionsHtml = `
            <div class="bulk-sep"></div>
            <button class="bulk-act" data-bulk-act="unarchive">${icoRestore} Unarchive</button>
            <button class="bulk-act bulk-act--danger" data-bulk-act="trash">${icoTrash} Move to Trash</button>`;
        } else {
          const allStarred = [...selectedNoteIds].every(id => getNote(id)?.starred);
          actionsHtml = `
            <div class="bulk-sep"></div>
            <button class="bulk-act" data-bulk-act="star">${icoStar} ${allStarred ? 'Unstar' : 'Star'}</button>
            <button class="bulk-act" data-bulk-act="move-folder">${icoFolder} Move to folder</button>
            <button class="bulk-act" data-bulk-act="archive">${icoArchive} Archive</button>
            <button class="bulk-act bulk-act--danger" data-bulk-act="trash">${icoTrash} Move to Trash</button>`;
        }
      }

      el.innerHTML = `
        <span class="bulk-count">${countLabel}</span>
        <div class="bulk-sep"></div>
        <button class="bulk-act" data-bulk-act="select-all">${selAllLabel}</button>
        ${actionsHtml}
        <div class="bulk-spacer"></div>
        <button class="bulk-cancel" data-bulk-act="cancel">Cancel</button>`;

      el.classList.add('visible');
    }

    function hide() {
      el.classList.remove('visible');
      fp.style.display = 'none';
    }

    function showFolderPicker(anchor) {
      fp.innerHTML = `
        <button class="bulk-fp-item" data-fid="">No folder</button>
        ${folders.map(f => `<button class="bulk-fp-item" data-fid="${f.id}">${esc(getFolderPath(f.id))}</button>`).join('')}
        ${!folders.length ? `<div style="padding:8px 10px;font-size:12px;color:var(--text-muted)">No folders yet</div>` : ''}`;
      const r = anchor.getBoundingClientRect();
      fp.style.display = 'block';
      fp.style.left    = r.left + 'px';
      fp.style.top     = 'auto';
      fp.style.bottom  = (window.innerHeight - r.top + 8) + 'px';
      requestAnimationFrame(() => {
        const dr = fp.getBoundingClientRect();
        if (dr.right > window.innerWidth - 8) fp.style.left = (window.innerWidth - dr.width - 8) + 'px';
      });
    }

    el.addEventListener('click', ev => {
      const btn = ev.target.closest('[data-bulk-act]');
      if (!btn) return;
      const act = btn.dataset.bulkAct;
      if (act === 'cancel')        { exitBulkMode(); renderHome(); return; }
      if (act === 'select-all') {
        const list = getBaseList();
        const allSelected = list.every(n => selectedNoteIds.has(n.id));
        if (allSelected) { selectedNoteIds.clear(); } else { list.forEach(n => selectedNoteIds.add(n.id)); }
        renderHome(); render(); return;
      }
      if (selectedNoteIds.size === 0) return;
      if (act === 'trash')          { bulkMoveToTrash(); return; }
      if (act === 'archive')        { bulkArchive(); return; }
      if (act === 'unarchive')      { bulkUnarchive(); return; }
      if (act === 'restore')        { bulkRestore(); return; }
      if (act === 'delete-forever') { bulkDeleteForever(); return; }
      if (act === 'star')           { bulkStar(); return; }
      if (act === 'move-folder')    { showFolderPicker(btn); return; }
    });

    return { render, hide };
  })();

  // ═══════════════════════════════════════════
  // NOTE ORGANIZE MENU (floating, multi-pane)
  // ═══════════════════════════════════════════
  const nmenu = (() => {
    const el = document.createElement('div');
    el.className = 'nmenu';
    el.style.display = 'none';
    document.body.appendChild(el);
    let current = null;

    document.addEventListener('mousedown', ev => { if (!el.contains(ev.target)) hide(); });

    const icoStar    = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
    const icoColor   = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="13.5" cy="6.5" r=".6"/><circle cx="17.5" cy="10.5" r=".6"/><circle cx="8.5" cy="7.5" r=".6"/><circle cx="6.5" cy="12.5" r=".6"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.9 0 1.5-.7 1.5-1.5 0-.4-.2-.8-.4-1-.3-.3-.4-.6-.4-1 0-.8.7-1.5 1.5-1.5H16c3.3 0 6-2.7 6-6C22 6 17.5 2 12 2z"/></svg>`;
    const icoTag     = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.59 13.41 11 22l-9-9L11 4l9.59 9.41z"/><circle cx="7.5" cy="7.5" r="1" fill="currentColor" stroke="none"/></svg>`;
    const icoFolder  = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`;
    const icoArchive = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="5" rx="1"/><path d="M4 9v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9"/><line x1="10" y1="13" x2="14" y2="13"/></svg>`;
    const icoTrash   = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`;
    const icoBack    = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`;

    function renderMain() {
      const n = current;
      el.innerHTML = `
        <button class="nmenu-item" data-act="star">${icoStar} ${n.starred ? 'Unstar' : 'Star'}</button>
        <button class="nmenu-item" data-act="color">${icoColor} Color</button>
        <button class="nmenu-item" data-act="tag">${icoTag} Tag</button>
        <button class="nmenu-item" data-act="folder">${icoFolder} Move to folder</button>
        <div class="nmenu-sep"></div>
        ${n.archived
          ? `<button class="nmenu-item" data-act="unarchive">${icoArchive} Unarchive</button>`
          : `<button class="nmenu-item" data-act="archive">${icoArchive} Archive</button>`}
        <button class="nmenu-item nmenu-item--danger" data-act="trash">${icoTrash} Move to Trash</button>`;
    }

    function renderColorPane() {
      el.innerHTML = `
        <button class="nmenu-back" data-act="back">${icoBack} Color</button>
        <div class="nmenu-color-grid">
          <button class="nmenu-color-swatch${!current.color ? ' active' : ''}" data-act="set-color" data-val="" style="background:var(--border)" title="None"></button>
          ${TAG_COLORS.map(c => `<button class="nmenu-color-swatch${current.color === c ? ' active' : ''}" data-act="set-color" data-val="${c}" style="background:${c}"></button>`).join('')}
          <label class="nmenu-color-custom" title="Custom color">🎨<input type="color" data-act="set-color-custom" value="${current.color || '#6366f1'}" /></label>
        </div>`;
    }

    function renderTagPane() {
      el.innerHTML = `
        <button class="nmenu-back" data-act="back">${icoBack} Tag</button>
        <button class="nmenu-item" data-act="set-tag" data-val="">No tag</button>
        ${tags.map(t => `<button class="nmenu-item" data-act="set-tag" data-val="${esc(t.name)}"><span class="nmenu-swatch" style="background:${t.color}"></span>${esc(t.name)}</button>`).join('')}
        ${!tags.length ? `<div class="nmenu-empty-hint">Add tags in Settings</div>` : ''}`;
    }

    function renderFolderPane() {
      el.innerHTML = `
        <button class="nmenu-back" data-act="back">${icoBack} Folder</button>
        <button class="nmenu-item" data-act="set-folder" data-val="">No folder</button>
        ${folders.map(f => `<button class="nmenu-item" data-act="set-folder" data-val="${f.id}">${esc(getFolderPath(f.id))}</button>`).join('')}
        ${!folders.length ? `<div class="nmenu-empty-hint">Create a folder first</div>` : ''}`;
    }

    el.addEventListener('click', ev => {
      const btn = ev.target.closest('[data-act]');
      if (!btn || !current) return;
      const act = btn.dataset.act;
      if (act === 'back')   { renderMain(); return; }
      if (act === 'color')  { renderColorPane(); return; }
      if (act === 'tag')    { renderTagPane(); return; }
      if (act === 'folder') { renderFolderPane(); return; }
      if (act === 'star')       { toggleStar(current.id); hide(); return; }
      if (act === 'archive')    { setArchived(current.id, true); hide(); return; }
      if (act === 'unarchive')  { setArchived(current.id, false); hide(); return; }
      if (act === 'trash')      { setTrashed(current.id, true); hide(); return; }
      if (act === 'set-color')  { setNoteColor(current.id, btn.dataset.val || null); hide(); return; }
      if (act === 'set-tag')    { setNoteTag(current.id, btn.dataset.val || ''); hide(); return; }
      if (act === 'set-folder') { setNoteFolder(current.id, btn.dataset.val || null); hide(); return; }
    });
    el.addEventListener('input', ev => {
      if (ev.target.dataset.act === 'set-color-custom' && current) {
        setNoteColor(current.id, ev.target.value);
        hide();
      }
    });

    function show(anchor, note) { current = note; renderMain(); positionFloat(el, anchor); }
    function hide() { el.style.display = 'none'; current = null; }
    return { show, hide };
  })();

  // ═══════════════════════════════════════════
  // TOASTS (with optional Undo)
  // ═══════════════════════════════════════════
  function toast(msg, { undo, ms = 6000 } = {}) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button class="toast-undo">Undo</button>' : ''}`;
    const stack = $('toastStack');
    stack.appendChild(el);
    while (stack.children.length > 3) stack.firstChild.remove();
    const close = () => { el.classList.add('out'); setTimeout(() => el.remove(), 180); };
    const timer = setTimeout(close, ms);
    el.addEventListener('click', e => {
      if (e.target.closest('.toast-undo')) { clearTimeout(timer); undo(); close(); }
    });
  }

  // ═══════════════════════════════════════════
  // FOLDER PICKER — indented tree popover used by "Move to…"
  // ═══════════════════════════════════════════
  const folderPicker = (() => {
    const el = document.createElement('div');
    el.className = 'fpick';
    el.style.display = 'none';
    document.body.appendChild(el);
    let onPick = null;

    document.addEventListener('mousedown', ev => { if (!el.contains(ev.target)) hide(); });
    el.addEventListener('click', ev => {
      const b = ev.target.closest('.fpick-item');
      if (!b || b.disabled) return;
      const cb = onPick; hide();
      if (cb) cb(b.dataset.fid || null);
    });

    function rows(parentId, depth, exclude, current, out) {
      childFolders(parentId).sort((a, b) => byName(a.name, b.name)).forEach(f => {
        if (exclude.has(f.id)) return;
        out.push(`<button class="fpick-item${f.id === current ? ' current' : ''}" data-fid="${f.id}" ${f.id === current ? 'disabled' : ''} style="padding-left:${10 + depth * 14}px">
          ${ICO_FOLDER_SVG}<span>${esc(f.name)}</span>${f.id === current ? '<em>current</em>' : ''}</button>`);
        rows(f.id, depth + 1, exclude, current, out);
      });
      return out;
    }

    // exclude: ids that can't be chosen (a folder and its descendants when moving a folder)
    function show(anchor, { exclude = new Set(), current = null, title = 'Move to…' }, cb) {
      onPick = cb;
      el.innerHTML = `
        <div class="fpick-title">${esc(title)}</div>
        <button class="fpick-item${current === null ? ' current' : ''}" data-fid="" ${current === null ? 'disabled' : ''}>${ICO_VAULT}<span>Vault (top level)</span>${current === null ? '<em>current</em>' : ''}</button>
        ${rows(null, 0, exclude, current, []).join('')}`;
      positionFloat(el, anchor);
    }
    function hide() { el.style.display = 'none'; onPick = null; }
    return { show, hide };
  })();

  // ═══════════════════════════════════════════
  // FOLDER CONTEXT MENU
  // ═══════════════════════════════════════════
  const folderCtxMenu = (() => {
    const el = document.createElement('div');
    el.className = 'folder-ctx-menu';
    el.style.display = 'none';
    document.body.appendChild(el);
    let cfId = null, anchorEl = null;

    const ico = d => `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
    const icoOpen   = ico(`<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>`);
    const icoNote   = ico(`<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="12" x2="12" y2="18"/><line x1="9" y1="15" x2="15" y2="15"/>`);
    const icoSub    = ico(`<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/>`);
    const icoPencil = ico(`<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>`);
    const icoMove   = ico(`<polyline points="5 9 2 12 5 15"/><polyline points="9 5 12 2 15 5"/><polyline points="15 19 12 22 9 19"/><polyline points="19 9 22 12 19 15"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="12" y1="2" x2="12" y2="22"/>`);
    const icoPin    = ico(`<line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24z"/>`);
    const icoTrash  = ico(`<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>`);

    document.addEventListener('mousedown', ev => {
      if (!el.contains(ev.target) && !ev.target.closest('.fir-opts')) hide();
    });

    function show(anchor, folderId) {
      cfId = folderId; anchorEl = anchor;
      const f = folderById(folderId);
      if (!f) return;
      el.innerHTML = `
        <button class="fctx-item" data-act="open">${icoOpen} Open</button>
        <button class="fctx-item" data-act="new-note">${icoNote} New note here</button>
        <button class="fctx-item" data-act="new-sub">${icoSub} New subfolder</button>
        <div class="fctx-sep"></div>
        <button class="fctx-item" data-act="rename">${icoPencil} Rename</button>
        <button class="fctx-item" data-act="move">${icoMove} Move to…</button>
        <button class="fctx-item" data-act="pin">${icoPin} ${f.pinned ? 'Unpin' : 'Pin'}</button>
        ${f.system ? '' : `<div class="fctx-sep"></div>
        <button class="fctx-item fctx-item--danger" data-act="delete">${icoTrash} Delete</button>`}`;
      positionFloat(el, anchor);
    }

    function askDelete(f) {
      const ids   = descendantFolderIds(f.id);
      const inside = notes.filter(n => ids.has(n.folderId)).length;
      const subs   = ids.size - 1;
      const dest   = f.parentId ? `“${folderById(f.parentId)?.name}”` : 'the vault top level';
      const parts  = [inside ? `${inside} note${inside !== 1 ? 's' : ''}` : '', subs ? `${subs} subfolder${subs !== 1 ? 's' : ''}` : ''].filter(Boolean);
      deleteFolderId = f.id;
      deleteModalTitle.textContent = `Delete “${f.name}”?`;
      deleteModalBody.textContent  = parts.length
        ? `Its ${parts.join(' and ')} will move to ${dest}. Nothing is deleted.`
        : 'This folder is empty.';
      deleteModal.classList.remove('hidden');
    }

    el.addEventListener('click', ev => {
      const btn = ev.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      const f = folderById(cfId);
      const anchor = anchorEl;
      hide();
      if (!f) return;
      if (act === 'open') {
        goTo(f.id);
      } else if (act === 'new-note') {
        createNote({ folderId: f.id });
      } else if (act === 'new-sub') {
        goTo(f.id);
        startNewFolder(f.id);
      } else if (act === 'rename') {
        pendingRenameId = f.id;
        const parentView = f.parentId || 'home';
        if (activeId || currentView !== parentView) goTo(parentView); else renderHome();
      } else if (act === 'move') {
        folderPicker.show(anchor, { exclude: descendantFolderIds(f.id), current: f.parentId || null, title: `Move “${f.name}” to…` },
          target => moveFolderTo(f.id, target));
      } else if (act === 'pin') {
        toggleFolderPin(f.id, !f.pinned);
      } else if (act === 'delete') {
        askDelete(f);
      }
    });

    function hide() { el.style.display = 'none'; cfId = null; }
    return { show, hide };
  })();

  // Begin inline creation of a folder inside `parentId` (null = vault root).
  function startNewFolder(parentId) {
    if (pendingNewFolder) return;
    if (activeId || (parentId || null) !== (isFolderView(currentView) ? currentView : null)) goTo(parentId || 'home');
    pendingNewFolder = { parentId: parentId || null };
    renderHome();
    setTimeout(() => { const inp = homeSections.querySelector('.folder-new-input-main'); if (inp) inp.focus(); }, 30);
  }

  // ═══════════════════════════════════════════
  // NOTIFICATIONS POPOVER (cosmetic — no real events yet)
  // ═══════════════════════════════════════════
  const notifPanel = (() => {
    const el = document.createElement('div');
    el.className = 'notif-panel';
    el.style.display = 'none';
    el.innerHTML = `
      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
      <p>No notifications yet</p>
      <span>You're all caught up.</span>`;
    document.body.appendChild(el);
    document.addEventListener('mousedown', ev => {
      if (!el.contains(ev.target) && !ev.target.closest('#btnNotifications')) hide();
    });
    function show(anchor) { positionFloat(el, anchor); }
    function hide() { el.style.display = 'none'; }
    return { show, hide };
  })();

  // ═══════════════════════════════════════════
  // TAG MANAGER (Settings)
  // ═══════════════════════════════════════════
  function tagRowHtml(t) {
    return `
      <div class="tag-row" data-id="${t.id}">
        <input type="color" class="tag-color-input" data-id="${t.id}" value="${t.color}" />
        <input type="text" class="tag-name-field" data-id="${t.id}" value="${esc(t.name)}" />
        <button class="tag-del-btn" data-id="${t.id}" title="Delete tag">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>`;
  }

  function renderTagManager() {
    tagManager.innerHTML = tags.length ? tags.map(tagRowHtml).join('') : `<div class="folder-empty-hint">No tags yet</div>`;
  }

  // ═══════════════════════════════════════════
  // INIT
  // ═══════════════════════════════════════════
  async function init() {
    loadSettings();
    applySettings();
    try {
      [notes, folders, tags] = await Promise.all([api.getAll(), foldersApi.getAll(), tagsApi.getAll()]);
    } catch (err) { toast(`Couldn't load your notes — ${err.message}`, { ms: 12000 }); }
    renderTagManager();
    await loadColumns();
    // Land where you left off: the URL wins, then the last location, then Home.
    let last = ''; try { last = localStorage.getItem('notes-last-route') || ''; } catch {}
    applyHash(location.hash || last || '#/', { push: false });
    syncHash('replace');
  }

  // ═══════════════════════════════════════════
  // EVENT LISTENERS
  // ═══════════════════════════════════════════
  $('btnNew').addEventListener('click', () => activeView === 'tasks' ? createTask() : createNote());
  btnCreate.addEventListener('click', () => createNote());
  btnSelect.addEventListener('click', () => {
    if (bulkMode) { exitBulkMode(); renderHome(); } else enterBulkMode();
  });

  $('viewToggle').addEventListener('click', e => {
    const btn = e.target.closest('[data-vmode]');
    if (!btn || btn.dataset.vmode === homeViewMode) return;
    homeViewMode = btn.dataset.vmode;
    localStorage.setItem('notes-view-mode', homeViewMode);
    renderHome();
  });
  $('btnBackHome').addEventListener('click', closeEditor);

  // Title autosave
  function autoGrow(t) { t.style.height = 'auto'; t.style.height = t.scrollHeight + 'px'; }
  function placeCaret(el, atStart) {
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(!!atStart);
    const sel = window.getSelection();
    sel.removeAllRanges(); sel.addRange(range);
    if (atStart) { const f = el.firstChild; if (f) { range.setStart(f.nodeType === 3 ? f : f, 0); range.collapse(true); } }
  }
  noteTitle.addEventListener('input', () => {
    autoGrow(noteTitle);
    const cur = editorCrumbs.querySelector('.crumb-current');
    if (cur) cur.textContent = noteTitle.value.trim() || 'Untitled';
    scheduleSave();
  });
  noteTitle.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); placeCaret(noteContent, true); }
    if (e.key === 'ArrowDown' && noteTitle.selectionStart === noteTitle.value.length) { e.preventDefault(); placeCaret(noteContent, true); }
  });
  window.addEventListener('resize', () => { if (activeId) autoGrow(noteTitle); });

  $('noteProps').addEventListener('click', e => {
    const b = e.target.closest('[data-np]'); const n = activeId && getNote(activeId);
    if (!b || !n) return;
    const k = b.dataset.np;
    if (k === 'tag') tdrop.show(b, [{ value: '', label: 'No tag' }, ...tags.map(t => ({ value: t.name, label: t.name, color: t.color }))], n.tag || '', v => setNoteTag(n.id, v));
    else if (k === 'open-tasks') openInTasks(n.id);
    else pickProp(b, n.id, k);
  });
  // Clicking the empty page below the last line puts the cursor at the end
  $('notePage').addEventListener('mousedown', e => {
    if (e.target === $('notePage') || e.target === $('editorBody')) { e.preventDefault(); placeCaret(noteContent, false); }
  });

  // Content autosave (contenteditable fires 'input')
  noteContent.addEventListener('input', scheduleSave);


  // Editor star / organize menu / trash
  btnEditorStar.addEventListener('click', () => { if (activeId) toggleStar(activeId); });
  $('btnEditorMenu').addEventListener('click', () => { if (activeId) nmenu.show($('btnEditorMenu'), getNote(activeId)); });
  $('btnDelete').addEventListener('click', () => { if (activeId) setTrashed(activeId, true); });

  // Delete modal — used for folder deletion confirmation
  function closeDeleteModal() { deleteModal.classList.add('hidden'); deleteFolderId = null; }
  $('btnCancelDelete').addEventListener('click', closeDeleteModal);
  $('btnConfirmDelete').addEventListener('click', async () => {
    if (!deleteFolderId) return;
    const id = deleteFolderId;
    const f  = folderById(id);
    const inside = descendantFolderIds(id);
    try {
      await foldersApi.remove(id);
      // The server lifted the contents up a level — reload rather than guess at the new shape.
      [notes, folders] = await Promise.all([api.getAll(), foldersApi.getAll()]);
      expanded.delete(id); persistExpanded();
      closeDeleteModal();
      if (inside.has(currentView)) goTo(f?.parentId && folderById(f.parentId) ? f.parentId : 'home'); else refreshAll();
      toast(`Deleted “${f?.name || 'folder'}” — its contents were kept`);
    } catch (err) {
      closeDeleteModal();
      toast(`Couldn't delete folder — ${err.message}`);
    }
  });
  deleteModal.addEventListener('click', e => { if (e.target === deleteModal) closeDeleteModal(); });

  // Home search
  homeSearchInput.addEventListener('input', e => {
    homeQuery = e.target.value;
    homeSearchClear.classList.toggle('hidden', !homeQuery);
    renderHome();
  });
  homeSearchClear.addEventListener('click', () => {
    homeSearchInput.value = '';
    homeQuery = '';
    homeSearchClear.classList.add('hidden');
    renderHome();
    homeSearchInput.focus();
  });

  // Home dashboard clicks (cards, sections, quick actions)
  homeSections.addEventListener('click', e => {
    // Folder options button
    const folderOptsBtn = e.target.closest('.fir-opts');
    if (folderOptsBtn) { e.stopPropagation(); folderCtxMenu.show(folderOptsBtn, folderOptsBtn.dataset.id); return; }

    // Folder row / tile click (navigate into folder)
    if (!e.target.classList.contains('folder-rename-main')) {
      const folderEl = e.target.closest(
        '.folder-item-row[data-folder-id], .folder-icon-tile[data-folder-id], .file-list-row[data-folder-id]'
      );
      if (folderEl &&
          !folderEl.classList.contains('folder-item-row--new') &&
          !folderEl.classList.contains('folder-icon-tile--new') &&
          !folderEl.classList.contains('file-list-row--new')) {
        goTo(folderEl.dataset.folderId);
        return;
      }
    }

    // Bulk select mode: card/item clicks toggle selection
    if (bulkMode) {
      const item = e.target.closest('.note-card[data-id], .note-item[data-id], .file-list-row[data-id]');
      if (item) toggleCardSelect(item.dataset.id);
      return;
    }

    const addBtn = e.target.closest('.note-section-add');
    if (addBtn) { createNote({ tag: addBtn.dataset.tag }); return; }

    const newCard = e.target.closest('.note-card--new');
    if (newCard) { createNote({ tag: newCard.dataset.tag }); return; }

    const newItem = e.target.closest('.note-item--new');
    if (newItem) { createNote({ tag: newItem.dataset.tag }); return; }

    const cfCancel = e.target.closest('.cf-cancel');
    if (cfCancel) { deleteConfirmNoteId = null; renderHome(); return; }
    const cfDanger = e.target.closest('.cf-danger');
    if (cfDanger) { deleteForever(cfDanger.dataset.id); return; }

    const actionBtn = e.target.closest('[data-action]');
    if (actionBtn) {
      const { action, id } = actionBtn.dataset;
      if (action === 'star')           { toggleStar(id); return; }
      if (action === 'restore')        { setTrashed(id, false); return; }
      if (action === 'unarchive')      { setArchived(id, false); return; }
      if (action === 'delete-forever') { deleteConfirmNoteId = id; renderHome(); return; }
      if (action === 'menu')           { nmenu.show(actionBtn, getNote(id)); return; }
      return;
    }

    const card = e.target.closest('.note-card');
    if (card && card.dataset.id) { openNote(card.dataset.id); return; }

    const listItem = e.target.closest('.note-item');
    if (listItem && listItem.dataset.id && !listItem.classList.contains('note-item--confirm')) {
      openNote(listItem.dataset.id); return;
    }

    const fileRow = e.target.closest('.file-list-row[data-id]');
    if (fileRow && fileRow.dataset.id && !fileRow.classList.contains('file-list-row--new')) {
      openNote(fileRow.dataset.id);
    }
  });

  // Quick nav (Starred / Archive / Trash / Notifications)
  $('quickNav').addEventListener('click', e => {
    const notifBtn = e.target.closest('#btnNotifications');
    if (notifBtn) { notifPanel.show(notifBtn); return; }

    const item = e.target.closest('.qnav-item[data-quick]');
    if (!item) return;
    goTo(item.dataset.quick);
  });

  // Sidebar explorer: chevron toggles, row navigates, note opens, ⋯ opens the folder menu
  folderTree.addEventListener('click', e => {
    const opts = e.target.closest('.fir-opts');
    if (opts) { e.stopPropagation(); folderCtxMenu.show(opts, opts.dataset.id); return; }

    const chev = e.target.closest('.tree-chev');
    if (chev) {
      const id = chev.dataset.toggle;
      expanded.has(id) ? expanded.delete(id) : expanded.add(id);
      persistExpanded(); renderFolderTree();
      return;
    }

    const note = e.target.closest('.tree-note');
    if (note) { openNote(note.dataset.id); return; }

    const row = e.target.closest('.tree-row');
    if (!row) return;
    if (row.dataset.view === 'home') { goTo('home'); return; }
    const id = row.dataset.folderId;
    if (currentView === id && !activeId && expanded.has(id)) { expanded.delete(id); persistExpanded(); renderFolderTree(); return; }
    goTo(id);
  });

  $('pinnedList').addEventListener('click', e => {
    const row = e.target.closest('.pinned-row');
    if (row) goTo(row.dataset.folderId);
  });

  $('btnTreeNewFolder').addEventListener('click', () => startNewFolder(isFolderView(currentView) ? currentView : null));
  $('btnTreeCollapse').addEventListener('click', () => { expanded.clear(); persistExpanded(); renderFolderTree(); });
  $('btnPalette').addEventListener('click', () => palette.open());

  // New folder button on main page
  $('btnNewFolderMain').addEventListener('click', () => startNewFolder(isFolderView(currentView) ? currentView : null));

  // Breadcrumb navigation
  homeContext.addEventListener('click', e => {
    const link = e.target.closest('.bc-link[data-view]');
    if (link) goTo(link.dataset.view);
  });

  // Editor location bar
  editorCrumbs.addEventListener('click', e => {
    const link = e.target.closest('.crumb-link[data-view]');
    if (link) { goTo(link.dataset.view); return; }
    const mv = e.target.closest('#btnCrumbMove');
    const note = activeId && getNote(activeId);
    if (mv && note) folderPicker.show(mv, { current: note.folderId || null, title: 'Move note to…' }, target => moveNotesTo([note.id], target));
  });

  sortSelect.addEventListener('change', () => {
    sortMode = sortSelect.value;
    try { localStorage.setItem('notes-sort', sortMode); } catch {}
    renderHome();
  });

  // Home sections: folder input keyboard handling
  homeSections.addEventListener('keydown', e => {
    if (e.target.classList.contains('folder-new-input-main')) {
      if (e.key === 'Enter')  { e.preventDefault(); e.target.blur(); }
      if (e.key === 'Escape') { pendingNewFolder = null; renderHome(); }
    }
    if (e.target.classList.contains('folder-rename-main')) {
      if (e.key === 'Enter')  { e.preventDefault(); e.target.blur(); }
      if (e.key === 'Escape') { pendingRenameId = null; renderHome(); }
    }
  });

  // Home sections: folder input commit on blur
  homeSections.addEventListener('focusout', async e => {
    if (e.target.classList.contains('folder-new-input-main')) {
      const name     = e.target.value.trim();
      const parentId = e.target.dataset.parentId || null;
      pendingNewFolder = null;
      if (name) {
        const folder = await foldersApi.create({ name, parentId: parentId || null });
        folders.push(folder);
      }
      renderHome(); renderFolderTree();
    }
    if (e.target.classList.contains('folder-rename-main')) {
      const id   = e.target.dataset.id;
      const name = e.target.value.trim();
      pendingRenameId = null;
      if (name && id) {
        const f = folders.find(f => f.id === id);
        if (f && name !== f.name) { await foldersApi.update(id, { name }); f.name = name; }
      }
      renderHome(); renderFolderTree();
    }
  });

  // Recent notes list
  recentList.addEventListener('click', e => {
    const item = e.target.closest('.recent-item');
    if (item) openNote(item.dataset.id);
  });

  // Settings
  $('btnSettings').addEventListener('click', openSettings);
  $('btnCloseSettings').addEventListener('click', closeSettings);
  settingsOverlay.addEventListener('click', closeSettings);

  displayNameInput.addEventListener('input', e => {
    settings.displayName = e.target.value;
    saveSettings();
    if (!notesHome.classList.contains('hidden')) homeGreeting.textContent = greetingText();
  });

  $('themeGrid').addEventListener('click', e => {
    const card = e.target.closest('.theme-card');
    if (!card) return;
    settings.theme = card.dataset.theme;
    saveSettings(); applySettings();
  });

  $('fontOptions').addEventListener('click', e => {
    const card = e.target.closest('.font-card');
    if (!card) return;
    settings.font = card.dataset.font;
    saveSettings(); applySettings();
  });

  fontSizeSlider.addEventListener('input', e => {
    settings.fontSize = Number(e.target.value);
    fontSizeValue.textContent = settings.fontSize + 'px';
    document.documentElement.style.setProperty('--font-size', settings.fontSize + 'px');
    saveSettings();
  });

  $('lineHeightOptions').addEventListener('click', e => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    settings.lineHeight = btn.dataset.lh;
    saveSettings(); applySettings();
  });

  $('accentOptions').addEventListener('click', e => {
    const dot = e.target.closest('.accent-dot');
    if (!dot || dot.id === 'customAccentSwatch') return;
    settings.accent = dot.dataset.accent;
    saveSettings(); applySettings();
  });

  $('customAccentPicker').addEventListener('input', e => {
    settings.accent = 'custom';
    settings.customAccentHex = e.target.value;
    saveSettings(); applySettings();
  });

  $('sidebarWidthOptions').addEventListener('click', e => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    settings.sidebarWidth = btn.dataset.width;
    saveSettings(); applySettings();
  });

  $('editorWidthOptions').addEventListener('click', e => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    settings.editorWidth = btn.dataset.ew;
    saveSettings(); applySettings();
  });

  $('btnResetSettings').addEventListener('click', resetSettings);

  // Tag manager
  tagManager.addEventListener('input', e => {
    const id = e.target.dataset.id; if (!id) return;
    const tag = tags.find(t => t.id === id); if (!tag) return;
    if (e.target.classList.contains('tag-color-input')) {
      tag.color = e.target.value;
      tagsApi.update(id, { color: tag.color });
      refreshAll();
    }
  });
  tagManager.addEventListener('keydown', e => {
    if (e.target.classList.contains('tag-name-field') && e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
  });
  tagManager.addEventListener('change', async e => {
    if (!e.target.classList.contains('tag-name-field')) return;
    const id = e.target.dataset.id;
    const tag = tags.find(t => t.id === id); if (!tag) return;
    const oldName = tag.name;
    const newName = e.target.value.trim() || oldName;
    e.target.value = newName;
    if (newName === oldName) return;
    const affected = notes.filter(n => n.tag === oldName);
    tag.name = newName;
    affected.forEach(n => { n.tag = newName; });
    await tagsApi.update(id, { name: newName });
    await Promise.all(affected.map(n => api.update(n.id, { tag: newName })));
    refreshAll();
  });
  tagManager.addEventListener('click', async e => {
    const delBtn = e.target.closest('.tag-del-btn');
    if (!delBtn) return;
    const id = delBtn.dataset.id;
    await tagsApi.remove(id);
    tags = tags.filter(t => t.id !== id);
    renderTagManager();
    refreshAll();
  });
  $('btnAddTag').addEventListener('click', async () => {
    const idx = tags.length;
    const tag = await tagsApi.create({ name: 'New tag', color: TAG_COLORS[idx % TAG_COLORS.length] });
    tags.push(tag);
    renderTagManager();
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', e => {
    const mod = e.metaKey || e.ctrlKey;

    // ⌘K → search everything
    if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); palette.toggle(); return; }
    // ⌘⇧N → new folder (here)
    if (mod && e.shiftKey && e.key.toLowerCase() === 'n') { e.preventDefault(); startNewFolder(isFolderView(currentView) ? currentView : null); return; }
    // ⌘N → new note
    if (mod && e.key === 'n') { e.preventDefault(); activeView === 'tasks' ? createTask() : createNote(); return; }
    // ⌘, → settings
    if (mod && e.key === ',') {
      e.preventDefault();
      settingsPanel.classList.contains('hidden') ? openSettings() : closeSettings();
      return;
    }
    // Escape
    if (e.key === 'Escape') {
      if (palette.isOpen())                                 palette.close();
      else if (bulkMode)                                    { exitBulkMode(); renderHome(); }
      else if (!deleteModal.classList.contains('hidden'))   closeDeleteModal();
      else if (!settingsPanel.classList.contains('hidden')) closeSettings();
      else { nmenu.hide(); notifPanel.hide(); folderPicker.hide(); folderCtxMenu.hide(); }
      return;
    }

    // ── Formatting shortcuts (only when content area focused) ──
    if (mod && document.activeElement === noteContent) {
      if (e.key === 'b') { e.preventDefault(); execFmt('bold');          return; }
      if (e.key === 'i') { e.preventDefault(); execFmt('italic');        return; }
      if (e.key === 'u') { e.preventDefault(); execFmt('underline');     return; }
      if (e.key === 'X' && e.shiftKey) { e.preventDefault(); execFmt('strikeThrough'); return; }
    }
  });

  // ── View switching ─────────────────────────────────────────────────────────
  let activeView = 'notes';

  function switchView(view, { push = true, refresh = true } = {}) {
    if (bulkMode) exitBulkMode();
    if (view === 'tasks' && activeView !== 'tasks') flushSave();      // editor → tasks: don't lose typing
    if (view !== 'tasks' && activeView === 'tasks') flushPanel();     // tasks → notes: same for the panel
    activeView = view;
    const isNotes = view === 'notes';

    $('notesSection').classList.toggle('hidden', !isNotes);
    $('tasksSidebarSection').classList.toggle('hidden', isNotes);
    $('notesArea').classList.toggle('hidden', !isNotes);
    $('tasksView').classList.toggle('hidden', isNotes);

    document.querySelectorAll('.snav-btn').forEach(b =>
      b.classList.toggle('active', b.dataset.view === view));

    if (isNotes) {
      if (refresh) { if (activeId) openNote(activeId, { push: false }); else refreshAll(); }   // task edits may have changed the data
    } else {
      renderTasks();
      // The panel's DOM may be stale (the note could have been edited in the Notes app meanwhile)
      if (taskSel) { const id = taskSel; taskSel = null; selectTask(id, { push: false }); }
    }
    if (push) syncHash();
  }

  $('sidebarNav').addEventListener('click', e => {
    const btn = e.target.closest('.snav-btn');
    if (btn) switchView(btn.dataset.view);
  });

  $('logoBtn').addEventListener('click', () => goTo('home'));

  // ═══════════════════════════════════════════
  // TASKS
  // A task is a note (in the vault's Tasks folder) that carries a `task` object:
  //   { status, priority, dueDate, assignee, taskType, effortLevel }
  // The list and board show only the heads and key fields; clicking a task opens
  // its whole note in the right-hand panel. Everything reads/writes the same
  // `notes` array the Notes app uses, so both sides always agree.
  // ═══════════════════════════════════════════
  const lsGet = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

  let taskView   = lsGet('notes-task-view', 'list');           // 'list' | 'board'
  let taskGroup  = lsGet('notes-task-group', 'status');        // 'status' | 'priority' | 'none'
  let taskSort   = lsGet('notes-task-sort', 'updated');
  let taskFilter = 'all';                                      // all | today | upcoming | overdue | done | status:<id>
  let taskQuery  = '';
  let taskSel    = null;                                       // id of the task open in the panel
  let collapsedGroups = new Set(safeJson(localStorage.getItem('notes-task-collapsed'), ['done']));
  let addingSection = false, newSectionColor = '#8b5cf6';
  let draggedTaskId = null;
  let tpTimer = null;

  const COLUMN_COLORS = ['#9ca3af', '#3b82f6', '#22c55e', '#8b5cf6', '#f59e0b', '#ec4899', '#06b6d4', '#ef4444'];
  const DEFAULT_COLUMNS = [
    { id: 'not_started', label: 'Not started', dot: '#9ca3af', isDefault: true },
    { id: 'in_progress', label: 'In progress', dot: '#3b82f6', isDefault: true },
    { id: 'done',        label: 'Done',        dot: '#22c55e', isDefault: true },
  ];
  let boardColumns = DEFAULT_COLUMNS.map(c => ({ ...c }));

  async function loadColumns() {
    try { const cols = await fetch('/api/task-columns').then(json); if (cols.length) boardColumns = cols; } catch {}
  }
  function saveColumns() {
    fetch('/api/task-columns', { method: 'PUT', headers: JSON_HDR, body: JSON.stringify(boardColumns) }).catch(() => toast("Couldn't save statuses"));
  }

  const PRIORITY = {
    high:   { label: 'High',        color: '#ef4444', rank: 0 },
    medium: { label: 'Medium',      color: '#f59e0b', rank: 1 },
    low:    { label: 'Low',         color: '#22c55e', rank: 2 },
    '':     { label: 'No priority', color: '#9ca3af', rank: 3 },
  };
  const TASK_TYPES = {
    task: 'Task', feature_request: 'Feature', bug: 'Bug', improvement: 'Improvement',
    polish: 'Polish', research: 'Research', chore: 'Chore',
  };
  const TYPE_COLORS = { task: '#6b7280', feature_request: '#6366f1', bug: '#ef4444', improvement: '#06b6d4', polish: '#ec4899', research: '#f59e0b', chore: '#8b5cf6' };
  const EFFORT = { '': 'Not set', small: 'Small', medium: 'Medium', large: 'Large' };

  // ── Icons ──
  const T_ICO = {
    flag:  c => `<svg width="12" height="12" viewBox="0 0 24 24" fill="${c}" stroke="${c}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 22V4"/><path d="M4 4h13l-2 4 2 4H4" fill="${c}" fill-opacity=".25"/></svg>`,
    cal:   `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>`,
    check: `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`,
    doc:   `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="14" y2="17"/></svg>`,
    caret: `<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 6 15 12 9 18"/></svg>`,
    plus:  `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
    grip:  `<svg width="10" height="14" viewBox="0 0 10 16" fill="currentColor"><circle cx="2.5" cy="3" r="1.3"/><circle cx="7.5" cy="3" r="1.3"/><circle cx="2.5" cy="8" r="1.3"/><circle cx="7.5" cy="8" r="1.3"/><circle cx="2.5" cy="13" r="1.3"/><circle cx="7.5" cy="13" r="1.3"/></svg>`,
    trash: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`,
    dots:  `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>`,
    x:     `<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
    // property icons
    status:   `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`,
    priority: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 22V4"/><path d="M4 4h13l-2 4 2 4H4"/></svg>`,
    due:      `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>`,
    assignee: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`,
    type:     `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.59 13.41 11 22l-9-9L11 4l9.59 9.41z"/><circle cx="7.5" cy="7.5" r="1" fill="currentColor" stroke="none"/></svg>`,
    effort:   `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
    time:     `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>`,
    all:      `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 12l3 3 5-6"/></svg>`,
    today:    `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>`,
    upcoming: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/><path d="M8 15h.01M12 15h.01M16 15h.01"/></svg>`,
    overdue:  `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="12" y1="7" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`,
    done:     `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>`,
  };

  // ── Data helpers ──
  const pad2 = n => String(n).padStart(2, '0');
  const dateStr = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const todayStr = () => dateStr(new Date());
  const addDays = n => { const d = new Date(); d.setDate(d.getDate() + n); return dateStr(d); };

  const taskNotes = () => notes.filter(n => n.task && !n.trashed && !n.archived);
  const statusOf  = n => boardColumns.find(c => c.id === n.task.status) || boardColumns[0];
  const isDone    = n => n.task.status === 'done';
  const isOverdue = n => !!n.task.dueDate && !isDone(n) && n.task.dueDate < todayStr();
  const tasksFolderId = () => folders.find(f => f.system === 'tasks')?.id || null;
  const taskTitle = n => (n.title && n.title !== 'Untitled') ? n.title : 'Untitled task';

  function dueInfo(d) {
    if (!d) return null;
    const t = todayStr();
    const dt = new Date(d + 'T00:00:00'), now = new Date(t + 'T00:00:00');
    const diff = Math.round((dt - now) / 86400000);
    let text;
    if (diff === 0) text = 'Today';
    else if (diff === 1) text = 'Tomorrow';
    else if (diff === -1) text = 'Yesterday';
    else if (diff > 1 && diff < 7) text = dt.toLocaleDateString([], { weekday: 'long' });
    else text = dt.toLocaleDateString([], { month: 'short', day: 'numeric', year: dt.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
    return { text, diff, cls: diff < 0 ? 'overdue' : diff === 0 ? 'today' : diff <= 2 ? 'soon' : '' };
  }

  function avatarHtml(name, size = '') {
    const n = (name || '').trim();
    if (!n) return '';
    const initials = n.split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase();
    let h = 0; for (const ch of n) h = (h * 31 + ch.charCodeAt(0)) % 360;
    return `<span class="t-avatar${size}" style="--av:hsl(${h} 55% 48%)" title="${esc(n)}">${esc(initials)}</span>`;
  }

  const statusPill = n => { const c = statusOf(n); return `<span class="t-pill"><span class="t-dot" style="background:${c.dot}"></span>${esc(c.label)}</span>`; };
  const priorityPill = n => {
    const p = PRIORITY[n.task.priority || ''];
    return n.task.priority
      ? `<span class="t-pri" style="--pc:${p.color}">${T_ICO.flag(p.color)}${p.label}</span>`
      : `<span class="t-pri t-pri--none">${T_ICO.flag('currentColor')}<em>Priority</em></span>`;
  };
  const dueChip = n => {
    const di = dueInfo(n.task.dueDate);
    const cls = di ? (isDone(n) ? '' : di.cls) : 'empty';
    return `<span class="t-due ${cls}">${T_ICO.cal}<span>${di ? di.text : 'Date'}</span></span>`;
  };
  const typeChip = n => {
    const ty = n.task.taskType || 'task';
    return `<span class="t-type" style="--tc:${TYPE_COLORS[ty] || '#6b7280'}">${esc(TASK_TYPES[ty] || ty.replace(/_/g, ' '))}</span>`;
  };

  // ── Filtering / sorting / grouping ──
  function matchesFilter(n) {
    const t = todayStr(), d = n.task.dueDate;
    switch (taskFilter) {
      case 'all':      return true;
      case 'today':    return d === t && !isDone(n);
      case 'upcoming': return !!d && d > t && !isDone(n);
      case 'overdue':  return isOverdue(n);
      case 'done':     return isDone(n);
      default:         return taskFilter.startsWith('status:') ? n.task.status === taskFilter.slice(7) : true;
    }
  }

  function filteredTasks() {
    let list = taskNotes().filter(matchesFilter);
    if (taskQuery) {
      const toks = taskQuery.toLowerCase().split(/\s+/).filter(Boolean);
      list = list.filter(n => { const hay = (n.title + ' ' + plainText(n) + ' ' + (n.task.assignee || '')).toLowerCase(); return toks.every(t => hay.includes(t)); });
    }
    return list;
  }

  function sortTasks(list) {
    const l = [...list];
    const due = n => n.task.dueDate || '9999-99-99';
    const pri = n => PRIORITY[n.task.priority || ''].rank;
    const cmp = {
      updated:  (a, b) => new Date(b.updatedAt) - new Date(a.updatedAt),
      created:  (a, b) => new Date(b.createdAt) - new Date(a.createdAt),
      title:    (a, b) => byName(taskTitle(a), taskTitle(b)),
      due:      (a, b) => due(a).localeCompare(due(b)) || pri(a) - pri(b),
      priority: (a, b) => pri(a) - pri(b) || due(a).localeCompare(due(b)),
    }[taskSort];
    return l.sort(cmp);
  }

  function taskGroups(list) {
    if (taskGroup === 'priority') {
      return ['high', 'medium', 'low', ''].map(k => ({ key: k || 'none', field: 'priority', value: k, label: PRIORITY[k].label, dot: PRIORITY[k].color, tasks: list.filter(n => (n.task.priority || '') === k) }));
    }
    if (taskGroup === 'none') return [{ key: 'all', field: null, label: '', tasks: list }];
    return boardColumns.map(c => ({ key: c.id, field: 'status', value: c.id, label: c.label, dot: c.dot, tasks: list.filter(n => statusOf(n).id === c.id) }));
  }

  // ── Header + sidebar ──
  function filterTitle() {
    if (taskFilter.startsWith('status:')) return boardColumns.find(c => c.id === taskFilter.slice(7))?.label || 'Tasks';
    return { all: 'All tasks', today: 'Today', upcoming: 'Upcoming', overdue: 'Overdue', done: 'Completed' }[taskFilter] || 'Tasks';
  }

  function renderTasksHeader(list) {
    $('tasksTitle').textContent = filterTitle();
    const done = list.filter(isDone).length;
    $('tasksSubtitle').textContent = list.length ? `${list.length} task${list.length !== 1 ? 's' : ''}${done && taskFilter !== 'done' ? ` · ${done} done` : ''}` : '';
    $('taskGroupSelect').value = taskGroup;
    $('taskGroupSelect').closest('.tool-select').classList.toggle('hidden', taskView === 'board');
    $('taskSortSelect').value = taskSort;
    document.querySelectorAll('#taskViewToggle .view-toggle-btn').forEach(b => b.classList.toggle('active', b.dataset.tview === taskView));
  }

  function renderTasksSidebar() {
    const all = taskNotes(), t = todayStr();
    const done = all.filter(isDone).length, total = all.length;
    const pct = total ? Math.round(done / total * 100) : 0;
    $('tsbProgress').innerHTML = `
      <div class="tsb-prog-top"><span class="tsb-prog-pct">${pct}%</span><span class="tsb-prog-lbl">${done} of ${total} complete</span></div>
      <div class="tsb-progress"><div class="tsb-progress-fill" style="width:${pct}%"></div></div>`;

    const smart = [
      ['all', 'All tasks', T_ICO.all, all.length],
      ['today', 'Today', T_ICO.today, all.filter(n => n.task.dueDate === t && !isDone(n)).length],
      ['upcoming', 'Upcoming', T_ICO.upcoming, all.filter(n => n.task.dueDate > t && !isDone(n)).length],
      ['overdue', 'Overdue', T_ICO.overdue, all.filter(isOverdue).length],
      ['done', 'Completed', T_ICO.done, done],
    ];
    $('tasksSmartNav').innerHTML = smart.map(([k, label, ico, n]) => `
      <button class="qnav-item${taskFilter === k ? ' active' : ''}${k === 'overdue' && n ? ' qnav-item--alert' : ''}" data-tfilter="${k}">
        ${ico}<span>${label}</span><span class="qnav-count">${n}</span>
      </button>`).join('');

    $('tasksStatusNav').innerHTML = boardColumns.map(c => `
      <button class="qnav-item${taskFilter === 'status:' + c.id ? ' active' : ''}" data-tfilter="status:${c.id}">
        <span class="tsb-dot" style="background:${c.dot}"></span><span>${esc(c.label)}</span>
        <span class="qnav-count">${all.filter(n => statusOf(n).id === c.id).length}</span>
      </button>`).join('');
  }

  // ── List view ──
  function taskRowHtml(n, { showStatus }) {
    const done = isDone(n);
    const hasNotes = !!plainText(n).trim();
    return `
      <div class="tl-row${done ? ' is-done' : ''}${taskSel === n.id ? ' selected' : ''}" data-task-id="${n.id}" draggable="true">
        <div class="tl-title">
          <span class="tl-name">${esc(taskTitle(n))}</span>
          ${hasNotes ? `<span class="tl-doc" title="Has notes">${T_ICO.doc}</span>` : ''}
        </div>
        <div class="tl-cell tl-cell--type">${typeChip(n)}</div>
        <div class="tl-cell tl-cell--who">${avatarHtml(n.task.assignee)}</div>
        <button class="tl-cell tl-btn" data-act="priority">${priorityPill(n)}</button>
        <button class="tl-cell tl-btn" data-act="due">${dueChip(n)}</button>
        ${showStatus ? `<button class="tl-cell tl-btn" data-act="status">${statusPill(n)}</button>` : ''}
        <button class="tl-del" data-act="delete" title="Move to Trash" aria-label="Delete task">${T_ICO.trash}</button>
      </div>`;
  }

  function listHtml(list) {
    if (!taskNotes().length) return tasksEmptyHtml();
    const showStatus = taskGroup !== 'status';
    const filtering  = taskFilter !== 'all' || !!taskQuery;
    const groups = taskGroups(list).filter(g => g.tasks.length || (!filtering && g.field));
    if (!list.length) return `<div class="tasks-empty tasks-empty--small"><p>No tasks here</p><span>${taskQuery ? 'Nothing matches your search.' : 'Nothing in this view yet.'}</span></div>`;

    const head = `
      <div class="tl-head">
        <span>Task</span><span class="tl-cell--type">Type</span><span class="tl-cell--who"></span>
        <span>Priority</span><span>Due</span>${showStatus ? '<span class="tl-h-status">Status</span>' : ''}<span></span>
      </div>`;

    const body = groups.map(g => {
      const rows = sortTasks(g.tasks);
      if (!g.field) return `<div class="tl-group-body">${rows.map(n => taskRowHtml(n, { showStatus })).join('')}</div>`;
      const isCollapsed = collapsedGroups.has(g.key);
      const movable = g.field === 'status';                          // status sections can be re-ordered
      return `
        <section class="tl-group${isCollapsed ? ' collapsed' : ''}" data-group="${g.key}" data-field="${g.field}" data-value="${esc(g.value)}">
          <div class="tl-group-head" data-act="collapse"${movable ? ` draggable="true" data-sec="${g.key}"` : ''}>
            ${movable ? `<span class="sec-grip" title="Drag to reorder sections">${T_ICO.grip}</span>` : ''}
            <span class="tl-caret">${T_ICO.caret}</span>
            <span class="t-dot" style="background:${g.dot}"></span>
            <span class="tl-group-name">${esc(g.label)}</span>
            <span class="tl-group-count">${g.tasks.length}</span>
            ${movable ? `<button class="tl-group-add" data-act="sec-menu" data-col-id="${g.key}" title="Section options">${T_ICO.dots}</button>` : ''}
            <button class="tl-group-add" data-act="add-in" title="Add task">${T_ICO.plus}</button>
          </div>
          ${isCollapsed ? '' : `<div class="tl-group-body">${rows.map(n => taskRowHtml(n, { showStatus })).join('') || `<div class="tl-group-empty">No tasks</div>`}</div>`}
        </section>`;
    }).join('');

    return `<div class="tl${showStatus ? '' : ' tl--nostatus'}">${head}${body}</div>`;
  }

  // ── Board view ──
  function boardCardHtml(n) {
    const done = isDone(n);
    const di = dueInfo(n.task.dueDate);
    return `
      <div class="tb-card${done ? ' is-done' : ''}${taskSel === n.id ? ' selected' : ''}" data-task-id="${n.id}" draggable="true">
        <button class="tb-card-del" data-act="delete" title="Move to Trash" aria-label="Delete task">${T_ICO.trash}</button>
        <div class="tb-card-top">
          <span class="tb-title">${esc(taskTitle(n))}</span>
        </div>
        <div class="tb-meta">
          ${n.task.priority ? `<button class="tl-btn" data-act="priority">${priorityPill(n)}</button>` : ''}
          ${di ? `<button class="tl-btn" data-act="due"><span class="t-due ${isDone(n) ? '' : di.cls}">${T_ICO.cal}<span>${di.text}</span></span></button>` : ''}
          ${n.task.taskType && n.task.taskType !== 'task' ? typeChip(n) : ''}
          <span class="tb-spacer"></span>
          ${plainText(n).trim() ? `<span class="tl-doc" title="Has notes">${T_ICO.doc}</span>` : ''}
          ${avatarHtml(n.task.assignee)}
        </div>
      </div>`;
  }

  function boardHtml(list) {
    if (!taskNotes().length) return tasksEmptyHtml();
    const cols = boardColumns.map(c => {
      const items = sortTasks(list.filter(n => statusOf(n).id === c.id));
      return `
        <div class="tb-col" data-col-id="${c.id}">
          <div class="tb-col-head" draggable="true" data-sec="${c.id}">
            <span class="sec-grip" title="Drag to reorder sections">${T_ICO.grip}</span>
            <span class="t-dot" style="background:${c.dot}"></span>
            <span class="tb-col-title" data-col-id="${c.id}" title="Double-click to rename">${esc(c.label)}</span>
            <span class="tl-group-count">${items.length}</span>
            <span class="tb-spacer"></span>
            <button class="tl-group-add" data-act="sec-menu" data-col-id="${c.id}" title="Section options">${T_ICO.dots}</button>
            <button class="tl-group-add" data-act="add-in" data-status="${c.id}" title="Add task">${T_ICO.plus}</button>
          </div>
          <div class="tb-col-body" data-status="${c.id}">
            ${items.map(boardCardHtml).join('') || '<div class="tb-empty">No tasks</div>'}
          </div>
          <button class="tb-add" data-act="add-in" data-status="${c.id}">${T_ICO.plus} New task</button>
        </div>`;
    }).join('');

    const addCol = addingSection
      ? `<div class="tb-col tb-col--new">
           <div class="add-sec-colors">${COLUMN_COLORS.map(c => `<button class="add-sec-dot${c === newSectionColor ? ' active' : ''}" data-color="${c}" style="--c:${c}"></button>`).join('')}</div>
           <input class="add-sec-input task-inline-input" placeholder="Status name…" maxlength="40" />
           <div class="add-sec-actions"><button class="add-sec-cancel">Cancel</button><button class="add-sec-confirm">Add status</button></div>
         </div>`
      : `<button class="tb-col tb-col--ghost" id="boardAddSectionBtn">${T_ICO.plus} Add status</button>`;
    return `<div class="tb">${cols}${addCol}</div>`;
  }

  function tasksEmptyHtml() {
    return `
      <div class="tasks-empty">
        <div class="tasks-empty-ico">${T_ICO.all.replace('width="14" height="14"', 'width="30" height="30"')}</div>
        <p>No tasks yet</p>
        <span>Each task is a full note. Add one above, or press the button.</span>
        <button class="btn-primary" data-act="new-first">${T_ICO.plus} New task</button>
      </div>`;
  }

  function renderTasks() {
    const list = filteredTasks();
    renderTasksHeader(list);
    renderTasksSidebar();
    const body = $('tasksBody'), top = body.scrollTop;
    body.className = 'tasks-body' + (taskView === 'board' ? ' tasks-body--board' : '');
    body.innerHTML = taskView === 'board' ? boardHtml(list) : listHtml(list);
    body.scrollTop = top;
    if (addingSection) body.querySelector('.add-sec-input')?.focus();
  }

  // ── Mutations ──
  async function updateTask(id, patch) {
    const n = getNote(id); if (!n || !n.task) return;
    const prev = { ...n.task };
    n.task = { ...n.task, ...patch };
    renderTasks(); if (taskSel === id) renderTaskProps(n);
    try {
      const upd = await api.update(id, { task: patch });
      n.task = upd.task; n.updatedAt = upd.updatedAt;
    } catch (err) {
      n.task = prev; toast(`Couldn't update task — ${err.message}`);
    }
    renderTasks(); if (taskSel === id) { renderTaskProps(n); renderTaskFoot(n); }
    if (activeId === id && activeView === 'notes') renderNoteProps(n);
  }

  async function createTask(status, title = '', { open = true } = {}) {
    const task = { status: status || (taskFilter.startsWith('status:') ? taskFilter.slice(7) : boardColumns[0]?.id) || 'not_started' };
    if (taskFilter === 'today') task.dueDate = todayStr();
    try {
      const note = await api.create({ title: title || 'Untitled', task });
      notes.unshift(note);
      if (taskFilter !== 'all' && !matchesFilter(note)) taskFilter = 'all';     // never create something the view would hide
      renderTasks();
      if (open) selectTask(note.id, { focusTitle: !title });
      else { const row = $('tasksBody').querySelector(`[data-task-id="${note.id}"]`); row?.classList.add('just-added'); row?.scrollIntoView({ block: 'nearest' }); }
      renderSidebar();
    } catch (err) { toast(`Couldn't create task — ${err.message}`); }
  }

  async function trashTask(id) {
    const n = getNote(id); if (!n) return;
    const siblings = visibleTaskOrder(), at = siblings.indexOf(id);
    n.trashed = true;
    try { await api.update(id, { trashed: true }); } catch (err) { n.trashed = false; toast(`Couldn't delete — ${err.message}`); return; }
    if (taskSel === id) {
      const next = siblings[at + 1] || siblings[at - 1];
      if (next && next !== id) { selectTask(next, { push: false }); syncHash('replace'); } else closePanel();
    }
    renderTasks(); renderSidebar();
    toast(`Moved “${taskTitle(n)}” to Trash`, { undo: async () => { n.trashed = false; await api.update(id, { trashed: false }).catch(() => {}); renderTasks(); renderSidebar(); } });
  }

  async function convertToNote(id) {
    const n = getNote(id); if (!n) return;
    const prev = n.task;
    try {
      await flushPanel();
      await api.update(id, { task: null });
      delete n.task;
      closePanel(); renderTasks(); renderSidebar();
      toast(`“${taskTitle({ title: n.title })}” is now a plain note`, { undo: async () => { n.task = prev; await api.update(id, { task: prev }).catch(() => {}); renderTasks(); renderSidebar(); } });
    } catch (err) { toast(`Couldn't convert — ${err.message}`); }
  }

  // Task order exactly as displayed (for ↑/↓ navigation).
  function visibleTaskOrder() {
    const list = filteredTasks();
    if (taskView === 'board') return boardColumns.flatMap(c => sortTasks(list.filter(n => statusOf(n).id === c.id))).map(n => n.id);
    return taskGroups(list).filter(g => !g.field || !collapsedGroups.has(g.key)).flatMap(g => sortTasks(g.tasks)).map(n => n.id);
  }

  // ── Floating pickers ──
  const tdrop = (() => {
    const el = document.createElement('div');
    el.className = 'tdrop';
    el.style.display = 'none';
    document.body.appendChild(el);
    let cb = null;

    document.addEventListener('mousedown', ev => { if (!el.contains(ev.target)) hide(); });
    el.addEventListener('click', ev => {
      const opt = ev.target.closest('.tdrop-opt');
      if (opt && cb) { const f = cb; hide(); f(opt.dataset.val); }
    });

    function show(anchor, options, currentVal, onSelect) {
      el.innerHTML = options.map(o => o.sep ? '<div class="tdrop-sep"></div>' : `
        <button class="tdrop-opt${o.value === currentVal ? ' tdrop-opt--active' : ''}${o.danger ? ' tdrop-opt--danger' : ''}" data-val="${esc(o.value)}">
          ${o.dot || o.color ? `<span class="tdrop-dot" style="background:${o.dot || o.color}"></span>` : ''}
          <span>${esc(o.label)}</span>
          ${o.value === currentVal ? `<span class="tdrop-check">${T_ICO.check}</span>` : ''}
        </button>`).join('');
      cb = onSelect;
      positionFloat(el, anchor);
    }
    function hide() { el.style.display = 'none'; cb = null; }
    return { show, hide };
  })();

  const datePop = (() => {
    const el = document.createElement('div');
    el.className = 'tdrop datepop';
    el.style.display = 'none';
    document.body.appendChild(el);
    let cb = null;
    document.addEventListener('mousedown', ev => { if (!el.contains(ev.target)) hide(); });
    el.addEventListener('click', ev => {
      const b = ev.target.closest('[data-d]'); if (!b || !cb) return;
      const v = { today: todayStr(), tomorrow: addDays(1), week: addDays(7), clear: '' }[b.dataset.d];
      const f = cb; hide(); f(v);
    });
    el.addEventListener('change', ev => {
      if (ev.target.classList.contains('dp-input') && cb) { const f = cb, v = ev.target.value; hide(); f(v); }
    });
    function show(anchor, current, onPick) {
      cb = onPick;
      el.innerHTML = `
        <button class="tdrop-opt" data-d="today"><span>Today</span><em>${new Date().toLocaleDateString([], { weekday: 'short' })}</em></button>
        <button class="tdrop-opt" data-d="tomorrow"><span>Tomorrow</span><em>${new Date(Date.now() + 864e5).toLocaleDateString([], { weekday: 'short' })}</em></button>
        <button class="tdrop-opt" data-d="week"><span>In a week</span><em>${new Date(Date.now() + 7 * 864e5).toLocaleDateString([], { month: 'short', day: 'numeric' })}</em></button>
        <div class="tdrop-sep"></div>
        <input type="date" class="dp-input" value="${current || ''}" />
        ${current ? '<button class="tdrop-opt tdrop-opt--danger" data-d="clear"><span>Clear date</span></button>' : ''}`;
      positionFloat(el, anchor);
    }
    function hide() { el.style.display = 'none'; cb = null; }
    return { show, hide };
  })();

  const statusOpts   = () => boardColumns.map(c => ({ value: c.id, label: c.label, dot: c.dot }));
  const priorityOpts = () => Object.entries(PRIORITY).map(([v, m]) => ({ value: v, label: m.label, color: m.color }));
  const typeOpts     = () => Object.entries(TASK_TYPES).map(([v, l]) => ({ value: v, label: l, color: TYPE_COLORS[v] }));
  const effortOpts   = () => Object.entries(EFFORT).map(([v, l]) => ({ value: v, label: l }));

  function pickProp(anchor, id, prop) {
    const n = getNote(id); if (!n) return;
    const t = n.task;
    if (prop === 'status')   tdrop.show(anchor, statusOpts(), statusOf(n).id, v => updateTask(id, { status: v }));
    if (prop === 'priority') tdrop.show(anchor, priorityOpts(), t.priority || '', v => updateTask(id, { priority: v }));
    if (prop === 'type')     tdrop.show(anchor, typeOpts(), t.taskType || 'task', v => updateTask(id, { taskType: v }));
    if (prop === 'effort')   tdrop.show(anchor, effortOpts(), t.effortLevel || '', v => updateTask(id, { effortLevel: v }));
    if (prop === 'due')      datePop.show(anchor, t.dueDate, v => updateTask(id, { dueDate: v }));
  }

  // ── Sections (statuses): reorder, colour, rename, delete ──
  function reorderSections(from, to, after) {
    const cols = boardColumns.slice();
    const i = cols.findIndex(c => c.id === from); if (i < 0) return;
    const [moved] = cols.splice(i, 1);
    let j = cols.findIndex(c => c.id === to); if (j < 0) return;
    if (after) j++;
    cols.splice(j, 0, moved);
    if (cols.every((c, k) => c.id === boardColumns[k].id)) return;       // nothing changed
    boardColumns = cols; saveColumns(); renderTasks();
  }

  function stepSection(id, dir) {
    const i = boardColumns.findIndex(c => c.id === id), j = i + dir;
    if (i < 0 || j < 0 || j >= boardColumns.length) return;
    reorderSections(id, boardColumns[j].id, dir > 0);
  }

  function deleteSection(colId) {
    const fallback = boardColumns.find(c => c.id !== colId)?.id;
    const moved = taskNotes().filter(n => n.task.status === colId);
    boardColumns = boardColumns.filter(c => c.id !== colId); saveColumns();
    if (taskFilter === 'status:' + colId) taskFilter = 'all';
    moved.forEach(n => updateTask(n.id, { status: fallback }));
    renderTasks();
  }

  function sectionMenu(anchor, colId) {
    const i = boardColumns.findIndex(c => c.id === colId), col = boardColumns[i]; if (!col) return;
    const board = taskView === 'board';
    const opts = [
      { value: 'rename', label: 'Rename' },
      { value: 'color', label: 'Change colour…' },
      { sep: true },
      ...(i > 0 ? [{ value: 'earlier', label: board ? 'Move left' : 'Move up' }] : []),
      ...(i < boardColumns.length - 1 ? [{ value: 'later', label: board ? 'Move right' : 'Move down' }] : []),
      ...(col.isDefault ? [] : [{ sep: true }, { value: 'delete', label: 'Delete section', danger: true }]),
    ];
    tdrop.show(anchor, opts, null, v => {
      if (v === 'earlier') stepSection(colId, -1);
      else if (v === 'later') stepSection(colId, 1);
      else if (v === 'delete') deleteSection(colId);
      else if (v === 'rename') {
        const el = $('tasksBody').querySelector(board ? `.tb-col-title[data-col-id="${CSS.escape(colId)}"]` : `.tl-group[data-group="${CSS.escape(colId)}"] .tl-group-name`);
        if (el) renameColumn(el, colId);
      } else if (v === 'color') {
        const names = ['Gray', 'Blue', 'Green', 'Purple', 'Amber', 'Pink', 'Cyan', 'Red'];
        tdrop.show(anchor, COLUMN_COLORS.map((c, k) => ({ value: c, label: names[k], color: c })), col.dot, hex => { col.dot = hex; saveColumns(); renderTasks(); });
      }
    });
  }

  // ── Click handling inside list / board ──
  $('tasksBody').addEventListener('click', e => {
    const body = $('tasksBody');
    if (e.target.closest('input, textarea')) return;

    // board: add status form
    if (e.target.closest('#boardAddSectionBtn')) { addingSection = true; renderTasks(); return; }
    if (e.target.closest('.add-sec-cancel'))      { addingSection = false; renderTasks(); return; }
    if (e.target.closest('.add-sec-confirm'))     { confirmAddSection(); return; }
    const dot = e.target.closest('.add-sec-dot');
    if (dot) { newSectionColor = dot.dataset.color; body.querySelectorAll('.add-sec-dot').forEach(d => d.classList.toggle('active', d.dataset.color === newSectionColor)); return; }

    const actEl = e.target.closest('[data-act]');
    const act = actEl?.dataset.act;
    const rowEl = e.target.closest('[data-task-id]');
    const id = rowEl?.dataset.taskId;

    if (act === 'new-first') { createTask(); return; }
    if (act === 'collapse') {
      const key = actEl.closest('.tl-group').dataset.group;
      collapsedGroups.has(key) ? collapsedGroups.delete(key) : collapsedGroups.add(key);
      lsSet('notes-task-collapsed', JSON.stringify([...collapsedGroups]));
      renderTasks(); return;
    }
    if (act === 'add-in') {
      e.stopPropagation();
      const g = actEl.closest('.tl-group');
      const status = actEl.dataset.status || (g?.dataset.field === 'status' ? g.dataset.value : undefined);
      collapsedGroups.delete(g?.dataset.group);
      createTask(status);
      return;
    }
    if (act === 'sec-menu') { e.stopPropagation(); sectionMenu(actEl, actEl.dataset.colId); return; }
    if (act === 'del-col') { deleteSection(actEl.dataset.colId); return; }
    if (!id) return;
    if (act === 'delete')   { e.stopPropagation(); trashTask(id); return; }
    if (act === 'status' || act === 'priority' || act === 'due') { e.stopPropagation(); pickProp(actEl, id, act); return; }
    selectTask(id);
  });

  // Right-click a task for quick actions without opening it
  $('tasksBody').addEventListener('contextmenu', e => {
    const row = e.target.closest('[data-task-id]'); if (!row) return;
    e.preventDefault();
    const id = row.dataset.taskId, n = getNote(id); if (!n) return;
    const at = { getBoundingClientRect: () => ({ left: e.clientX, top: e.clientY, right: e.clientX, bottom: e.clientY, width: 0, height: 0 }) };
    tdrop.show(at, [
      { value: 'open', label: 'Open' },
      { value: 'link', label: 'Copy link' },
      { sep: true },
      { value: 'delete', label: 'Move to Trash', danger: true },
    ], null, v => {
      if (v === 'open') selectTask(id);
      else if (v === 'link') navigator.clipboard?.writeText(location.origin + '/#/tasks/' + id).then(() => toast('Link copied'), () => toast("Couldn't copy the link"));
      else if (v === 'delete') trashTask(id);
    });
  });

  $('tasksBody').addEventListener('dblclick', e => {
    const t = e.target.closest('.tb-col-title');
    if (t) renameColumn(t, t.dataset.colId);
  });

  function renameColumn(el, colId) {
    const col = boardColumns.find(c => c.id === colId); if (!col) return;
    const inp = document.createElement('input');
    inp.className = 'task-inline-input col-title-input'; inp.value = col.label; inp.maxLength = 40;
    el.replaceWith(inp); inp.focus(); inp.select();
    let done = false;
    const commit = () => { if (done) return; done = true; col.label = inp.value.trim() || col.label; saveColumns(); renderTasks(); };
    inp.addEventListener('blur', commit);
    inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); inp.blur(); } if (ev.key === 'Escape') { done = true; renderTasks(); } });
  }

  function confirmAddSection() {
    const label = $('tasksBody').querySelector('.add-sec-input')?.value.trim();
    if (label) { boardColumns.splice(Math.max(0, boardColumns.findIndex(c => c.id === 'done')), 0, { id: 'col_' + Date.now().toString(36), label, dot: newSectionColor, isDefault: false }); saveColumns(); }
    addingSection = false; renderTasks();
  }
  $('tasksBody').addEventListener('keydown', e => {
    if (!e.target.classList.contains('add-sec-input')) return;
    if (e.key === 'Enter') { e.preventDefault(); confirmAddSection(); }
    if (e.key === 'Escape') { addingSection = false; renderTasks(); }
  });

  // ── Drag & drop: board cards between statuses, list rows between groups ──
  const taskDropTarget = el => el.closest('.tb-col-body, .tl-group');
  let draggedSection = null;
  const clearSecMarks = () => $('tasksBody').querySelectorAll('.sec-dragging, .sec-drop-before, .sec-drop-after').forEach(x => x.classList.remove('sec-dragging', 'sec-drop-before', 'sec-drop-after'));
  const sectionTarget = el => el.closest('.tl-group[data-field="status"], .tb-col[data-col-id]');
  const sectionId = el => el.dataset.group || el.dataset.colId;

  $('tasksBody').addEventListener('dragstart', e => {
    const head = e.target.closest ? e.target.closest('[data-sec]') : null;
    if (head) {
      draggedSection = head.dataset.sec;
      head.closest('.tl-group, .tb-col')?.classList.add('sec-dragging');
      e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', 'section:' + draggedSection);
      return;
    }
    const el = e.target.closest('[data-task-id]'); if (!el) return;
    draggedTaskId = el.dataset.taskId; el.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', 'task:' + draggedTaskId);
  });
  $('tasksBody').addEventListener('dragend', () => {
    draggedSection = null; clearSecMarks();
    draggedTaskId = null;
    $('tasksBody').querySelectorAll('.dragging, .drop-hot').forEach(x => x.classList.remove('dragging', 'drop-hot'));
  });
  $('tasksBody').addEventListener('dragover', e => {
    if (draggedSection) {                                       // sections: show where it will land
      const t = sectionTarget(e.target);
      $('tasksBody').querySelectorAll('.sec-drop-before, .sec-drop-after').forEach(x => x.classList.remove('sec-drop-before', 'sec-drop-after'));
      if (!t || sectionId(t) === draggedSection) return;
      e.preventDefault();
      const r = t.getBoundingClientRect(), horizontal = t.classList.contains('tb-col');
      const after = horizontal ? e.clientX > r.left + r.width / 2 : e.clientY > r.top + Math.min(r.height / 2, 80);
      t.classList.add(after ? 'sec-drop-after' : 'sec-drop-before');
      return;
    }
    if (!draggedTaskId) return;
    const t = taskDropTarget(e.target);
    $('tasksBody').querySelectorAll('.drop-hot').forEach(x => x !== t && x.classList.remove('drop-hot'));
    if (!t || (t.classList.contains('tl-group') && t.dataset.field === 'null')) return;
    e.preventDefault(); t.classList.add('drop-hot');
  });
  $('tasksBody').addEventListener('drop', e => {
    if (draggedSection) {
      const t = sectionTarget(e.target); if (!t) return;
      e.preventDefault();
      const from = draggedSection, after = t.classList.contains('sec-drop-after');
      draggedSection = null; clearSecMarks();
      if (sectionId(t) !== from) reorderSections(from, sectionId(t), after);
      return;
    }
    const t = taskDropTarget(e.target); if (!t || !draggedTaskId) return;
    e.preventDefault();
    const id = draggedTaskId; draggedTaskId = null;
    t.classList.remove('drop-hot');
    if (t.classList.contains('tb-col-body')) updateTask(id, { status: t.dataset.status });
    else if (t.dataset.field === 'status')   updateTask(id, { status: t.dataset.value });
    else if (t.dataset.field === 'priority') updateTask(id, { priority: t.dataset.value });
  });

  // ── Toolbar ──
  $('taskSearchInput').addEventListener('input', e => { taskQuery = e.target.value; renderTasks(); });
  $('taskGroupSelect').addEventListener('change', e => { taskGroup = e.target.value; lsSet('notes-task-group', taskGroup); renderTasks(); });
  $('taskSortSelect').addEventListener('change', e => { taskSort = e.target.value; lsSet('notes-task-sort', taskSort); renderTasks(); });
  $('taskViewToggle').addEventListener('click', e => {
    const b = e.target.closest('[data-tview]'); if (!b || b.dataset.tview === taskView) return;
    taskView = b.dataset.tview; lsSet('notes-task-view', taskView); renderTasks();
  });
  $('btnNewTask').addEventListener('click', () => createTask());

  $('taskQuickInput').addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      const v = e.target.value.trim(); if (!v) return;
      e.target.value = ''; createTask(undefined, v, { open: false });
    }
    if (e.key === 'Escape') e.target.blur();
  });

  $('tasksSidebarSection').addEventListener('click', e => {
    const f = e.target.closest('[data-tfilter]');
    if (f) { taskFilter = f.dataset.tfilter; renderTasks(); return; }
    if (e.target.closest('#tsbOpenFolder')) { switchView('notes', { push: false, refresh: false }); const id = tasksFolderId(); id ? goTo(id) : goTo('home'); }
  });

  // ═══════════════════════════════════════════
  // TASK PANEL — the right-hand preview: properties + the task's whole note
  // ═══════════════════════════════════════════
  const taskPanel = $('taskPanel'), tpTitle = $('tpTitle'), tpContent = $('tpContent');

  function selectTask(id, { push = true, focusTitle = false } = {}) {
    const n = getNote(id);
    if (!n || !n.task || n.trashed || n.archived) { closePanel({ push }); return; }
    if (taskSel === id && !taskPanel.classList.contains('hidden')) { if (push) syncHash(); return; }   // already showing it
    if (taskSel && taskSel !== id) flushPanel();
    taskSel = id;
    taskPanel.classList.remove('hidden');
    $('tasksView').classList.add('has-panel');

    tpTitle.value = n.title === 'Untitled' ? '' : n.title;
    tpContent.innerHTML = n.content || '';
    rich.linkify(tpContent);
    $('tpSaveStatus').textContent = ''; $('tpSaveStatus').className = 'save-badge';
    $('tpCrumb').innerHTML = `<span>${esc(folderLabel(n.folderId))}</span>`;
    renderTaskProps(n); renderTaskFoot(n);
    $('tpScroll').scrollTop = 0;

    $('tasksBody').querySelectorAll('.selected').forEach(x => x.classList.remove('selected'));
    const row = $('tasksBody').querySelector(`[data-task-id="${CSS.escape(id)}"]`);
    if (row) { row.classList.add('selected'); row.scrollIntoView({ block: 'nearest' }); }
    if (push) syncHash();
    if (focusTitle) setTimeout(() => tpTitle.focus(), 40);
  }

  function closePanel({ push = true } = {}) {
    flushPanel();
    taskSel = null;
    taskPanel.classList.add('hidden');
    $('tasksView').classList.remove('has-panel');
    $('tasksBody').querySelectorAll('.selected').forEach(x => x.classList.remove('selected'));
    if (push && activeView === 'tasks') syncHash();
  }

  function propRow(prop, label, valueHtml) {
    return `<div class="tp-row"><div class="tp-label">${T_ICO[prop === 'created' ? 'time' : prop]}<span>${label}</span></div><div class="tp-value">${valueHtml}</div></div>`;
  }

  function renderTaskProps(n) {
    const t = n.task, c = statusOf(n), p = PRIORITY[t.priority || ''], di = dueInfo(t.dueDate);
    const ty = t.taskType || 'task';
    $('tpProps').innerHTML =
      propRow('status', 'Status', `<button class="tp-chip" data-prop="status"><span class="t-dot" style="background:${c.dot}"></span>${esc(c.label)}</button>`) +
      propRow('priority', 'Priority', `<button class="tp-chip" data-prop="priority">${t.priority ? T_ICO.flag(p.color) + p.label : `<span class="tp-empty">Set priority</span>`}</button>`) +
      propRow('due', 'Due date', `<button class="tp-chip ${di && !isDone(n) ? di.cls : ''}" data-prop="due">${di ? `${di.text}<em>${new Date(t.dueDate + 'T00:00:00').toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}</em>` : `<span class="tp-empty">Set date</span>`}</button>${t.dueDate ? `<button class="tp-clear" data-prop="due-clear" title="Clear date">${T_ICO.x}</button>` : ''}`) +
      propRow('assignee', 'Assignee', `${avatarHtml(t.assignee)}<input class="tp-input" data-prop="assignee" value="${esc(t.assignee || '')}" placeholder="Unassigned" maxlength="80" />`) +
      propRow('type', 'Type', `<button class="tp-chip" data-prop="type"><span class="t-dot" style="background:${TYPE_COLORS[ty] || '#6b7280'}"></span>${esc(TASK_TYPES[ty] || ty.replace(/_/g, ' '))}</button>`) +
      propRow('effort', 'Effort', `<button class="tp-chip" data-prop="effort">${t.effortLevel ? EFFORT[t.effortLevel] : `<span class="tp-empty">Set effort</span>`}</button>`);
  }

  function renderTaskFoot(n) {
    const plain = plainText(n) || stripHtml(n.content || '');
    const words = plain.trim() ? plain.trim().split(/\s+/).length : 0;
    $('tpFoot').textContent = `${words} word${words !== 1 ? 's' : ''}  ·  Created ${fmt(n.createdAt)}  ·  Edited ${fmt(n.updatedAt)}`;
  }

  $('tpProps').addEventListener('click', e => {
    const b = e.target.closest('[data-prop]'); if (!b || !taskSel) return;
    const prop = b.dataset.prop;
    if (prop === 'due-clear') { updateTask(taskSel, { dueDate: '' }); return; }
    if (prop !== 'assignee') pickProp(b, taskSel, prop);
  });
  $('tpProps').addEventListener('change', e => {
    if (e.target.dataset.prop === 'assignee' && taskSel) updateTask(taskSel, { assignee: e.target.value.trim() });
  });
  $('tpProps').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.classList.contains('tp-input')) e.target.blur(); });

  // Autosave (same contract as the Notes editor: the DOM is read the moment a save starts)
  function tpSchedule() {
    clearTimeout(tpTimer);
    const s = $('tpSaveStatus'); s.textContent = 'Saving…'; s.className = 'save-badge';
    tpTimer = setTimeout(() => { tpTimer = null; if (taskSel) tpSave(taskSel); }, 700);
  }
  function flushPanel() {
    if (!tpTimer) return Promise.resolve();
    clearTimeout(tpTimer); tpTimer = null;
    return taskSel ? tpSave(taskSel) : Promise.resolve();
  }
  async function tpSave(id) {
    const n = getNote(id); if (!n) return;
    const title = tpTitle.value.trim() || 'Untitled', content = contentHtml(tpContent);
    const s = $('tpSaveStatus');
    try {
      const upd = await api.update(id, { title, content });
      n.title = upd.title; n.content = upd.content; n.updatedAt = upd.updatedAt;
      if (id === taskSel) { s.textContent = 'Saved'; s.className = 'save-badge saved'; setTimeout(() => { if (s.textContent === 'Saved') { s.textContent = ''; s.className = 'save-badge'; } }, 1800); renderTaskFoot(n); }
      renderTasks(); renderSidebar();
    } catch {
      if (id === taskSel) { s.textContent = 'Not saved — retrying'; s.className = 'save-badge failed'; clearTimeout(tpTimer); tpTimer = setTimeout(() => { tpTimer = null; if (taskSel === id) tpSave(id); }, 3000); }
    }
  }
  tpTitle.addEventListener('input', tpSchedule);
  tpTitle.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); tpContent.focus(); } });
  tpContent.addEventListener('input', tpSchedule);
  tpContent.addEventListener('keydown', e => {
    const mod = e.metaKey || e.ctrlKey; if (!mod) return;
    const k = e.key.toLowerCase();
    if (k === 'b' || k === 'i' || k === 'u') { e.preventDefault(); document.execCommand({ b: 'bold', i: 'italic', u: 'underline' }[k]); tpSchedule(); }
  });

  // Panel header actions
  $('tpClose').addEventListener('click', () => closePanel());
  const stepTask = dir => {
    const order = visibleTaskOrder(); if (!order.length) return;
    const i = order.indexOf(taskSel);
    selectTask(order[i === -1 ? 0 : Math.min(order.length - 1, Math.max(0, i + dir))]);
  };
  $('tpPrev').addEventListener('click', () => stepTask(-1));
  $('tpNext').addEventListener('click', () => stepTask(1));
  $('tpOpenNote').addEventListener('click', () => { const id = taskSel; flushPanel().then(() => { switchView('notes', { push: false, refresh: false }); openNote(id); }); });
  $('tpMenu').addEventListener('click', e => {
    const id = taskSel; if (!id) return;
    tdrop.show(e.currentTarget, [
      { value: 'link', label: 'Copy link' },
      { value: 'notes', label: 'Open in Notes' },
      { value: 'convert', label: 'Convert to plain note' },
      { sep: true },
      { value: 'trash', label: 'Move to Trash', danger: true },
    ], null, v => {
      if (v === 'link')    navigator.clipboard?.writeText(location.origin + '/#/tasks/' + id).then(() => toast('Link copied'), () => toast("Couldn't copy the link"));
      if (v === 'notes')   $('tpOpenNote').click();
      if (v === 'convert') convertToNote(id);
      if (v === 'trash')   trashTask(id);
    });
  });

  // Drag the panel's left edge to resize; width is remembered
  (() => {
    const view = $('tasksView');
    const saved = Number(lsGet('notes-task-panel-w', 0));
    if (saved) view.style.setProperty('--tp-w', saved + 'px');
    $('tpResize').addEventListener('mousedown', ev => {
      ev.preventDefault();
      const startX = ev.clientX, startW = taskPanel.getBoundingClientRect().width;
      document.body.classList.add('is-resizing');
      const move = e => {
        const w = Math.max(380, Math.min(view.clientWidth * 0.72, startW + (startX - e.clientX)));
        view.style.setProperty('--tp-w', w + 'px');
      };
      const up = () => {
        document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up);
        document.body.classList.remove('is-resizing');
        lsSet('notes-task-panel-w', Math.round(taskPanel.getBoundingClientRect().width));
      };
      document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
    });
  })();

  // Keyboard: ↑/↓ (or j/k) step through tasks, Esc closes the panel, Delete trashes the open task
  document.addEventListener('keydown', e => {
    if (activeView !== 'tasks' || palette.isOpen() || !deleteModal.classList.contains('hidden') || !settingsPanel.classList.contains('hidden')) return;
    const typing = e.target.closest?.('input, textarea, select, [contenteditable="true"]');
    if (e.key === 'Escape') {
      if (typing) { e.target.blur(); return; }
      if (taskSel) closePanel();
      return;
    }
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); stepTask(1); }
    else if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); stepTask(-1); }
    else if (e.key === 'n') { e.preventDefault(); createTask(); }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && taskSel) { e.preventDefault(); trashTask(taskSel); }
  });

  window.addEventListener('pagehide', () => {
    if (!tpTimer || !taskSel) return;
    clearTimeout(tpTimer); tpTimer = null;
    const body = JSON.stringify({ title: tpTitle.value.trim() || 'Untitled', content: contentHtml(tpContent) });
    fetch(`/api/notes/${taskSel}`, { method: 'PUT', headers: JSON_HDR, body, keepalive: body.length < 60000 }).catch(() => {});
  });

  // ── Entry points from the rest of the app ──
  function openTasks(id = null, { push = true } = {}) {
    if (activeView !== 'tasks') switchView('tasks', { push: false });
    if (id && getNote(id)?.task) { if (taskFilter !== 'all' && !matchesFilter(getNote(id))) { taskFilter = 'all'; renderTasks(); } selectTask(id, { push }); }
    else { if (taskSel) closePanel({ push: false }); if (push) syncHash(); }
  }

  function openInTasks(id) { flushSave().then(() => openTasks(id)); }

  // ═══════════════════════════════════════════
  // RICH EDITING — shared by the note editor and the task panel
  //   • floating toolbar on selection (turn-into, B/I/U/S, code, link, colour, clear)
  //   • "/" block menu (headings, lists, to-do, quote, code, divider…)
  //   • Markdown shortcuts: "# ", "- ", "1. ", "[] ", "> "
  //   • clickable to-do checkboxes
  // ═══════════════════════════════════════════
  const rich = (() => {
    const editors = [];                                    // { el, onChange }
    const ftool = $('ftool'), slash = $('slashMenu');
    let active = null;                                     // editor the selection is in
    let slashOpen = false, slashItems = [], slashSel = 0;
    let linkRange = null;                                  // selection saved while the link field has focus
    let mode = 'main';                                     // toolbar mode: main | turn | color | link

    const svg = d => `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
    const I = {
      bold:   svg('<path d="M6 4h8a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z"/><path d="M6 12h9a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z"/>'),
      italic: svg('<line x1="19" y1="4" x2="10" y2="4"/><line x1="14" y1="20" x2="5" y2="20"/><line x1="15" y1="4" x2="9" y2="20"/>'),
      under:  svg('<path d="M6 3v7a6 6 0 0 0 6 6 6 6 0 0 0 6-6V3"/><line x1="4" y1="21" x2="20" y2="21"/>'),
      strike: svg('<line x1="4" y1="12" x2="20" y2="12"/><path d="M16 6C16 6 14.5 4 12 4C9.5 4 7 5.5 7 8c0 1.6.9 2.5 2.5 3.1"/><path d="M8 18s1.5 2 4 2c2.5 0 5-1.5 5-4 0-1.2-.6-2.1-1.6-2.7"/>'),
      code:   svg('<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>'),
      link:   svg('<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>'),
      clear:  svg('<path d="M4 7V4h16v3"/><path d="M9 20h6"/><path d="M12 4v16"/><line x1="3" y1="3" x2="21" y2="21"/>'),
      color:  '<span class="ft-A">A</span>',
      caret:  '<svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>',
      check:  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    };

    // Block types: shown in the "turn into" menu and the "/" menu
    const BLOCKS = [
      { id: 'text',   label: 'Text',          hint: 'Plain paragraph',             glyph: 'T',   kw: 'text paragraph plain p' },
      { id: 'h1',     label: 'Heading 1',     hint: 'Big section heading',         glyph: 'H1',  kw: 'heading h1 title large #' },
      { id: 'h2',     label: 'Heading 2',     hint: 'Medium section heading',      glyph: 'H2',  kw: 'heading h2 subtitle medium ##' },
      { id: 'h3',     label: 'Heading 3',     hint: 'Small section heading',       glyph: 'H3',  kw: 'heading h3 small ###' },
      { id: 'bullet', label: 'Bulleted list', hint: 'A simple bulleted list',      glyph: '•',   kw: 'bullet list ul unordered -' },
      { id: 'number', label: 'Numbered list', hint: 'A list with numbering',       glyph: '1.',  kw: 'number list ol ordered 1.' },
      { id: 'todo',   label: 'To-do list',    hint: 'Track tasks with checkboxes', glyph: '☑',   kw: 'todo to-do task check checkbox []' },
      { id: 'quote',  label: 'Quote',         hint: 'Capture a quote',             glyph: '❝',   kw: 'quote blockquote cite >' },
      { id: 'code',   label: 'Code block',    hint: 'Monospaced snippet',          glyph: '</>', kw: 'code pre snippet mono' },
      { id: 'divider', label: 'Divider',      hint: 'Visually separate blocks',    glyph: '—',   kw: 'divider hr line rule separator ---', slashOnly: true },
      { id: 'date',   label: 'Today’s date',  hint: 'Insert the current date',     glyph: '📅',  kw: 'date today now time', slashOnly: true },
    ];
    const LISTS = ['bullet', 'number', 'todo'];

    // ── Selection helpers ──
    const sel = () => window.getSelection();
    const editorOf = node => editors.find(e => node && e.el.contains(node)) || null;
    const elOf = n => n && (n.nodeType === 3 ? n.parentElement : n);

    function blockType(root) {
      const s = sel(); if (!s.anchorNode) return 'text';
      const el = elOf(s.anchorNode); if (!el || !root.contains(el)) return 'text';
      const li = el.closest('li');
      if (li && root.contains(li)) { const list = li.parentElement; return list.tagName === 'OL' ? 'number' : list.classList.contains('checklist') ? 'todo' : 'bullet'; }
      for (const t of ['h1', 'h2', 'h3']) if (el.closest(t)) return t;
      if (el.closest('blockquote')) return 'quote';
      if (el.closest('pre')) return 'code';
      return 'text';
    }

    function emit(ed) { try { ed.onChange(); } catch {} }

    // Text typed straight into the editor root (first line, legacy notes) is wrapped in a <div>
    // so block commands only ever touch the line the caret is on.
    const BLOCK_RE = /^(DIV|P|UL|OL|H1|H2|H3|BLOCKQUOTE|PRE|HR|TABLE)$/;
    function normalizeRoot(el) {
      const s = sel();
      const keep = s.rangeCount && el.contains(s.anchorNode)
        ? { a: s.anchorNode, ao: s.anchorOffset, f: s.focusNode, fo: s.focusOffset } : null;
      let run = null, changed = false;
      for (const n of [...el.childNodes]) {
        if (n.nodeType === 1 && BLOCK_RE.test(n.tagName)) { run = null; continue; }
        if (!run) { run = document.createElement('div'); el.insertBefore(run, n); }
        run.appendChild(n); changed = true;
      }
      if (changed && keep) {
        try { const r = document.createRange(); r.setStart(keep.a, keep.ao); r.setEnd(keep.f, keep.fo); s.removeAllRanges(); s.addRange(r); } catch {}
      }
    }

    // A block that has just been emptied needs a <br> or Chrome collapses it into the previous line.
    function keepBlockAlive(ed) {
      const n = elOf(sel().anchorNode);
      const blk = n && n.closest('div,li,h1,h2,h3,p,blockquote,pre');
      if (!blk || blk === ed.el || !ed.el.contains(blk) || blk.textContent !== '' || blk.querySelector('br')) return;
      blk.appendChild(document.createElement('br'));
      const r = document.createRange(); r.setStart(blk, 0); r.collapse(true);
      sel().removeAllRanges(); sel().addRange(r);
    }

    // Convert the block holding the caret/selection into `type`.
    function applyBlock(ed, type) {
      ed.el.focus();
      normalizeRoot(ed.el);
      keepBlockAlive(ed);
      const cur = blockType(ed.el);
      if (type === 'divider') { document.execCommand('insertHorizontalRule'); emit(ed); return; }
      if (type === 'date')    { document.execCommand('insertText', false, new Date().toLocaleDateString([], { weekday: 'short', year: 'numeric', month: 'long', day: 'numeric' })); emit(ed); return; }
      if (cur === type) type = 'text';                                     // choosing the active type toggles it off

      // Leave the current list unless we are only switching between bullet <-> to-do
      const bulletish = t => t === 'bullet' || t === 'todo';
      if (LISTS.includes(cur) && type !== cur && !(bulletish(cur) && bulletish(type))) {
        document.execCommand(cur === 'number' ? 'insertOrderedList' : 'insertUnorderedList');
      }
      if (['h1', 'h2', 'h3', 'quote', 'code'].includes(cur) && LISTS.includes(type)) document.execCommand('formatBlock', false, 'div');

      switch (type) {
        case 'text':  if (cur !== 'text' && !LISTS.includes(cur)) document.execCommand('formatBlock', false, 'div'); break;
        case 'h1': case 'h2': case 'h3': document.execCommand('formatBlock', false, type); break;
        case 'quote': document.execCommand('formatBlock', false, 'blockquote'); break;
        case 'code':  document.execCommand('formatBlock', false, 'pre'); break;
        case 'bullet': case 'todo': {
          if (!bulletish(cur)) document.execCommand('insertUnorderedList');
          const ul = elOf(sel().anchorNode)?.closest('ul');
          if (ul) ul.classList.toggle('checklist', type === 'todo');
          break;
        }
        case 'number': if (cur !== 'number') document.execCommand('insertOrderedList'); break;
      }
      emit(ed);
    }

    // ── Floating toolbar ──
    const fbtn = (cmd, icon, title, on) => `<button class="ft-btn${on ? ' on' : ''}" data-ft="${cmd}" title="${title}">${icon}</button>`;
    const COLORS = [
      ['Gray', '#9b9a97'], ['Brown', '#a1713a'], ['Orange', '#e07b1a'], ['Yellow', '#d9a406'], ['Green', '#2f9e6b'],
      ['Blue', '#2f7de1'], ['Purple', '#8e5bd9'], ['Pink', '#d6428a'], ['Red', '#e04848'],
    ];
    const HILITES = [
      ['Gray', 'rgba(155,154,151,.28)'], ['Brown', 'rgba(161,113,58,.28)'], ['Orange', 'rgba(224,123,26,.28)'], ['Yellow', 'rgba(250,204,21,.38)'], ['Green', 'rgba(47,158,107,.28)'],
      ['Blue', 'rgba(47,125,225,.26)'], ['Purple', 'rgba(142,91,217,.26)'], ['Pink', 'rgba(214,66,138,.26)'], ['Red', 'rgba(224,72,72,.26)'],
    ];

    function renderToolbar() {
      if (!active) return;
      const q = c => { try { return document.queryCommandState(c); } catch { return false; } };
      const inCode = !!elOf(sel().anchorNode)?.closest('code');
      const type = blockType(active.el);
      const cur = BLOCKS.find(b => b.id === type) || BLOCKS[0];

      if (mode === 'turn') {
        ftool.innerHTML = `<div class="ft-turn">${BLOCKS.filter(b => !b.slashOnly).map(b => `
          <button class="ft-item${b.id === type ? ' on' : ''}" data-block="${b.id}"><span class="ft-glyph">${b.glyph}</span><span>${b.label}</span>${b.id === type ? `<span class="ft-tick">${I.check}</span>` : ''}</button>`).join('')}</div>`;
      } else if (mode === 'color') {
        ftool.innerHTML = `<div class="ft-color">
          <div class="ft-color-h">Text colour</div>
          <div class="ft-swatches">${COLORS.map(([n, c]) => `<button class="ft-sw" data-fg="${c}" title="${n}"><span style="color:${c}">A</span></button>`).join('')}</div>
          <div class="ft-color-h">Highlight</div>
          <div class="ft-swatches">${HILITES.map(([n, c]) => `<button class="ft-sw ft-sw--bg" data-bg="${c}" title="${n}" style="--c:${c}"><span>A</span></button>`).join('')}</div>
        </div>`;
      } else if (mode === 'link') {
        ftool.innerHTML = `<div class="ft-link"><input type="text" id="ftLinkInput" placeholder="Paste a link and press Enter" spellcheck="false" /><button class="ft-btn" data-ft="link-apply" title="Apply">${I.check}</button></div>`;
      } else {
        ftool.innerHTML = `
          <button class="ft-turnbtn" data-ft="turn" title="Turn into">${cur.label}${I.caret}</button>
          <span class="ft-sep"></span>
          ${fbtn('bold', I.bold, 'Bold (⌘B)', q('bold'))}${fbtn('italic', I.italic, 'Italic (⌘I)', q('italic'))}${fbtn('underline', I.under, 'Underline (⌘U)', q('underline'))}${fbtn('strikeThrough', I.strike, 'Strikethrough', q('strikeThrough'))}${fbtn('code', I.code, 'Inline code', inCode)}
          <span class="ft-sep"></span>
          ${fbtn('link', I.link, 'Link', !!elOf(sel().anchorNode)?.closest('a'))}${fbtn('color', I.color, 'Colour & highlight', false)}${fbtn('clear', I.clear, 'Clear formatting', false)}`;
      }
    }

    function placeToolbar() {
      const s = sel(); if (!active || !s.rangeCount) return;
      const r = s.getRangeAt(0).getBoundingClientRect();
      if (!r.width && !r.height) return;
      ftool.classList.remove('hidden');
      const w = ftool.offsetWidth, h = ftool.offsetHeight;
      let left = r.left + r.width / 2 - w / 2;
      left = Math.max(8, Math.min(window.innerWidth - w - 8, left));
      let top = r.top - h - 10;
      if (top < 8) top = r.bottom + 10;
      ftool.style.left = left + 'px'; ftool.style.top = top + 'px';
    }

    function hideToolbar() { ftool.classList.add('hidden'); mode = 'main'; linkRange = null; }

    let raf = 0;
    function refreshToolbar() {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const s = sel();
        if (mode === 'link' && document.activeElement === $('ftLinkInput')) return;      // keep it while typing a URL
        const ed = s.rangeCount && !s.isCollapsed ? editorOf(s.anchorNode) : null;
        if (!ed || !ed.el.contains(s.focusNode) || !s.toString().trim()) { hideToolbar(); return; }
        active = ed;
        renderToolbar(); placeToolbar();
      });
    }
    document.addEventListener('selectionchange', refreshToolbar);
    document.addEventListener('scroll', () => { if (!ftool.classList.contains('hidden')) placeToolbar(); }, true);
    window.addEventListener('resize', () => { if (!ftool.classList.contains('hidden')) placeToolbar(); });

    ftool.addEventListener('mousedown', e => { if (!e.target.closest('input')) e.preventDefault(); });   // never steal the selection

    function toggleInlineCode(ed) {
      const el = elOf(sel().anchorNode)?.closest('code');
      if (el && ed.el.contains(el)) {                                        // unwrap
        const t = document.createTextNode(el.textContent); el.replaceWith(t);
        const r = document.createRange(); r.selectNodeContents(t); sel().removeAllRanges(); sel().addRange(r);
      } else {
        const txt = sel().toString();
        if (txt) document.execCommand('insertHTML', false, `<code>${esc(txt)}</code>&#8203;`);
      }
    }

    function applyLink(ed) {
      let url = ($('ftLinkInput')?.value || '').trim();
      const r = linkRange; mode = 'main';
      if (!url || !r) { renderToolbar(); return; }
      if (!/^([a-z][a-z0-9+.-]*:|\/|#)/i.test(url)) url = 'https://' + url;
      ed.el.focus(); sel().removeAllRanges(); sel().addRange(r);
      document.execCommand('createLink', false, url);
      ed.el.querySelectorAll('a[href]').forEach(a => { a.target = '_blank'; a.rel = 'noopener noreferrer'; });
      emit(ed); linkRange = null; renderToolbar(); placeToolbar();
    }

    ftool.addEventListener('click', e => {
      const ed = active; if (!ed) return;
      const item = e.target.closest('[data-block]');
      if (item) { applyBlock(ed, item.dataset.block); mode = 'main'; refreshToolbar(); return; }
      const sw = e.target.closest('[data-fg], [data-bg]');
      if (sw) {
        ed.el.focus(); document.execCommand('styleWithCSS', false, true);
        document.execCommand(sw.dataset.fg ? 'foreColor' : 'hiliteColor', false, sw.dataset.fg || sw.dataset.bg);
        emit(ed); mode = 'main'; renderToolbar(); placeToolbar(); return;
      }
      const b = e.target.closest('[data-ft]'); if (!b) return;
      const cmd = b.dataset.ft;
      ed.el.focus();
      if (cmd === 'turn')  { mode = 'turn'; renderToolbar(); placeToolbar(); return; }
      if (cmd === 'color') { mode = 'color'; renderToolbar(); placeToolbar(); return; }
      if (cmd === 'link') {
        const a = elOf(sel().anchorNode)?.closest('a');
        if (a) { document.execCommand('unlink'); emit(ed); renderToolbar(); return; }
        linkRange = sel().getRangeAt(0).cloneRange(); mode = 'link'; renderToolbar(); placeToolbar();
        setTimeout(() => $('ftLinkInput')?.focus(), 0); return;
      }
      if (cmd === 'link-apply') { applyLink(ed); return; }
      if (cmd === 'code')  toggleInlineCode(ed);
      else if (cmd === 'clear') { document.execCommand('removeFormat'); document.execCommand('unlink'); }
      else document.execCommand(cmd, false, null);
      emit(ed); renderToolbar(); placeToolbar();
    });

    ftool.addEventListener('keydown', e => {
      if (e.target.id !== 'ftLinkInput') return;
      if (e.key === 'Enter') { e.preventDefault(); applyLink(active); }
      if (e.key === 'Escape') {
        e.preventDefault(); const ed = active; mode = 'main';
        if (linkRange && ed) { ed.el.focus(); sel().removeAllRanges(); sel().addRange(linkRange); }
        linkRange = null; renderToolbar();
      }
    });

    // ── "/" menu ──
    const slashQuery = ed => {
      const s = sel(); if (!s.isCollapsed || !s.anchorNode || s.anchorNode.nodeType !== 3 || !ed.el.contains(s.anchorNode)) return null;
      if (elOf(s.anchorNode).closest('pre, code')) return null;
      const before = s.anchorNode.textContent.slice(0, s.anchorOffset);
      const m = before.match(/(^|[\s ])\/([^\s\/]{0,18})$/);
      return m ? { q: m[2].toLowerCase(), start: s.anchorOffset - m[2].length - 1, node: s.anchorNode } : null;
    };

    function renderSlash() {
      slash.innerHTML = slashItems.length
        ? '<div class="sm-head">Blocks</div>' + slashItems.map((b, i) => `
            <button class="sm-item${i === slashSel ? ' sel' : ''}" data-i="${i}"><span class="sm-glyph">${b.glyph}</span><span class="sm-text"><span class="sm-label">${b.label}</span><span class="sm-hint">${b.hint}</span></span></button>`).join('')
        : '<div class="sm-empty">No matching blocks</div>';
      slash.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
    }

    function openSlash(ed, info) {
      slashItems = BLOCKS.filter(b => !info.q || b.label.toLowerCase().includes(info.q) || b.kw.includes(info.q));
      if (!slashItems.length && info.q.length > 3) { closeSlash(); return; }
      slashSel = Math.min(slashSel, Math.max(0, slashItems.length - 1));
      renderSlash();
      slash.classList.remove('hidden'); slashOpen = true;
      const r = sel().getRangeAt(0).cloneRange(); r.collapse(true);
      const rect = r.getClientRects()[0] || elOf(sel().anchorNode).getBoundingClientRect();
      const w = slash.offsetWidth, h = slash.offsetHeight;
      let top = rect.bottom + 6;
      if (top + h > window.innerHeight - 8) top = Math.max(8, rect.top - h - 6);
      slash.style.top = top + 'px'; slash.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, rect.left)) + 'px';
    }
    function closeSlash() { slash.classList.add('hidden'); slashOpen = false; slashSel = 0; }

    function runSlash(ed, i) {
      const b = slashItems[i]; if (!b) { closeSlash(); return; }
      const info = slashQuery(ed);
      if (info) {                                                          // remove "/query"
        const r = document.createRange(); r.setStart(info.node, info.start); r.setEnd(info.node, sel().anchorOffset);
        r.deleteContents(); sel().removeAllRanges(); sel().addRange(r);
      }
      closeSlash();
      applyBlock(ed, b.id);
    }
    slash.addEventListener('mousedown', e => e.preventDefault());
    slash.addEventListener('click', e => { const it = e.target.closest('.sm-item'); if (it && active) runSlash(active, Number(it.dataset.i)); });
    slash.addEventListener('mousemove', e => { const it = e.target.closest('.sm-item'); if (it && Number(it.dataset.i) !== slashSel) { slashSel = Number(it.dataset.i); renderSlash(); } });

    // ── Markdown shortcuts ("# " -> heading, "- " -> bullets …) ──
    const MD = [['###', 'h3'], ['##', 'h2'], ['#', 'h1'], ['-', 'bullet'], ['*', 'bullet'], ['+', 'bullet'], ['1.', 'number'], ['1)', 'number'], ['[]', 'todo'], ['>', 'quote']];
    const mdMarker = text => {                                      // leading "marker + space" of a line
      for (const [m, type] of MD) {
        if (text.startsWith(m) && /^[\s\u00a0]/.test(text.slice(m.length))) return { type, len: m.length + 1 };
      }
      return null;
    };
    function markdownShortcut(ed, e) {
      if (e.inputType !== 'insertText' || !e.data) return false;
      const s = sel(); if (!s.isCollapsed || !s.anchorNode || s.anchorNode.nodeType !== 3) return false;
      const node = s.anchorNode, full = node.textContent;
      // typed: the line is exactly "marker + space"; inserted in one go: the line is exactly what was inserted
      const hit = e.data.length === 1 ? (/^[\s\u00a0]$/.test(e.data) && s.anchorOffset === full.length ? mdMarker(full) : null)
                                      : (full === e.data ? mdMarker(full) : null);
      if (!hit || (e.data.length === 1 && hit.len !== full.length)) return false;
      const parent = node.parentElement;
      const atLineStart = !node.previousSibling && (parent === ed.el || /^(DIV|P|LI|BLOCKQUOTE)$/.test(parent.tagName));
      if (!atLineStart || parent.closest('pre')) return false;
      if (hit.type === 'number' && parent.closest('ol')) return false;
      node.deleteData(0, hit.len);
      const r = document.createRange(); r.setStart(node, node.length); r.collapse(true);
      s.removeAllRanges(); s.addRange(r);
      applyBlock(ed, hit.type);
      return true;
    }

    // ── Links: bare URLs and [text](url) become real, clickable links ──
    const LINK_RE = /\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:|www\.)[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)\)|((?:https?:\/\/|www\.)[^\s<>"'`]+)/gi;
    const MD_END_RE = /\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:|www\.)[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)\)$/i;
    const normalizeUrl = u => /^www\./i.test(u) ? 'https://' + u : u;

    function trimUrl(u) {                                   // drop sentence punctuation that is not part of the address
      for (;;) {
        const c = u.slice(-1);
        if ('.,;:!?\'"'.includes(c)) u = u.slice(0, -1);
        else if (c === ')' && (u.match(/\(/g) || []).length < (u.match(/\)/g) || []).length) u = u.slice(0, -1);
        else if ((c === ']' || c === '}') && !u.includes(c === ']' ? '[' : '{')) u = u.slice(0, -1);
        else return u;
      }
    }

    function linkSegments(text) {                           // → [{ t: 'plain' } | { label, url }]
      const segs = []; let last = 0, m;
      LINK_RE.lastIndex = 0;
      while ((m = LINK_RE.exec(text))) {
        let label, url, end = m.index + m[0].length;
        if (m[1] !== undefined) { label = m[1]; url = m[2]; }
        else { url = trimUrl(m[3]); end = m.index + url.length; label = url; LINK_RE.lastIndex = end; }
        if (m.index > last) segs.push({ t: text.slice(last, m.index) });
        segs.push({ label, url });
        last = end;
      }
      if (last < text.length) segs.push({ t: text.slice(last) });
      return segs;
    }

    function makeAnchor(label, url) {
      const a = document.createElement('a');
      a.href = normalizeUrl(url); a.target = '_blank'; a.rel = 'noopener noreferrer';
      a.textContent = label;
      return a;
    }

    const anchorHtml = (label, url) => `<a href="${esc(normalizeUrl(url)).replace(/"/g, '&quot;')}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;

    // Linkify existing content (notes written before this existed, or text that arrived without formatting).
    function linkify(root) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: n => n.parentElement.closest('a, pre, code') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
      });
      const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
      for (const n of nodes) {
        const segs = linkSegments(n.data);
        if (!segs.some(x => x.url)) continue;
        const frag = document.createDocumentFragment();
        segs.forEach(x => frag.append(x.url ? makeAnchor(x.label, x.url) : x.t));
        n.replaceWith(frag);
      }
    }

    // While typing: the URL just before the caret turns into a link when you press space / Enter.
    // `trail` = characters already typed after the URL (1 for the space that was just inserted).
    function autolinkAtCaret(trail) {
      const s = sel(); if (!s.isCollapsed || !s.anchorNode || s.anchorNode.nodeType !== 3) return false;
      const node = s.anchorNode; if (elOf(node).closest('a, pre, code')) return false;
      const end = s.anchorOffset - trail; if (end <= 0) return false;
      const m = node.data.slice(0, end).match(/(?:^|[\s(])((?:https?:\/\/|www\.)[^\s<>"']+)$/i);
      if (!m) return false;
      const url = trimUrl(m[1]), start = end - m[1].length, urlEnd = start + url.length;
      if (url.length < 6) return false;
      const caretAt = s.anchorOffset;
      const r = document.createRange(); r.setStart(node, start); r.setEnd(node, urlEnd); r.deleteContents();
      const a = makeAnchor(url, url); r.insertNode(a);
      const rest = a.nextSibling;
      const c = document.createRange();
      if (rest && rest.nodeType === 3) c.setStart(rest, Math.max(0, Math.min(rest.length, caretAt - urlEnd))); else c.setStartAfter(a);
      c.collapse(true); s.removeAllRanges(); s.addRange(c);
      return true;
    }

    // Typing the closing ")" of [text](url) turns it into a link showing just "text".
    function mdLinkAtCaret() {
      const s = sel(); if (!s.isCollapsed || !s.anchorNode || s.anchorNode.nodeType !== 3) return false;
      const node = s.anchorNode; if (elOf(node).closest('a, pre, code')) return false;
      const m = node.data.slice(0, s.anchorOffset).match(MD_END_RE); if (!m) return false;
      const r = document.createRange(); r.setStart(node, s.anchorOffset - m[0].length); r.setEnd(node, s.anchorOffset); r.deleteContents();
      const a = makeAnchor(m[1], m[2]); r.insertNode(a);
      const z = document.createTextNode('\u200b'); a.after(z);           // so typing carries on outside the link
      const c = document.createRange(); c.setStart(z, 1); c.collapse(true); s.removeAllRanges(); s.addRange(c);
      return true;
    }

    // Paste = plain text, but links stay links; a URL pasted over selected text links that text.
    function pasteHandler(ed, e) {
      e.preventDefault();
      const text = (e.clipboardData || window.clipboardData).getData('text/plain');
      if (!text) return;
      const s = sel();
      if (!s.isCollapsed && /^(https?:\/\/|www\.)\S+$/i.test(text.trim())) {
        document.execCommand('createLink', false, normalizeUrl(text.trim()));
        ed.el.querySelectorAll('a[href]').forEach(a => { a.target = '_blank'; a.rel = 'noopener noreferrer'; });
        emit(ed); return;
      }
      if (elOf(s.anchorNode)?.closest('pre, code')) { document.execCommand('insertText', false, text); return; }
      const lines = text.replace(/\r\n?/g, '\n').split('\n');
      let html = lines.map((l, i) => {
        const h = linkSegments(l).map(x => x.url ? anchorHtml(x.label, x.url) : esc(x.t)).join('');
        return i === 0 ? h : `<div>${h || '<br>'}</div>`;
      }).join('');
      if (html.endsWith('</a>')) html += '&#8203;';                       // keep typing outside the link
      if (lines.length === 1 && !/<a /.test(html)) { document.execCommand('insertText', false, text); return; }
      document.execCommand('insertHTML', false, html);
      emit(ed);
    }

    // ── Wire an editor in ──
    function attach(el, onChange) {
      const ed = { el, onChange };
      editors.push(ed);

      el.addEventListener('input', e => {
        if (markdownShortcut(ed, e)) { closeSlash(); return; }
        if (e.inputType === 'insertText' && e.data) {
          if (/[\s\u00a0]$/.test(e.data) && autolinkAtCaret(1)) onChange();
          else if (e.data.endsWith(')') && mdLinkAtCaret()) onChange();
        }
        const info = slashQuery(ed);
        if (info) { active = ed; openSlash(ed, info); } else if (slashOpen) closeSlash();
      });

      el.addEventListener('focus', () => normalizeRoot(el));
      el.addEventListener('keydown', e => {
        if (!e.metaKey && !e.ctrlKey) normalizeRoot(el);
        if (slashOpen) {
          const n = Math.max(1, slashItems.length);
          if (e.key === 'ArrowDown') { e.preventDefault(); slashSel = (slashSel + 1) % n; renderSlash(); return; }
          if (e.key === 'ArrowUp')   { e.preventDefault(); slashSel = (slashSel - 1 + n) % n; renderSlash(); return; }
          if ((e.key === 'Enter' || e.key === 'Tab') && slashItems.length) { e.preventDefault(); active = ed; runSlash(ed, slashSel); return; }
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSlash(); return; }
        }
        if (e.key === 'Enter' && !slashOpen && autolinkAtCaret(0)) onChange();
        if (e.key === 'Enter' && !e.shiftKey && sel().isCollapsed) {
          const blk = elOf(sel().anchorNode)?.closest('blockquote, pre');
          if (blk && el.contains(blk)) {
            if (blk.tagName === 'BLOCKQUOTE' && blk.textContent.replace(/\u200b/g, '') === '') { e.preventDefault(); applyBlock(ed, 'text'); return; }
            if (blk.tagName === 'PRE') {
              e.preventDefault();
              const r = document.createRange(); r.selectNodeContents(blk); r.setStart(sel().anchorNode, sel().anchorOffset);
              const atEnd = r.toString() === '';
              if (atEnd && /\n$/.test(blk.textContent)) { document.execCommand('delete'); applyBlock(ed, 'text'); }
              else document.execCommand('insertText', false, '\n');
              onChange();
              return;
            }
          }
        }
        // Enter on a finished to-do starts the next one unchecked
        if (e.key === 'Enter') {
          const li = elOf(sel().anchorNode)?.closest('li.done');
          if (li) setTimeout(() => { const nx = elOf(sel().anchorNode)?.closest('li'); if (nx && nx !== li) nx.classList.remove('done'); }, 0);
        }
        // Backspace at the very start of a heading/quote/code block turns it back into text
        if (e.key === 'Backspace' && sel().isCollapsed) {
          const blk = elOf(sel().anchorNode)?.closest('h1,h2,h3,blockquote,pre');
          if (blk && el.contains(blk)) {
            const r = document.createRange(); r.selectNodeContents(blk); r.setEnd(sel().anchorNode, sel().anchorOffset);
            if (r.toString() === '') { e.preventDefault(); applyBlock(ed, 'text'); }
          }
        }
        // Tab / Shift+Tab indent lists
        if (e.key === 'Tab' && elOf(sel().anchorNode)?.closest('li')) {
          e.preventDefault(); document.execCommand(e.shiftKey ? 'outdent' : 'indent'); onChange();
        }
      });

      // Tick / untick a to-do by clicking its box; ⌘/Ctrl-click opens a link
      el.addEventListener('click', e => {
        const li = e.target.closest ? e.target.closest('ul.checklist > li') : null;
        if (li && e.target === li && e.offsetX < 28) { li.classList.toggle('done'); onChange(); }
        const a = e.target.closest ? e.target.closest('a[href]') : null;
        if (a && el.contains(a) && sel().isCollapsed) { e.preventDefault(); window.open(a.href, '_blank', 'noopener'); }
      });
      el.addEventListener('paste', e => pasteHandler(ed, e));

      el.addEventListener('blur', () => setTimeout(() => { if (!slash.contains(document.activeElement)) closeSlash(); }, 120));
    }

    document.addEventListener('mousedown', e => {
      if (slashOpen && !slash.contains(e.target)) closeSlash();
    });

    return { attach, linkify };
  })();

  rich.attach(noteContent, () => scheduleSave());
  rich.attach(tpContent, () => tpSchedule());

  // ═══════════════════════════════════════════
  // DRAG & DROP — notes and folders move by dropping them on any folder:
  // a tile, a list row, a sidebar tree row, a breadcrumb segment, or the open listing itself.
  // ═══════════════════════════════════════════
  const NOTE_DRAG_SEL = '.note-card[data-id], .note-item[data-id], .file-list-row[data-id], .tree-note[data-id]';
  const FOLDER_DRAG_SEL = '.folder-icon-tile[data-folder-id], .file-list-row[data-folder-id], .tree-row[data-folder-id]';
  let hotEl = null, springTimer = null;

  function setHot(el) {
    if (hotEl === el) return;
    if (hotEl) hotEl.classList.remove('drop-hot');
    hotEl = el;
    if (el) el.classList.add('drop-hot');
  }

  // Would dropping the current drag on this target actually change anything (and be legal)?
  function canDropOn(dropId) {
    if (!drag) return false;
    const target = dropId === 'root' ? null : dropId;
    if (target && !folderById(target)) return false;
    if (drag.kind === 'notes') return drag.ids.some(id => (getNote(id)?.folderId || null) !== target);
    const id = drag.ids[0], f = folderById(id);
    if (!f || (f.parentId || null) === target) return false;
    return !target || !descendantFolderIds(id).has(target);
  }

  document.addEventListener('dragstart', e => {
    const el = e.target.closest?.(NOTE_DRAG_SEL + ', ' + FOLDER_DRAG_SEL);
    if (!el || el.closest('.note-item--confirm')) return;
    if (e.target.tagName === 'INPUT') { e.preventDefault(); return; }
    if (el.matches(FOLDER_DRAG_SEL) && el.dataset.folderId) {
      drag = { kind: 'folder', ids: [el.dataset.folderId] };
    } else {
      const id = el.dataset.id;
      drag = { kind: 'notes', ids: bulkMode && selectedNoteIds.has(id) ? [...selectedNoteIds] : [id] };
    }
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', `${drag.kind}:${drag.ids.join(',')}`);
    el.classList.add('dragging');
    document.body.classList.add('is-dragging');
  });

  document.addEventListener('dragend', () => {
    drag = null; clearTimeout(springTimer);
    setHot(null);
    document.body.classList.remove('is-dragging');
    document.querySelectorAll('.dragging').forEach(el => el.classList.remove('dragging'));
  });

  document.addEventListener('dragover', e => {
    if (!drag) return;
    const t = e.target.closest?.('[data-drop]');
    if (!t || !canDropOn(t.dataset.drop)) { setHot(null); return; }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    // Hover the whole listing only when nothing more specific is under the cursor
    setHot(t);
    // Spring-loaded folders: hover a collapsed tree folder to open it
    const row = t.closest('.tree-row[data-folder-id]');
    clearTimeout(springTimer);
    if (row && !expanded.has(row.dataset.folderId) && (curStats.get(row.dataset.folderId)?.subs)) {
      springTimer = setTimeout(() => { expanded.add(row.dataset.folderId); persistExpanded(); renderFolderTree(); }, 700);
    }
  });

  document.addEventListener('drop', e => {
    if (!drag) return;
    const t = e.target.closest?.('[data-drop]');
    if (!t || !canDropOn(t.dataset.drop)) return;
    e.preventDefault();
    const target = t.dataset.drop === 'root' ? null : t.dataset.drop;
    const d = drag;
    drag = null; clearTimeout(springTimer); setHot(null);
    document.body.classList.remove('is-dragging');
    if (d.kind === 'notes') moveNotesTo(d.ids, target); else moveFolderTo(d.ids[0], target);
  });

  // Right-click any folder (tile, row, tree) for its menu
  document.addEventListener('contextmenu', e => {
    const el = e.target.closest?.('[data-folder-id]');
    if (!el || el.closest('.folder-ctx-menu')) return;
    e.preventDefault();
    folderCtxMenu.show(el, el.dataset.folderId);
  });

  // ═══════════════════════════════════════════
  // COMMAND PALETTE (⌘K) — search every note and folder in the vault
  // ═══════════════════════════════════════════
  const palette = (() => {
    const overlay = $('paletteOverlay'), input = $('paletteInput'), list = $('paletteResults');
    let items = [], sel = 0;

    const isOpen = () => !overlay.classList.contains('hidden');
    function open() {
      overlay.classList.remove('hidden');
      input.value = '';
      build(); input.focus();
    }
    function close() { overlay.classList.add('hidden'); }
    function toggle() { isOpen() ? close() : open(); }

    function mark(text, tokens) {
      if (!tokens.length) return esc(text);
      const re = new RegExp('(' + tokens.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'ig');
      return text.split(re).map((part, i) => i % 2 ? `<mark>${esc(part)}</mark>` : esc(part)).join('');
    }

    function snippet(text, tokens) {
      const low = text.toLowerCase();
      let at = -1;
      for (const t of tokens) { const i = low.indexOf(t); if (i !== -1 && (at === -1 || i < at)) at = i; }
      if (at === -1) return '';
      const start = Math.max(0, at - 36);
      return (start ? '…' : '') + text.slice(start, at + 90).replace(/\s+/g, ' ') + '…';
    }

    function build() {
      const q = input.value.trim().toLowerCase();
      const tokens = q.split(/\s+/).filter(Boolean);
      const here = isFolderView(currentView) ? folderById(currentView) : null;
      items = [];

      if (!tokens.length) {
        items.push({ type: 'action', label: here ? `New note in “${here.name}”` : 'New note', run: () => createNote(), icon: 'plus' });
        items.push({ type: 'action', label: here ? `New folder in “${here.name}”` : 'New folder', run: () => startNewFolder(here ? here.id : null), icon: 'folder-plus' });
        sortNotesByUpdated(liveNotes()).slice(0, 7).forEach(n => items.push({ type: 'note', note: n, section: items.some(i => i.section) ? undefined : 'Recent' }));
        if (items.length > 2) items[2].section = 'Recent';
        folders.filter(f => f.pinned).forEach((f, i) => items.push({ type: 'folder', folder: f, section: i ? undefined : 'Pinned folders' }));
      } else {
        const scored = [];
        folders.forEach(f => {
          const name = f.name.toLowerCase(), path = getFolderPath(f.id).toLowerCase();
          if (!tokens.every(t => path.includes(t))) return;
          scored.push({ type: 'folder', folder: f, score: name === q ? 130 : name.startsWith(q) ? 105 : name.includes(q) ? 85 : 45 });   // folders are the backbone — they outrank equal note hits
        });
        notes.filter(n => !n.trashed).forEach(n => {
          const title = (n.title || 'Untitled').toLowerCase(), path = folderLabel(n.folderId).toLowerCase(), body = plainText(n).toLowerCase();
          if (!tokens.every(t => title.includes(t) || path.includes(t) || body.includes(t))) return;
          let score = title.startsWith(q) ? 100 : title.includes(q) ? 80 : tokens.every(t => title.includes(t)) ? 60 : tokens.some(t => path.includes(t)) ? 35 : 15;
          if (n.archived) score -= 10;
          scored.push({ type: 'note', note: n, score, text: plainText(n) });
        });
        scored.sort((a, b) => b.score - a.score || (a.note && b.note ? new Date(b.note.updatedAt) - new Date(a.note.updatedAt) : 0));
        items = scored.slice(0, 40);
      }
      sel = items.findIndex(i => i.type !== 'action');
      if (sel === -1 || tokens.length) sel = 0;
      render(tokens);
    }

    const ICO = {
      note:   ICO_NOTE_ROW,
      folder: `<svg width="15" height="14" viewBox="0 0 64 54" fill="currentColor"><path d="M0 12C0 8.7 2.7 6 6 6h18l4 6h30c3.3 0 6 2.7 6 6v30c0 3.3-2.7 6-6 6H6C2.7 54 0 51.3 0 48V12z"/></svg>`,
      plus:   `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`,
      'folder-plus': `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/></svg>`,
    };

    function render(tokens = []) {
      if (!items.length) { list.innerHTML = `<div class="palette-empty">No notes or folders match “${esc(input.value.trim())}”.</div>`; return; }
      list.innerHTML = items.map((it, i) => {
        const head = it.section ? `<div class="palette-section">${it.section}</div>` : '';
        let body;
        if (it.type === 'action') {
          body = `<span class="pi-ico pi-ico--action">${ICO[it.icon]}</span><span class="pi-main"><span class="pi-title">${esc(it.label)}</span></span>`;
        } else if (it.type === 'folder') {
          const st = curStats.get(it.folder.id);
          body = `<span class="pi-ico pi-ico--folder">${ICO.folder}</span><span class="pi-main"><span class="pi-title">${mark(it.folder.name, tokens)}</span><span class="pi-sub">${esc(getFolderPath(it.folder.id))}</span></span><span class="pi-meta">${st ? st.notes + ' notes' : ''}</span>`;
        } else {
          const n = it.note, snip = tokens.length ? snippet(it.text || '', tokens) : '';
          const titleHit = tokens.some(t => (n.title || '').toLowerCase().includes(t));
          body = `<span class="pi-ico pi-ico--note">${ICO.note}</span><span class="pi-main"><span class="pi-title">${mark(n.title || 'Untitled', tokens)}${n.archived ? ' <em>archived</em>' : ''}</span><span class="pi-sub">${snip && !titleHit ? mark(snip, tokens) : esc(folderLabel(n.folderId))}</span></span><span class="pi-meta">${snip && !titleHit ? esc(folderLabel(n.folderId)) : fmt(n.updatedAt)}</span>`;
        }
        return `${head}<div class="palette-item${i === sel ? ' sel' : ''}" data-i="${i}">${body}</div>`;
      }).join('');
      const el = list.querySelector('.palette-item.sel'); if (el) el.scrollIntoView({ block: 'nearest' });
    }

    function activate(i) {
      const it = items[i]; if (!it) return;
      close();
      if (it.type === 'note') {
        if (it.note.trashed) goTo('trash'); else if (it.note.task && !it.note.archived) openTasks(it.note.id); else openNote(it.note.id);
      } else if (it.type === 'folder') goTo(it.folder.id);
      else it.run();
    }

    input.addEventListener('input', build);
    input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); render(input.value.trim().toLowerCase().split(/\s+/).filter(Boolean)); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); render(input.value.trim().toLowerCase().split(/\s+/).filter(Boolean)); }
      else if (e.key === 'Enter') { e.preventDefault(); activate(sel); }
    });
    list.addEventListener('mousemove', e => {
      const el = e.target.closest('.palette-item'); if (!el) return;
      const i = Number(el.dataset.i);
      if (i !== sel) { list.querySelector('.palette-item.sel')?.classList.remove('sel'); sel = i; el.classList.add('sel'); }
    });
    list.addEventListener('click', e => { const el = e.target.closest('.palette-item'); if (el) activate(Number(el.dataset.i)); });
    overlay.addEventListener('mousedown', e => { if (e.target === overlay) close(); });

    return { open, close, toggle, isOpen };
  })();

  init();
})();
