(() => {
  'use strict';

  // ── State ────────────────────────────────────
  let notes    = [];
  let activeId = null;
  let saveTimer = null;

  // ── Default settings ─────────────────────────
  const DEFAULTS = {
    theme:       'light',
    font:        'inter',
    fontSize:    15,
    lineHeight:  'normal',
    accent:      'indigo',
    sidebarWidth:'medium',
    editorWidth: 'medium',
  };

  // ── DOM refs ─────────────────────────────────
  const $ = id => document.getElementById(id);

  const notesList       = $('notesList');
  const searchInput     = $('searchInput');
  const searchClear     = $('searchClear');
  const notesCount      = $('notesCount');
  const welcomeScreen   = $('welcomeScreen');
  const editor          = $('editor');
  const editorBody      = $('editorBody');
  const noteTitle       = $('noteTitle');
  const noteContent     = $('noteContent');
  const saveStatus      = $('saveStatus');
  const editorFooter    = $('editorFooter');
  const deleteModal     = $('deleteModal');
  const settingsPanel   = $('settingsPanel');
  const settingsOverlay = $('settingsOverlay');
  const fontSizeSlider  = $('fontSizeSlider');
  const fontSizeValue   = $('fontSizeValue');
  const formatBar       = $('formatBar');

  // ── API ──────────────────────────────────────
  const api = {
    getAll: ()      => fetch('/api/notes').then(r => r.json()),
    create: data    => fetch('/api/notes',       { method:'POST',   headers:{'Content-Type':'application/json'}, body:JSON.stringify(data) }).then(r=>r.json()),
    update: (id, d) => fetch(`/api/notes/${id}`, { method:'PUT',    headers:{'Content-Type':'application/json'}, body:JSON.stringify(d)    }).then(r=>r.json()),
    remove: id      => fetch(`/api/notes/${id}`, { method:'DELETE' }).then(r=>r.json()),
  };

  // ── Helpers ──────────────────────────────────
  function esc(str) {
    return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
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

  // Strip HTML tags to get plain text (for word count / sidebar preview)
  function stripHtml(html) {
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    return tmp.textContent || tmp.innerText || '';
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

  function applySettings() {
    const html = document.documentElement;
    html.setAttribute('data-theme',        settings.theme);
    html.setAttribute('data-font',         settings.font);
    html.setAttribute('data-line-height',  settings.lineHeight);
    html.setAttribute('data-accent',       settings.accent);
    html.setAttribute('data-sidebar',      settings.sidebarWidth);
    html.setAttribute('data-editor-width', settings.editorWidth);
    html.style.setProperty('--font-size',  settings.fontSize + 'px');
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
    document.querySelectorAll('#sidebarWidthOptions .seg-btn').forEach(el =>
      el.classList.toggle('active', el.dataset.width === settings.sidebarWidth));
    document.querySelectorAll('#editorWidthOptions .seg-btn').forEach(el =>
      el.classList.toggle('active', el.dataset.ew === settings.editorWidth));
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
  // NOTE COLOR (kept for data compat — no UI)
  // ═══════════════════════════════════════════
  const SWATCH_COLORS = {
    default: null,
    amber:   '#fef9c3',
    mint:    '#d1fae5',
    sky:     '#dbeafe',
    rose:    '#ffe4e6',
    violet:  '#ede9fe',
    peach:   '#ffedd5',
  };

  // ═══════════════════════════════════════════
  // RENDER SIDEBAR
  // ═══════════════════════════════════════════
  function renderList(query = '') {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? notes.filter(n => {
          const plain = stripHtml(n.content);
          return n.title.toLowerCase().includes(q) || plain.toLowerCase().includes(q);
        })
      : notes;

    notesCount.textContent = filtered.length
      ? `${filtered.length} note${filtered.length !== 1 ? 's' : ''}` : '';

    if (!filtered.length) {
      notesList.innerHTML = `
        <div class="empty-state">
          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
            <polyline points="14 2 14 8 20 8"/>
          </svg>
          <p>${q ? 'No results' : 'No notes yet'}</p>
          <span>${q ? 'Try a different search' : 'Press <kbd>⌘N</kbd> to create one'}</span>
        </div>`;
      return;
    }

    notesList.innerHTML = filtered.map(n => {
      const dotColor = n.color && n.color !== 'default' ? SWATCH_COLORS[n.color] || '' : '';
      const dot = dotColor ? `<span class="note-item-dot" style="background:${dotColor}"></span>` : '';
      const preview = esc(stripHtml(n.content).slice(0, 70) || 'No additional text');
      return `
        <div class="note-item${n.id === activeId ? ' active' : ''}" data-id="${n.id}">
          <div class="ni-title">${dot}${esc(n.title || 'Untitled')}</div>
          <div class="ni-preview">${preview}</div>
          <div class="ni-date">${fmt(n.updatedAt)}</div>
        </div>`;
    }).join('');

    notesList.querySelectorAll('.note-item').forEach(el =>
      el.addEventListener('click', () => openNote(el.dataset.id)));
  }

  // ═══════════════════════════════════════════
  // OPEN NOTE
  // ═══════════════════════════════════════════
  function openNote(id) {
    const note = getNote(id);
    if (!note) return;
    activeId = id;

    welcomeScreen.classList.add('hidden');
    editor.classList.remove('hidden');

    noteTitle.value      = note.title === 'Untitled' ? '' : note.title;
    noteContent.innerHTML = note.content || '';

    saveStatus.textContent = '';
    saveStatus.className   = 'save-badge';

    updateFooter(note);
    renderList(searchInput.value);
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
  async function createNote() {
    const note = await api.create({ title: 'Untitled', content: '', color: 'default' });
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
    renderList(searchInput.value);
  }

  // ═══════════════════════════════════════════
  // DELETE
  // ═══════════════════════════════════════════
  function showDeleteModal() { deleteModal.classList.remove('hidden'); }

  async function confirmDelete() {
    if (!activeId) return;
    await api.remove(activeId);
    notes = notes.filter(n => n.id !== activeId);
    activeId = null;

    editor.classList.add('hidden');
    welcomeScreen.classList.remove('hidden');
    deleteModal.classList.add('hidden');
    renderList(searchInput.value);
  }

  // ═══════════════════════════════════════════
  // INIT
  // ═══════════════════════════════════════════
  async function init() {
    loadSettings();
    applySettings();
    notes = await api.getAll();
    renderList();
  }

  // ═══════════════════════════════════════════
  // EVENT LISTENERS
  // ═══════════════════════════════════════════
  $('btnNew').addEventListener('click', createNote);
  $('btnCreate').addEventListener('click', createNote);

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

  // Delete
  $('btnDelete').addEventListener('click', showDeleteModal);
  $('btnCancelDelete').addEventListener('click', () => deleteModal.classList.add('hidden'));
  $('btnConfirmDelete').addEventListener('click', confirmDelete);
  deleteModal.addEventListener('click', e => { if (e.target === deleteModal) deleteModal.classList.add('hidden'); });

  // Search
  searchInput.addEventListener('input', e => {
    const q = e.target.value;
    searchClear.classList.toggle('hidden', !q);
    renderList(q);
  });
  searchClear.addEventListener('click', () => {
    searchInput.value = '';
    searchClear.classList.add('hidden');
    renderList('');
    searchInput.focus();
  });

  // Settings
  $('btnSettings').addEventListener('click', openSettings);
  $('btnCloseSettings').addEventListener('click', closeSettings);
  settingsOverlay.addEventListener('click', closeSettings);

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
    if (!dot) return;
    settings.accent = dot.dataset.accent;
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
      if (!deleteModal.classList.contains('hidden'))        deleteModal.classList.add('hidden');
      else if (!settingsPanel.classList.contains('hidden')) closeSettings();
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

  $('logoBtn').addEventListener('click', () => switchView('notes'));

  // ═══════════════════════════════════════════
  // TASKS TRACKER
  // ═══════════════════════════════════════════

  let tasks         = [];
  let activeTaskTab = 'all';
  let taskQuery     = '';

  const taskApi = {
    getAll:  ()      => fetch('/api/tasks').then(r => r.json()),
    create:  data    => fetch('/api/tasks',       { method:'POST',   headers:{'Content-Type':'application/json'}, body:JSON.stringify(data)  }).then(r => r.json()),
    update:  (id, d) => fetch(`/api/tasks/${id}`, { method:'PUT',    headers:{'Content-Type':'application/json'}, body:JSON.stringify(d)     }).then(r => r.json()),
    remove:  id      => fetch(`/api/tasks/${id}`, { method:'DELETE' }).then(r => r.json()),
  };

  // ── Metadata ──────────────────────────────
  const STATUS_META = {
    not_started: { label: 'Not started', dot: '#9ca3af' },
    in_progress:  { label: 'In progress', dot: '#3b82f6' },
    done:         { label: 'Done',        dot: '#22c55e' },
  };
  const PRIORITY_META = {
    high:   { label: 'High'   },
    medium: { label: 'Medium' },
    low:    { label: 'Low'    },
  };
  const TYPE_META = {
    polish:          { label: 'Polish',          icon: '✏️' },
    feature_request: { label: 'Feature request', icon: '💬' },
    bug:             { label: 'Bug',             icon: '🐛' },
    design:          { label: 'Design',          icon: '🎨' },
    chore:           { label: 'Chore',           icon: '🔧' },
  };
  const EFFORT_META = {
    small:  { label: 'Small'  },
    medium: { label: 'Medium' },
    large:  { label: 'Large'  },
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
          ${o.dot  ? `<span class="tdrop-dot"  style="background:${o.dot}"></span>` : ''}
          ${o.icon ? `<span class="tdrop-icon">${o.icon}</span>` : ''}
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

  // ── Date formatter ────────────────────────
  function fmtTaskDate(iso) {
    if (!iso) return '';
    const d = new Date(iso + 'T00:00:00');
    return isNaN(d) ? '' : d.toLocaleDateString('en-US', { month:'2-digit', day:'2-digit', year:'numeric' });
  }

  // ── Row renderer ──────────────────────────
  function taskRowHtml(t) {
    const sm = STATUS_META[t.status]   || STATUS_META.not_started;
    const pm = PRIORITY_META[t.priority];
    const tm = TYPE_META[t.taskType];
    const em = EFFORT_META[t.effortLevel];

    return `
      <tr class="task-row" data-id="${t.id}">
        <td class="tcell tcell-title">
          <span class="tcell-text tcell-title-text" data-field="title" data-id="${t.id}">${esc(t.title)}</span>
        </td>
        <td class="tcell tcell-status">
          <button class="status-pill status-${t.status}" data-field="status" data-id="${t.id}">
            <span class="status-dot" style="background:${sm.dot}"></span>${sm.label}
          </button>
        </td>
        <td class="tcell tcell-assignee">
          <span class="tcell-text tcell-assignee-text${!t.assignee ? ' tcell-empty' : ''}" data-field="assignee" data-id="${t.id}">${esc(t.assignee) || 'Add…'}</span>
        </td>
        <td class="tcell tcell-date">
          <span class="tcell-text tcell-date-text${!t.dueDate ? ' tcell-empty' : ''}" data-field="dueDate" data-id="${t.id}">${fmtTaskDate(t.dueDate) || 'Add…'}</span>
        </td>
        <td class="tcell tcell-priority">
          ${pm
            ? `<button class="priority-badge priority-${t.priority}" data-field="priority" data-id="${t.id}">${pm.label}</button>`
            : `<button class="tcell-empty-btn" data-field="priority" data-id="${t.id}">—</button>`}
        </td>
        <td class="tcell tcell-type">
          ${tm
            ? `<button class="type-badge type-${t.taskType}" data-field="taskType" data-id="${t.id}"><span class="type-icon">${tm.icon}</span>${tm.label}</button>`
            : `<button class="tcell-empty-btn" data-field="taskType" data-id="${t.id}">—</button>`}
        </td>
        <td class="tcell tcell-desc">
          <span class="tcell-text tcell-desc-text${!t.description ? ' tcell-empty' : ''}" data-field="description" data-id="${t.id}">${esc(t.description) || 'Add…'}</span>
        </td>
        <td class="tcell tcell-effort">
          ${em
            ? `<button class="effort-badge effort-${t.effortLevel}" data-field="effortLevel" data-id="${t.id}">${em.label}</button>`
            : `<button class="tcell-empty-btn" data-field="effortLevel" data-id="${t.id}">—</button>`}
        </td>
        <td class="tcell tcell-actions">
          <button class="task-del-btn" data-id="${t.id}" title="Delete task">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="3 6 5 6 21 6"/>
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
              <path d="M10 11v6"/><path d="M14 11v6"/>
              <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
            </svg>
          </button>
        </td>
      </tr>`;
  }

  function groupHeaderHtml(status, count) {
    const sm = STATUS_META[status];
    return `
      <tr class="task-group-header">
        <td colspan="9">
          <span class="group-dot" style="background:${sm.dot}"></span>
          <span class="group-label">${sm.label}</span>
          <span class="group-count">${count}</span>
        </td>
      </tr>`;
  }

  // ── Render tasks ──────────────────────────
  function renderTasks() {
    const tbody = $('taskTableBody');
    let filtered = tasks;
    if (taskQuery) {
      const q = taskQuery.toLowerCase();
      filtered = tasks.filter(t =>
        t.title.toLowerCase().includes(q) ||
        (t.description || '').toLowerCase().includes(q) ||
        (t.assignee || '').toLowerCase().includes(q));
    }

    if (!filtered.length) {
      tbody.innerHTML = `
        <tr class="tasks-empty-row">
          <td colspan="9">
            <div class="tasks-empty">
              <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round">
                <path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>
              </svg>
              <p>${taskQuery ? 'No matching tasks' : 'No tasks yet'}</p>
              <span>${taskQuery ? 'Try a different search' : 'Click "New" to add your first task'}</span>
            </div>
          </td>
        </tr>`;
      return;
    }

    if (activeTaskTab === 'status') {
      const order = ['not_started', 'in_progress', 'done'];
      let html = '';
      for (const s of order) {
        const group = filtered.filter(t => t.status === s);
        if (!group.length) continue;
        html += groupHeaderHtml(s, group.length);
        html += group.map(taskRowHtml).join('');
      }
      tbody.innerHTML = html;
    } else {
      tbody.innerHTML = filtered.map(taskRowHtml).join('');
    }
  }

  // ── Sidebar stats ─────────────────────────
  function updateTasksSidebarStats() {
    const total   = tasks.length;
    const done    = tasks.filter(t => t.status === 'done').length;
    const inProg  = tasks.filter(t => t.status === 'in_progress').length;
    const notStart= tasks.filter(t => t.status === 'not_started').length;
    $('tasksSidebarStats').innerHTML = `
      <div class="tsb-total">${total} task${total !== 1 ? 's' : ''}</div>
      <div class="tsb-row"><span class="tsb-dot" style="background:#22c55e"></span> Done <span class="tsb-val">${done}</span></div>
      <div class="tsb-row"><span class="tsb-dot" style="background:#3b82f6"></span> In progress <span class="tsb-val">${inProg}</span></div>
      <div class="tsb-row"><span class="tsb-dot" style="background:#9ca3af"></span> Not started <span class="tsb-val">${notStart}</span></div>`;
  }

  // ── Load tasks ────────────────────────────
  async function loadTasks() {
    tasks = await taskApi.getAll();
    renderTasks();
    updateTasksSidebarStats();
  }

  // ── Create task ───────────────────────────
  async function createTask() {
    const task = await taskApi.create({ title: 'New task' });
    tasks.unshift(task);
    renderTasks();
    updateTasksSidebarStats();
    // Focus the title cell of the new row
    setTimeout(() => {
      const row = $('taskTableBody').querySelector(`.task-row[data-id="${task.id}"]`);
      if (row) row.querySelector('[data-field="title"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    }, 50);
  }

  // ── Inline text editing ───────────────────
  function inlineEditText(spanEl, taskId, field) {
    if (spanEl.dataset.editing) return;
    const task = tasks.find(t => t.id === taskId);
    if (!task) return;

    const originalVal = task[field] || '';
    const inp = document.createElement('input');
    inp.className  = 'task-inline-input';
    inp.value      = originalVal;
    inp.dataset.editing = '1';
    spanEl.replaceWith(inp);
    inp.focus();
    inp.select();

    let committed = false;
    const commit = async () => {
      if (committed) return;
      committed = true;
      const val = inp.value.trim() || (field === 'title' ? 'New task' : '');
      // Re-create the span with new value
      const newSpan = spanEl.cloneNode(false);
      newSpan.textContent = val || 'Add…';
      newSpan.classList.toggle('tcell-empty', !val);
      inp.replaceWith(newSpan);
      if (val !== originalVal) {
        task[field] = val;
        await taskApi.update(taskId, { [field]: val });
        updateTasksSidebarStats();
      }
    };

    inp.addEventListener('blur',    commit);
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter')  { e.preventDefault(); inp.blur(); }
      if (e.key === 'Escape') { committed = true; inp.value = originalVal; inp.blur(); commit(); }
    });
  }

  function inlineEditDate(spanEl, taskId) {
    if (spanEl.dataset.editing) return;
    const task = tasks.find(t => t.id === taskId);
    if (!task) return;

    const inp = document.createElement('input');
    inp.type       = 'date';
    inp.className  = 'task-inline-input task-date-input';
    inp.value      = task.dueDate || '';
    inp.dataset.editing = '1';
    spanEl.replaceWith(inp);
    inp.focus();

    let committed = false;
    const commit = async () => {
      if (committed) return;
      committed = true;
      const val = inp.value;
      const newSpan = spanEl.cloneNode(false);
      newSpan.textContent = fmtTaskDate(val) || 'Add…';
      newSpan.classList.toggle('tcell-empty', !val);
      inp.replaceWith(newSpan);
      if (val !== (task.dueDate || '')) {
        task.dueDate = val;
        await taskApi.update(taskId, { dueDate: val });
      }
    };

    inp.addEventListener('blur',    commit);
    inp.addEventListener('change',  () => inp.blur());
    inp.addEventListener('keydown', e => {
      if (e.key === 'Escape') { committed = true; inp.blur(); const newSpan = spanEl.cloneNode(false); newSpan.textContent = fmtTaskDate(task.dueDate) || 'Add…'; newSpan.classList.toggle('tcell-empty', !task.dueDate); inp.replaceWith(newSpan); }
    });
  }

  // ── Table click handler (event delegation) ─
  $('taskTableBody').addEventListener('click', e => {
    // Ignore clicks inside active inputs
    if (e.target.tagName === 'INPUT') return;

    // Delete with inline confirmation
    const delBtn = e.target.closest('.task-del-btn');
    if (delBtn) {
      const id = delBtn.dataset.id;
      const actCell = delBtn.closest('.tcell-actions');
      actCell.innerHTML = `
        <div class="task-del-confirm">
          <span>Delete?</span>
          <button class="tdc-yes" data-id="${id}">Yes</button>
          <button class="tdc-no">No</button>
        </div>`;
      actCell.querySelector('.tdc-yes').onclick = async () => {
        await taskApi.remove(id);
        tasks = tasks.filter(t => t.id !== id);
        renderTasks();
        updateTasksSidebarStats();
      };
      actCell.querySelector('.tdc-no').onclick = () => renderTasks();
      return;
    }

    const el    = e.target.closest('[data-field][data-id]');
    if (!el) return;
    const { field, id } = el.dataset;
    const task = tasks.find(t => t.id === id);
    if (!task) return;

    // Text fields
    if (field === 'title' || field === 'assignee' || field === 'description') {
      inlineEditText(el, id, field);
      return;
    }

    // Date field
    if (field === 'dueDate') {
      inlineEditDate(el, id);
      return;
    }

    // Dropdown fields
    const dropdownMap = {
      status: Object.entries(STATUS_META).map(([v, m]) => ({ value: v, label: m.label, dot: m.dot })),
      priority:    Object.entries(PRIORITY_META).map(([v, m]) => ({ value: v, label: m.label })),
      taskType:    Object.entries(TYPE_META).map(([v, m])     => ({ value: v, label: m.label, icon: m.icon })),
      effortLevel: Object.entries(EFFORT_META).map(([v, m])   => ({ value: v, label: m.label })),
    };
    if (dropdownMap[field]) {
      tdrop.show(el, dropdownMap[field], task[field], async val => {
        task[field] = val;
        await taskApi.update(id, { [field]: val });
        renderTasks();
        updateTasksSidebarStats();
      });
    }
  });

  // ── Tabs ──────────────────────────────────
  $('trackerTabs').addEventListener('click', e => {
    const tab = e.target.closest('.tracker-tab');
    if (!tab) return;
    activeTaskTab = tab.dataset.tab;
    document.querySelectorAll('.tracker-tab').forEach(t =>
      t.classList.toggle('active', t.dataset.tab === activeTaskTab));
    renderTasks();
  });

  // ── Search ────────────────────────────────
  $('btnTaskSearch').addEventListener('click', () => {
    const bar = $('taskSearchBar');
    bar.classList.remove('hidden');
    $('taskSearchInput').focus();
  });
  $('btnTaskSearchClose').addEventListener('click', () => {
    $('taskSearchBar').classList.add('hidden');
    $('taskSearchInput').value = '';
    taskQuery = '';
    renderTasks();
  });
  $('taskSearchInput').addEventListener('input', e => {
    taskQuery = e.target.value;
    renderTasks();
  });

  // ── New task buttons ──────────────────────
  $('btnNewTask').addEventListener('click',    createTask);
  $('btnAddTaskRow').addEventListener('click', createTask);

  init();
})();
