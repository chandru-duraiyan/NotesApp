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
  const formatBar          = $('formatBar');
  const folderTree         = $('folderTree');
  const recentList         = $('recentList');
  const displayNameInput   = $('displayNameInput');
  const tagManager         = $('tagManager');
  const btnSelect          = $('btnSelect');

  // ── API ──────────────────────────────────────
  const api = {
    getAll: ()      => fetch('/api/notes').then(r => r.json()),
    create: data    => fetch('/api/notes',       { method:'POST',   headers:{'Content-Type':'application/json'}, body:JSON.stringify(data) }).then(r=>r.json()),
    update: (id, d) => fetch(`/api/notes/${id}`, { method:'PUT',    headers:{'Content-Type':'application/json'}, body:JSON.stringify(d)    }).then(r=>r.json()),
    remove: id      => fetch(`/api/notes/${id}`, { method:'DELETE' }).then(r=>r.json()),
  };
  const foldersApi = {
    getAll: ()      => fetch('/api/folders').then(r => r.json()),
    create: data    => fetch('/api/folders',       { method:'POST',   headers:{'Content-Type':'application/json'}, body:JSON.stringify(data) }).then(r=>r.json()),
    update: (id, d) => fetch(`/api/folders/${id}`, { method:'PUT',    headers:{'Content-Type':'application/json'}, body:JSON.stringify(d)    }).then(r=>r.json()),
    remove: id      => fetch(`/api/folders/${id}`, { method:'DELETE' }).then(r=>r.json()),
  };
  const tagsApi = {
    getAll: ()      => fetch('/api/tags').then(r => r.json()),
    create: data    => fetch('/api/tags',       { method:'POST',   headers:{'Content-Type':'application/json'}, body:JSON.stringify(data) }).then(r=>r.json()),
    update: (id, d) => fetch(`/api/tags/${id}`, { method:'PUT',    headers:{'Content-Type':'application/json'}, body:JSON.stringify(d)    }).then(r=>r.json()),
    remove: id      => fetch(`/api/tags/${id}`, { method:'DELETE' }).then(r=>r.json()),
  };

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
    const parts = [];
    let cur = folders.find(f => f.id === folderId);
    while (cur) { parts.unshift(cur.name); cur = folders.find(f => f.id === cur.parentId); }
    return parts.join(' / ');
  }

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
    syncFormatButtons();
    scheduleSave();
  }

  function syncFormatButtons() {
    document.querySelectorAll('.fmt-btn').forEach(btn => {
      const cmd = btn.dataset.cmd;
      if (QUERYABLE.includes(cmd)) {
        btn.classList.toggle('active', document.queryCommandState(cmd));
      }
    });
  }

  // Update format button state on selection change
  document.addEventListener('selectionchange', () => {
    if (document.activeElement === noteContent) syncFormatButtons();
  });

  // Format bar click
  formatBar.addEventListener('mousedown', e => {
    const btn = e.target.closest('.fmt-btn');
    if (!btn) return;
    e.preventDefault(); // prevent losing selection
    execFmt(btn.dataset.cmd);
  });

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

  function folderItemRowHtml(f) {
    const noteCount = notes.filter(n => n.folderId === f.id && !n.archived && !n.trashed).length;
    const subCount  = folders.filter(c => c.parentId === f.id).length;

    if (homeViewMode === 'card') {
      const meta = [
        noteCount + ` note${noteCount !== 1 ? 's' : ''}`,
        subCount ? `${subCount} folder${subCount !== 1 ? 's' : ''}` : '',
      ].filter(Boolean).join(' · ');
      const nameHtml = pendingRenameId === f.id
        ? `<input class="folder-rename-main" data-id="${f.id}" value="${esc(f.name)}" />`
        : `<span class="fit-name">${esc(f.name)}</span>`;
      return `
        <div class="folder-icon-tile${currentView === f.id ? ' active' : ''}" data-folder-id="${f.id}">
          <div class="fit-icon">${ICO_FOLDER_TILE}</div>
          ${nameHtml}
          <span class="fit-meta">${meta}</span>
          ${f.pinned ? `<span class="fit-pin"></span>` : ''}
          <button class="fir-opts" data-id="${f.id}" title="Folder options">${ICO_OPTS_SVG}</button>
        </div>`;
    }

    // List mode
    const metaStr = [
      noteCount + ` note${noteCount !== 1 ? 's' : ''}`,
      subCount ? `${subCount} folder${subCount !== 1 ? 's' : ''}` : '',
    ].filter(Boolean).join(' · ');
    const nameHtml = pendingRenameId === f.id
      ? `<input class="folder-rename-main" data-id="${f.id}" value="${esc(f.name)}" />`
      : `<span class="flr-name">${esc(f.name)}</span>`;
    return `
      <div class="file-list-row${currentView === f.id ? ' active' : ''}" data-folder-id="${f.id}">
        <div class="flr-name-cell">
          <span class="flr-ico flr-ico--folder">${ICO_FOLDER_ROW}</span>
          ${nameHtml}
          ${f.pinned ? `<span class="flr-pin-dot"></span>` : ''}
        </div>
        <span class="flr-date">${fmt(f.updatedAt || f.createdAt || '')}</span>
        <span class="flr-count">${metaStr}</span>
        <span class="flr-kind">Folder</span>
        <div class="flr-actions">
          <button class="fir-opts" data-id="${f.id}" title="Folder options">${ICO_OPTS_SVG}</button>
        </div>
      </div>`;
  }

  function renderFolderTree() {
    const pinned = folders.filter(f => f.pinned);
    folderTree.innerHTML = pinned.length
      ? pinned.map(f => {
          const count = notes.filter(n => n.folderId === f.id && !n.archived && !n.trashed).length;
          return `<div class="folder-row${currentView === f.id ? ' active' : ''}" data-id="${f.id}" style="padding-left:8px">
            ${ICO_FOLDER_SVG}
            <span class="folder-name">${esc(f.name)}</span>
            <span class="folder-count">${count || ''}</span>
          </div>`;
        }).join('')
      : `<div class="folder-empty-hint">No pinned folders</div>`;
  }

  function renderRecentList() {
    const recent = notes.filter(n => !n.archived && !n.trashed).slice(0, 8);
    recentList.innerHTML = recent.length
      ? recent.map(n => `
          <button class="recent-item${n.id === activeId ? ' active' : ''}" data-id="${n.id}">
            <span class="recent-item-title">${esc(n.title || 'Untitled')}</span>
          </button>`).join('')
      : `<div class="recent-empty">No notes yet</div>`;
  }

  function renderSidebar() {
    renderSidebarCounts();
    renderFolderTree();
    renderRecentList();
    document.querySelectorAll('.qnav-item[data-quick]').forEach(el =>
      el.classList.toggle('active', el.dataset.quick === currentView));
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
      const parts = [];
      let cur = folders.find(f => f.id === currentView);
      while (cur) { parts.unshift(cur); cur = folders.find(f => f.id === cur.parentId); }
      homeContext.innerHTML = `<nav class="breadcrumb">
        <span class="bc-link" data-view="home">Home</span>
        ${parts.map((f, i) => `
          <span class="bc-sep">/</span>
          ${i < parts.length - 1
            ? `<span class="bc-link" data-view="${f.id}">${esc(f.name)}</span>`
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
    document.querySelectorAll('.view-toggle-btn').forEach(b =>
      b.classList.toggle('active', b.dataset.vmode === homeViewMode));
  }

  function getBaseList() {
    if (currentView === 'home')    return notes.filter(n => !n.folderId && !n.archived && !n.trashed);
    if (currentView === 'starred') return notes.filter(n => n.starred && !n.archived && !n.trashed);
    if (currentView === 'archive') return notes.filter(n => n.archived && !n.trashed);
    if (currentView === 'trash')   return notes.filter(n => n.trashed);
    return notes.filter(n => n.folderId === currentView && !n.archived && !n.trashed);
  }

  function getFilteredHomeList() {
    let list = getBaseList();
    if (homeQuery) {
      const q = homeQuery.toLowerCase();
      list = list.filter(n => n.title.toLowerCase().includes(q) || stripHtml(n.content).toLowerCase().includes(q));
    }
    return list;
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
      <div class="note-card${bulkClass}" data-id="${n.id}" style="${color ? `--card-accent:${color}` : ''}">
        ${cbHtml}
        <div class="note-card-top">
          <h4 class="note-card-title">${esc(n.title || 'Untitled')}</h4>
          ${starBtn}
        </div>
        <p class="note-card-preview">${preview}</p>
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
        <div class="file-list-row${bulkClass}" data-id="${n.id}" style="${color ? `--card-accent:${color}` : ''}">
          <div class="flr-name-cell">
            ${cbHtml}
            <span class="flr-ico flr-ico--note">${ICO_NOTE_ROW}</span>
            <span class="flr-name">${esc(n.title || 'Untitled')}</span>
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
      <div class="note-item${bulkClass}" data-id="${n.id}" style="${color ? `--card-accent:${color}` : ''}">
        ${cbHtml}
        <div class="note-item-main">
          <span class="note-item-title">${esc(n.title || 'Untitled')}</span>
          <span class="note-item-preview">${esc(preview)}</span>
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
    updateHomeHeader();

    const isHome   = currentView === 'home';
    const isFolder = isFolderView(currentView);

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
    const visibleFolders = folders.filter(f => (f.parentId || null) === parentId);
    const sortedFolders  = [...visibleFolders.filter(f => f.pinned), ...visibleFolders.filter(f => !f.pinned)];
    const noteList       = getFilteredHomeList();

    const hasPendingFolder = pendingNewFolder && (pendingNewFolder.parentId || null) === parentId;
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
        if (isFolder) {
          const noteLabel = 'Notes in this folder';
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
          const noteLabel = isFolder ? 'Notes in this folder' : 'Notes';
          html += `<div class="home-section-head">
            <span class="home-section-title">${noteLabel}</span>
            <span class="home-section-count">${noteList.length}</span>
          </div>`;
        }
        if (isFolder) {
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
      const emptySub   = homeQuery ? 'Try a different search'
        : (isFolder ? 'This folder is empty.' : 'Create a folder or note to get started.');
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
  // OPEN / CLOSE NOTE
  // ═══════════════════════════════════════════
  function openNote(id) {
    const note = getNote(id);
    if (!note) return;
    activeId = id;

    notesHome.classList.add('hidden');
    editor.classList.remove('hidden');

    noteTitle.value      = note.title === 'Untitled' ? '' : note.title;
    noteContent.innerHTML = note.content || '';

    saveStatus.textContent = '';
    saveStatus.className   = 'save-badge';
    btnEditorStar.classList.toggle('active', !!note.starred);

    updateFooter(note);
    renderSidebar();
    syncFormatButtons();

    setTimeout(() => {
      if (!note.content) {
        noteContent.focus();
      } else {
        noteContent.focus();
        const range = document.createRange();
        range.selectNodeContents(noteContent);
        range.collapse(false);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }, 30);
  }

  function closeEditor() {
    activeId = null;
    editor.classList.add('hidden');
    notesHome.classList.remove('hidden');
    renderHome();
    renderSidebar();
  }

  function updateFooter(note) {
    if (!note) return;
    const plain = stripHtml(note.content);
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
    const note = await api.create({ title: 'Untitled', content: '', tag, folderId });
    notes.unshift(note);
    openNote(note.id);
  }

  // ═══════════════════════════════════════════
  // AUTO-SAVE
  // ═══════════════════════════════════════════
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveStatus.textContent = 'Saving…';
    saveStatus.className   = 'save-badge';
    saveTimer = setTimeout(saveActive, 700);
  }

  async function saveActive() {
    if (!activeId) return;
    const note = getNote(activeId);
    if (!note) return;

    const title   = noteTitle.value.trim() || 'Untitled';
    const content = noteContent.innerHTML;          // save HTML
    const updated = await api.update(activeId, { title, content });

    const idx = notes.findIndex(n => n.id === activeId);
    if (idx !== -1) notes[idx] = { ...notes[idx], ...updated };
    notes.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));

    saveStatus.textContent = 'Saved';
    saveStatus.className   = 'save-badge saved';
    setTimeout(() => { saveStatus.textContent = ''; saveStatus.className = 'save-badge'; }, 2000);

    updateFooter(getNote(activeId));
    renderSidebar();
  }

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

  async function setNoteFolder(id, folderId) {
    const note = getNote(id); if (!note) return;
    note.folderId = folderId || null;
    await api.update(id, { folderId: note.folderId });
    refreshAll();
  }

  async function toggleFolderPin(id, pinned) {
    const f = folders.find(f => f.id === id); if (!f) return;
    f.pinned = pinned;
    await foldersApi.update(id, { pinned });
    renderFolderTree();
    renderHome();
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

  async function bulkMoveToFolder(folderId) {
    const ids = [...selectedNoteIds];
    await Promise.all(ids.map(id => {
      const n = getNote(id); if (!n) return;
      n.folderId = folderId || null;
      return api.update(id, { folderId: n.folderId });
    }));
    exitBulkMode(); refreshAll();
  }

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
  // FOLDER CONTEXT MENU
  // ═══════════════════════════════════════════
  const folderCtxMenu = (() => {
    const el = document.createElement('div');
    el.className = 'folder-ctx-menu';
    el.style.display = 'none';
    document.body.appendChild(el);
    let cfId = null;

    const icoSub    = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/></svg>`;
    const icoPencil = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>`;
    const icoPin    = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24z"/></svg>`;
    const icoTrash  = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`;

    document.addEventListener('mousedown', ev => {
      if (!el.contains(ev.target) && !ev.target.closest('.fir-opts')) hide();
    });

    function show(anchor, folderId) {
      cfId = folderId;
      const f = folders.find(f => f.id === folderId);
      if (!f) return;
      el.innerHTML = `
        <button class="fctx-item" data-act="new-sub">${icoSub} New subfolder</button>
        <button class="fctx-item" data-act="rename">${icoPencil} Rename</button>
        <button class="fctx-item" data-act="pin">${icoPin} ${f.pinned ? 'Unpin' : 'Pin'}</button>
        <div class="fctx-sep"></div>
        <button class="fctx-item fctx-item--danger" data-act="delete">${icoTrash} Delete</button>`;
      positionFloat(el, anchor);
    }

    el.addEventListener('click', ev => {
      const btn = ev.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      const f = folders.find(f => f.id === cfId);
      hide();
      if (!f) return;
      if (act === 'new-sub') {
        currentView = f.id;
        pendingNewFolder = { parentId: f.id };
        renderSidebar(); renderHome();
        setTimeout(() => {
          const inp = homeSections.querySelector('.folder-new-input-main');
          if (inp) inp.focus();
        }, 30);
      } else if (act === 'rename') {
        pendingRenameId = f.id;
        const parentView = f.parentId || 'home';
        if (currentView !== parentView && currentView !== f.id) {
          currentView = parentView;
          renderSidebar();
        }
        renderHome();
      } else if (act === 'pin') {
        toggleFolderPin(f.id, !f.pinned);
      } else if (act === 'delete') {
        deleteFolderId = f.id;
        deleteModalTitle.textContent = 'Delete this folder?';
        deleteModalBody.textContent  = 'Notes inside will be unfiled, not deleted.';
        deleteModal.classList.remove('hidden');
      }
    });

    function hide() { el.style.display = 'none'; cfId = null; }
    return { show, hide };
  })();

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
    [notes, folders, tags] = await Promise.all([api.getAll(), foldersApi.getAll(), tagsApi.getAll()]);
    renderSidebar();
    renderHome();
    renderTagManager();
  }

  // ═══════════════════════════════════════════
  // EVENT LISTENERS
  // ═══════════════════════════════════════════
  $('btnNew').addEventListener('click', () => createNote());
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
  noteTitle.addEventListener('input', scheduleSave);

  // Content autosave (contenteditable fires 'input')
  noteContent.addEventListener('input', scheduleSave);

  // Paste as plain text into content area
  noteContent.addEventListener('paste', e => {
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData).getData('text/plain');
    document.execCommand('insertText', false, text);
  });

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
    await foldersApi.remove(id);
    // Remove folder and all its descendants from local state
    function getDescendantIds(fid) {
      const ids = [fid];
      folders.filter(f => f.parentId === fid).forEach(c => ids.push(...getDescendantIds(c.id)));
      return ids;
    }
    const removed = new Set(getDescendantIds(id));
    folders = folders.filter(f => !removed.has(f.id));
    notes.forEach(n => { if (removed.has(n.folderId)) n.folderId = null; });
    if (removed.has(currentView)) currentView = 'home';
    closeDeleteModal();
    refreshAll();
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
        if (bulkMode) exitBulkMode();
        currentView = folderEl.dataset.folderId;
        homeQuery = ''; homeSearchInput.value = ''; homeSearchClear.classList.add('hidden');
        renderSidebar(); renderHome();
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
    if (bulkMode) exitBulkMode();
    currentView = item.dataset.quick;
    homeQuery = ''; homeSearchInput.value = ''; homeSearchClear.classList.add('hidden');
    renderSidebar(); renderHome();
  });

  // Pinned folder sidebar: click to navigate
  folderTree.addEventListener('click', e => {
    const row = e.target.closest('.folder-row');
    if (!row) return;
    if (bulkMode) exitBulkMode();
    currentView = row.dataset.id;
    homeQuery = ''; homeSearchInput.value = ''; homeSearchClear.classList.add('hidden');
    renderSidebar(); renderHome();
  });

  // New folder button on main page
  $('btnNewFolderMain').addEventListener('click', () => {
    if (pendingNewFolder) return;
    const parentId = isFolderView(currentView) ? currentView : null;
    pendingNewFolder = { parentId };
    renderHome();
    setTimeout(() => {
      const inp = homeSections.querySelector('.folder-new-input-main');
      if (inp) inp.focus();
    }, 30);
  });

  // Breadcrumb navigation
  homeContext.addEventListener('click', e => {
    const link = e.target.closest('.bc-link[data-view]');
    if (!link) return;
    currentView = link.dataset.view;
    homeQuery = ''; homeSearchInput.value = ''; homeSearchClear.classList.add('hidden');
    renderSidebar(); renderHome();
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

    // ⌘N → new note
    if (mod && e.key === 'n') { e.preventDefault(); createNote(); return; }
    // ⌘, → settings
    if (mod && e.key === ',') {
      e.preventDefault();
      settingsPanel.classList.contains('hidden') ? openSettings() : closeSettings();
      return;
    }
    // Escape
    if (e.key === 'Escape') {
      if (bulkMode)                                         { exitBulkMode(); renderHome(); }
      else if (!deleteModal.classList.contains('hidden'))   closeDeleteModal();
      else if (!settingsPanel.classList.contains('hidden')) closeSettings();
      else { nmenu.hide(); notifPanel.hide(); }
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

  function switchView(view) {
    if (bulkMode) exitBulkMode();
    activeView = view;
    const isNotes = view === 'notes';

    $('notesSection').classList.toggle('hidden', !isNotes);
    $('tasksSidebarSection').classList.toggle('hidden', isNotes);
    $('notesArea').classList.toggle('hidden', !isNotes);
    $('tasksView').classList.toggle('hidden', isNotes);

    document.querySelectorAll('.snav-btn').forEach(b =>
      b.classList.toggle('active', b.dataset.view === view));

    if (!isNotes) {
      loadTasks();
    }
  }

  $('sidebarNav').addEventListener('click', e => {
    const btn = e.target.closest('.snav-btn');
    if (btn) switchView(btn.dataset.view);
  });

  function goHome() {
    if (bulkMode) exitBulkMode();
    currentView = 'home';
    homeQuery = '';
    homeSearchInput.value = '';
    homeSearchClear.classList.add('hidden');
    activeId = null;
    editor.classList.add('hidden');
    notesHome.classList.remove('hidden');
    switchView('notes');
    renderSidebar();
    renderHome();
  }

  $('logoBtn').addEventListener('click', goHome);

  // ═══════════════════════════════════════════
  // TASKS TRACKER (Kanban board)
  // ═══════════════════════════════════════════

  let tasks          = [];
  let taskQuery      = '';
  let deleteConfirmId = null;
  let draggedTaskId  = null;
  let addingSection  = false;
  let newSectionColor = '#8b5cf6';

  const taskApi = {
    getAll:  ()      => fetch('/api/tasks').then(r => r.json()),
    create:  data    => fetch('/api/tasks',       { method:'POST',   headers:{'Content-Type':'application/json'}, body:JSON.stringify(data)  }).then(r => r.json()),
    update:  (id, d) => fetch(`/api/tasks/${id}`, { method:'PUT',    headers:{'Content-Type':'application/json'}, body:JSON.stringify(d)     }).then(r => r.json()),
    remove:  id      => fetch(`/api/tasks/${id}`, { method:'DELETE' }).then(r => r.json()),
  };

  // ── Column state ─────────────────────────
  const COLUMN_COLORS = ['#9ca3af','#3b82f6','#22c55e','#8b5cf6','#f59e0b','#ec4899','#06b6d4','#ef4444'];
  const DEFAULT_COLUMNS = [
    { id: 'not_started', label: 'Not Started', dot: '#9ca3af', isDefault: true },
    { id: 'in_progress', label: 'In Progress', dot: '#3b82f6', isDefault: true },
    { id: 'done',        label: 'Done',        dot: '#22c55e', isDefault: true },
  ];

  function loadColumns() {
    try {
      const saved = localStorage.getItem('notes-task-columns');
      if (saved) { const c = JSON.parse(saved); if (c.length) return c; }
    } catch {}
    return DEFAULT_COLUMNS.map(c => ({...c}));
  }
  function saveColumns() {
    localStorage.setItem('notes-task-columns', JSON.stringify(boardColumns));
  }

  let boardColumns = loadColumns();

  // ── Metadata ──────────────────────────────
  const PRIORITY_META = {
    high:   { label: 'High',   color: '#ef4444' },
    medium: { label: 'Medium', color: '#f59e0b' },
    low:    { label: 'Low',    color: '#22c55e' },
  };

  // ── Floating dropdown ─────────────────────
  const tdrop = (() => {
    const el = document.createElement('div');
    el.className = 'tdrop';
    el.style.display = 'none';
    document.body.appendChild(el);

    let cb = null;

    document.addEventListener('mousedown', ev => {
      if (!el.contains(ev.target)) hide();
    });
    el.addEventListener('click', ev => {
      const opt = ev.target.closest('.tdrop-opt');
      if (opt && cb) { cb(opt.dataset.val); hide(); }
    });

    function show(anchor, options, currentVal, onSelect) {
      el.innerHTML = options.map(o => `
        <button class="tdrop-opt${o.value === currentVal ? ' tdrop-opt--active' : ''}" data-val="${o.value}">
          ${o.dot   ? `<span class="tdrop-dot" style="background:${o.dot}"></span>` : ''}
          ${o.color ? `<span class="tdrop-dot" style="background:${o.color}"></span>` : ''}
          <span>${o.label}</span>
        </button>`).join('');
      cb = onSelect;
      const r = anchor.getBoundingClientRect();
      el.style.top  = (r.bottom + 4) + 'px';
      el.style.left = r.left + 'px';
      el.style.display = 'block';
      requestAnimationFrame(() => {
        const dr = el.getBoundingClientRect();
        if (dr.right > window.innerWidth - 8)
          el.style.left = (window.innerWidth - dr.width - 8) + 'px';
      });
    }
    function hide() { el.style.display = 'none'; cb = null; }
    return { show, hide };
  })();

  // ── Formatters ─────────────────────────────
  function fmtTaskDate(iso) {
    if (!iso) return '';
    const d = new Date(iso + 'T00:00:00');
    return isNaN(d) ? '' : d.toLocaleDateString('en-US', { month:'short', day:'numeric' });
  }

  function isOverdue(t) {
    const doneCol = boardColumns.find(c => c.id === 'done');
    if (!t.dueDate || (doneCol && t.status === doneCol.id)) return false;
    const due = new Date(t.dueDate + 'T00:00:00');
    const today = new Date(); today.setHours(0,0,0,0);
    return !isNaN(due) && due < today;
  }

  // ── Card renderer ──────────────────────────
  function taskCardHtml(t) {
    if (deleteConfirmId === t.id) {
      return `
        <div class="task-card task-card--confirm" data-id="${t.id}">
          <div class="task-card-confirm-body">
            <p>Delete "<strong>${esc(t.title)}</strong>"?</p>
            <div class="task-card-confirm-actions">
              <button class="tdc-no" data-id="${t.id}">Cancel</button>
              <button class="tdc-yes" data-id="${t.id}">Delete</button>
            </div>
          </div>
        </div>`;
    }

    const pm = PRIORITY_META[t.priority];
    const overdue = isOverdue(t);

    return `
      <div class="task-card" draggable="true" data-id="${t.id}">
        <div class="task-card-top">
          <span class="task-card-title tcell-text" data-field="title" data-id="${t.id}">${esc(t.title)}</span>
          <button class="task-del-btn" data-id="${t.id}" title="Delete task">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
        ${t.description
          ? `<p class="task-card-desc tcell-text" data-field="description" data-id="${t.id}">${esc(t.description)}</p>`
          : ''}
        <div class="task-card-foot">
          ${pm
            ? `<button class="priority-pip priority-pip--${t.priority}" data-field="priority" data-id="${t.id}" style="--pip:${pm.color}">${pm.label}</button>`
            : `<button class="priority-pip priority-pip--empty" data-field="priority" data-id="${t.id}">Priority</button>`}
          <span class="task-card-date${overdue ? ' overdue' : ''}${!t.dueDate ? ' task-card-date--empty' : ''}" data-field="dueDate" data-id="${t.id}">${fmtTaskDate(t.dueDate) || 'Date'}</span>
        </div>
      </div>`;
  }

  // ── Column renderer ────────────────────────
  function columnHtml(col, list) {
    const body = list.length
      ? list.map(taskCardHtml).join('')
      : `<div class="board-empty">No tasks</div>`;
    return `
      <div class="board-col" data-col-id="${col.id}">
        <div class="board-col-head">
          <span class="board-col-dot" style="background:${col.dot}"></span>
          <span class="board-col-title tcell-text" data-field="colTitle" data-col-id="${col.id}">${esc(col.label)}</span>
          <span class="board-col-count">${list.length}</span>
          ${!col.isDefault ? `<button class="col-del-btn" data-col-id="${col.id}" title="Delete section">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>` : ''}
        </div>
        <div class="board-col-body" data-status="${col.id}">${body}</div>
        <button class="board-add-btn" data-status="${col.id}">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          Add task
        </button>
      </div>`;
  }

  function addSectionHtml() {
    if (addingSection) {
      return `
        <div class="board-col-add board-col-add--form">
          <div class="add-sec-colors">
            ${COLUMN_COLORS.map(c => `<button class="add-sec-dot${c === newSectionColor ? ' active' : ''}" data-color="${c}" style="--c:${c}"></button>`).join('')}
          </div>
          <input class="add-sec-input task-inline-input" placeholder="Section name…" />
          <div class="add-sec-actions">
            <button class="add-sec-cancel">Cancel</button>
            <button class="add-sec-confirm">Add section</button>
          </div>
        </div>`;
    }
    return `
      <div class="board-col-add">
        <button class="board-add-section-btn" id="boardAddSectionBtn">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          Add section
        </button>
      </div>`;
  }

  // ── Filtering ──────────────────────────────
  function getFilteredTasks() {
    let list = tasks;
    if (taskQuery) {
      const q = taskQuery.toLowerCase();
      list = list.filter(t =>
        t.title.toLowerCase().includes(q) ||
        (t.description || '').toLowerCase().includes(q));
    }
    return list;
  }

  // ── Render board ───────────────────────────
  function renderBoard() {
    const filtered = getFilteredTasks();
    $('taskBoard').innerHTML = boardColumns
      .map(col => columnHtml(col, filtered.filter(t => t.status === col.id)))
      .join('') + addSectionHtml();
    renderTrackerStats();
  }

  // ── Header stats ───────────────────────────
  function renderTrackerStats() {
    const total = tasks.length;
    const doneCol = boardColumns.find(c => c.id === 'done');
    const done  = doneCol ? tasks.filter(t => t.status === doneCol.id).length : 0;
    const el = $('trackerTaskCount');
    if (el) el.textContent = total ? `${done}/${total} done` : '';
  }

  // ── Sidebar stats ─────────────────────────
  function updateTasksSidebarStats() {
    const total = tasks.length;
    const pct   = total ? Math.round((tasks.filter(t => {
      const dc = boardColumns.find(c => c.id === 'done');
      return dc && t.status === dc.id;
    }).length / total) * 100) : 0;
    $('tasksSidebarStats').innerHTML = `
      <div class="tsb-total">${total} task${total !== 1 ? 's' : ''}</div>
      <div class="tsb-progress"><div class="tsb-progress-fill" style="width:${pct}%"></div></div>
      ${boardColumns.map(c => {
        const count = tasks.filter(t => t.status === c.id).length;
        return `<div class="tsb-row"><span class="tsb-dot" style="background:${c.dot}"></span>${c.label}<span class="tsb-val">${count}</span></div>`;
      }).join('')}`;
  }

  // ── Load tasks ────────────────────────────
  async function loadTasks() {
    tasks = await taskApi.getAll();
    renderBoard();
    updateTasksSidebarStats();
  }

  // ── Create task ───────────────────────────
  async function createTask(status) {
    const firstColId = boardColumns[0]?.id || 'not_started';
    const task = await taskApi.create({ title: 'New task', status: status || firstColId });
    tasks.unshift(task);
    renderBoard();
    updateTasksSidebarStats();
    setTimeout(() => {
      const titleEl = $('taskBoard').querySelector(`.task-card[data-id="${task.id}"] [data-field="title"]`);
      if (titleEl) titleEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }, 50);
  }

  // ── Inline text editing ────────────────────
  function inlineEditText(targetEl, taskId, field) {
    if (targetEl.dataset.editing) return;
    const task = tasks.find(t => t.id === taskId);
    if (!task) return;

    const originalVal = task[field] || '';
    const inp = document.createElement(field === 'description' ? 'textarea' : 'input');
    inp.className = 'task-inline-input';
    inp.value = originalVal;
    inp.dataset.editing = '1';
    targetEl.replaceWith(inp);
    inp.focus();
    if (inp.select) inp.select();

    let committed = false;
    const commit = async () => {
      if (committed) return;
      committed = true;
      const val = inp.value.trim() || (field === 'title' ? 'New task' : '');
      if (val !== originalVal) {
        task[field] = val;
        await taskApi.update(taskId, { [field]: val });
      }
      renderBoard();
      updateTasksSidebarStats();
    };

    inp.addEventListener('blur', commit);
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter' && field !== 'description') { e.preventDefault(); inp.blur(); }
      if (e.key === 'Escape') { e.preventDefault(); committed = true; renderBoard(); }
    });
  }

  function inlineEditDate(targetEl, taskId) {
    if (targetEl.dataset.editing) return;
    const task = tasks.find(t => t.id === taskId);
    if (!task) return;

    const originalVal = task.dueDate || '';
    const inp = document.createElement('input');
    inp.type = 'date';
    inp.className = 'task-inline-input task-date-input';
    inp.value = originalVal;
    inp.dataset.editing = '1';
    targetEl.replaceWith(inp);
    inp.focus();

    let committed = false;
    const commit = async () => {
      if (committed) return;
      committed = true;
      const val = inp.value;
      if (val !== originalVal) {
        task.dueDate = val;
        await taskApi.update(taskId, { dueDate: val });
      }
      renderBoard();
    };

    inp.addEventListener('blur', commit);
    inp.addEventListener('change', () => inp.blur());
    inp.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); committed = true; renderBoard(); }
    });
  }

  // ── Column title inline edit ───────────────
  function inlineEditColTitle(targetEl, colId) {
    if (targetEl.dataset.editing) return;
    const col = boardColumns.find(c => c.id === colId);
    if (!col) return;

    const inp = document.createElement('input');
    inp.className = 'task-inline-input col-title-input';
    inp.value = col.label;
    inp.dataset.editing = '1';
    targetEl.replaceWith(inp);
    inp.focus(); inp.select();

    let committed = false;
    const commit = () => {
      if (committed) return;
      committed = true;
      const val = inp.value.trim() || col.label;
      col.label = val;
      saveColumns();
      renderBoard();
    };
    inp.addEventListener('blur', commit);
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
      if (e.key === 'Escape') { committed = true; renderBoard(); }
    });
  }

  // ── Confirm add-section from form ──────────
  function confirmAddSection() {
    const inp = $('taskBoard').querySelector('.add-sec-input');
    const label = inp?.value.trim();
    if (label) {
      const id = 'col_' + Date.now().toString(36);
      boardColumns.push({ id, label, dot: newSectionColor, isDefault: false });
      saveColumns();
    }
    addingSection = false;
    renderBoard();
  }

  // ── Board click handler (event delegation) ─
  $('taskBoard').addEventListener('click', e => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

    // Add section button
    if (e.target.closest('#boardAddSectionBtn')) {
      addingSection = true;
      renderBoard();
      setTimeout(() => { const i = $('taskBoard').querySelector('.add-sec-input'); if (i) i.focus(); }, 30);
      return;
    }

    // Add section form: cancel / confirm
    if (e.target.closest('.add-sec-cancel')) { addingSection = false; renderBoard(); return; }
    if (e.target.closest('.add-sec-confirm')) { confirmAddSection(); return; }

    // Add section color picker
    const colorDot = e.target.closest('.add-sec-dot');
    if (colorDot) {
      newSectionColor = colorDot.dataset.color;
      $('taskBoard').querySelectorAll('.add-sec-dot').forEach(d =>
        d.classList.toggle('active', d.dataset.color === newSectionColor));
      return;
    }

    // Column title rename
    const colTitleEl = e.target.closest('[data-field="colTitle"]');
    if (colTitleEl) { inlineEditColTitle(colTitleEl, colTitleEl.dataset.colId); return; }

    // Column delete
    const colDelBtn = e.target.closest('.col-del-btn');
    if (colDelBtn) {
      const colId = colDelBtn.dataset.colId;
      const fallback = boardColumns[0]?.id || 'not_started';
      tasks.filter(t => t.status === colId).forEach(t => {
        t.status = fallback;
        taskApi.update(t.id, { status: fallback });
      });
      boardColumns = boardColumns.filter(c => c.id !== colId);
      saveColumns();
      renderBoard();
      updateTasksSidebarStats();
      return;
    }

    // Delete confirm flow
    const delBtn = e.target.closest('.task-del-btn');
    if (delBtn) { deleteConfirmId = delBtn.dataset.id; renderBoard(); return; }

    const yesBtn = e.target.closest('.tdc-yes');
    if (yesBtn) {
      const id = yesBtn.dataset.id;
      taskApi.remove(id).then(() => {
        tasks = tasks.filter(t => t.id !== id);
        deleteConfirmId = null;
        renderBoard();
        updateTasksSidebarStats();
      });
      return;
    }
    const noBtn = e.target.closest('.tdc-no');
    if (noBtn) { deleteConfirmId = null; renderBoard(); return; }

    // Add task inside a column
    const addBtn = e.target.closest('.board-add-btn');
    if (addBtn) { createTask(addBtn.dataset.status); return; }

    const el = e.target.closest('[data-field][data-id]');
    if (!el) return;
    const { field, id } = el.dataset;
    const task = tasks.find(t => t.id === id);
    if (!task) return;

    // Text fields
    if (field === 'title' || field === 'description') {
      inlineEditText(el, id, field);
      return;
    }

    // Date field
    if (field === 'dueDate') {
      inlineEditDate(el, id);
      return;
    }

    // Priority dropdown
    if (field === 'priority') {
      const opts = Object.entries(PRIORITY_META).map(([v, m]) => ({ value: v, label: m.label, color: m.color }));
      tdrop.show(el, opts, task[field], async val => {
        task[field] = val;
        await taskApi.update(id, { [field]: val });
        renderBoard();
        updateTasksSidebarStats();
      });
    }
  });

  // ── Board keydown (add-section form) ───────
  $('taskBoard').addEventListener('keydown', e => {
    if (e.target.classList.contains('add-sec-input')) {
      if (e.key === 'Enter') { e.preventDefault(); confirmAddSection(); }
      if (e.key === 'Escape') { addingSection = false; renderBoard(); }
    }
  });

  // ── Drag & drop between columns ───────────
  $('taskBoard').addEventListener('dragstart', e => {
    const card = e.target.closest('.task-card');
    if (!card) return;
    draggedTaskId = card.dataset.id;
    card.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', draggedTaskId);
  });

  $('taskBoard').addEventListener('dragend', e => {
    const card = e.target.closest('.task-card');
    if (card) card.classList.remove('dragging');
    document.querySelectorAll('.board-col-body.drag-over').forEach(b => b.classList.remove('drag-over'));
    draggedTaskId = null;
  });

  $('taskBoard').addEventListener('dragover', e => {
    const body = e.target.closest('.board-col-body');
    if (!body) return;
    e.preventDefault();
    body.classList.add('drag-over');
  });

  $('taskBoard').addEventListener('dragleave', e => {
    const body = e.target.closest('.board-col-body');
    if (body && !body.contains(e.relatedTarget)) body.classList.remove('drag-over');
  });

  $('taskBoard').addEventListener('drop', e => {
    const body = e.target.closest('.board-col-body');
    if (!body) return;
    e.preventDefault();
    body.classList.remove('drag-over');
    const id = draggedTaskId || e.dataTransfer.getData('text/plain');
    const newStatus = body.dataset.status;
    const task = tasks.find(t => t.id === id);
    if (!task || task.status === newStatus) return;
    task.status = newStatus;
    renderBoard();
    updateTasksSidebarStats();
    taskApi.update(id, { status: newStatus });
  });

  // ── Search ────────────────────────────────
  $('taskSearchInput').addEventListener('input', e => {
    taskQuery = e.target.value;
    renderBoard();
  });

  // ── New task button ───────────────────────
  $('btnNewTask').addEventListener('click', () => createTask());

  init();
})();
