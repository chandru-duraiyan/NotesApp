const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();

const sharedConfig = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
const PORT = sharedConfig.ports?.NotesApp ?? 3001;

const VAULT_DIR   = path.join(__dirname, 'vault');
const NOTES_DIR   = path.join(__dirname, 'notes');    // legacy — migration source only
const FOLDERS_DIR = path.join(__dirname, 'folders');  // legacy — migration source only

// ── Helpers ───────────────────────────────────────────────────────────────────

function generateId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

function sanitizeFolderName(name) {
  return name.replace(/[/\\:*?"<>|]/g, '').trim().slice(0, 80) || 'Folder';
}

// Scan vault recursively for all note JSON files
function getAllNotes() {
  const notes = [];
  function scan(dir) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (fs.existsSync(path.join(dir, entry.name, '.foldermeta.json'))) {
          scan(path.join(dir, entry.name));
        }
      } else if (entry.name.endsWith('.json') && entry.name !== '.foldermeta.json') {
        try {
          const data = JSON.parse(fs.readFileSync(path.join(dir, entry.name), 'utf-8'));
          if (data && data.id) notes.push(data);
        } catch {}
      }
    }
  }
  scan(VAULT_DIR);
  return notes;
}

// Scan vault recursively for all folder metadata (flat list)
function getAllFolders() {
  const folders = [];
  function scan(dir) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const metaPath = path.join(dir, entry.name, '.foldermeta.json');
      if (!fs.existsSync(metaPath)) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
        if (meta && meta.id) { folders.push(meta); scan(path.join(dir, entry.name)); }
      } catch {}
    }
  }
  scan(VAULT_DIR);
  return folders;
}

// Find folder by ID — returns { meta, dirPath } or null
function findFolderById(id) {
  let result = null;
  function scan(dir) {
    if (result) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (result || !entry.isDirectory()) continue;
      const metaPath = path.join(dir, entry.name, '.foldermeta.json');
      if (!fs.existsSync(metaPath)) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
        if (meta && meta.id === id) { result = { meta, dirPath: path.join(dir, entry.name) }; return; }
        scan(path.join(dir, entry.name));
      } catch {}
    }
  }
  scan(VAULT_DIR);
  return result;
}

// Find note by ID anywhere in vault — returns { note, filePath } or null
function findNoteInVault(id) {
  let result = null;
  function scan(dir) {
    if (result) return;
    const filePath = path.join(dir, `${id}.json`);
    if (fs.existsSync(filePath)) {
      try { result = { note: JSON.parse(fs.readFileSync(filePath, 'utf-8')), filePath }; return; } catch {}
    }
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (result || !entry.isDirectory()) continue;
      if (fs.existsSync(path.join(dir, entry.name, '.foldermeta.json'))) scan(path.join(dir, entry.name));
    }
  }
  scan(VAULT_DIR);
  return result;
}

// ── One-time migration from flat notes/ + folders/ to vault/ ──────────────────

function migrateToVault() {
  console.log('[Notes] Migrating to vault file-system structure…');
  fs.mkdirSync(VAULT_DIR, { recursive: true });

  const folderDirMap = {};

  if (fs.existsSync(FOLDERS_DIR)) {
    for (const file of fs.readdirSync(FOLDERS_DIR).filter(f => f.endsWith('.json'))) {
      try {
        const f = JSON.parse(fs.readFileSync(path.join(FOLDERS_DIR, file), 'utf-8'));
        const base = sanitizeFolderName(f.name);
        let dir = path.join(VAULT_DIR, base);
        let n = 1;
        while (fs.existsSync(dir)) dir = path.join(VAULT_DIR, `${base}_${++n}`);
        fs.mkdirSync(dir, { recursive: true });
        const meta = {
          id: f.id, name: f.name, parentId: null, pinned: f.pinned || false,
          createdAt: f.createdAt || new Date().toISOString(),
          updatedAt: f.createdAt || new Date().toISOString(),
        };
        fs.writeFileSync(path.join(dir, '.foldermeta.json'), JSON.stringify(meta, null, 2), 'utf-8');
        folderDirMap[f.id] = dir;
      } catch (e) { console.error('[Notes] Migration folder error:', e.message); }
    }
  }

  if (fs.existsSync(NOTES_DIR)) {
    for (const file of fs.readdirSync(NOTES_DIR).filter(f => f.endsWith('.json'))) {
      try {
        const note = JSON.parse(fs.readFileSync(path.join(NOTES_DIR, file), 'utf-8'));
        const dest = (note.folderId && folderDirMap[note.folderId]) || VAULT_DIR;
        const dst = path.join(dest, file);
        if (!fs.existsSync(dst)) fs.copyFileSync(path.join(NOTES_DIR, file), dst);
      } catch (e) { console.error('[Notes] Migration note error:', e.message); }
    }
  }

  console.log('[Notes] Migration complete.');
}

// ── Startup ───────────────────────────────────────────────────────────────────

if (!fs.existsSync(VAULT_DIR)) {
  migrateToVault();
} else {
  fs.mkdirSync(VAULT_DIR, { recursive: true });
}

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ── Notes API ─────────────────────────────────────────────────────────────────

app.get('/api/notes', (_req, res) => {
  try {
    const notes = getAllNotes();
    notes.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
    res.json(notes);
  } catch { res.status(500).json({ error: 'Failed to read notes' }); }
});

app.get('/api/notes/:id', (req, res) => {
  const found = findNoteInVault(req.params.id);
  if (!found) return res.status(404).json({ error: 'Note not found' });
  res.json(found.note);
});

app.post('/api/notes', (req, res) => {
  const { title, content } = req.body;
  if (!title && !content) return res.status(400).json({ error: 'Title or content is required' });

  const id = generateId();
  const now = new Date().toISOString();
  const note = {
    id, title: title || 'Untitled', content: content || '',
    color: req.body.color || null, tag: req.body.tag || '',
    folderId: req.body.folderId || null,
    starred: false, archived: false, trashed: false,
    createdAt: now, updatedAt: now,
  };

  let targetDir = VAULT_DIR;
  if (note.folderId) {
    const folder = findFolderById(note.folderId);
    if (folder) targetDir = folder.dirPath;
  }

  fs.writeFileSync(path.join(targetDir, `${id}.json`), JSON.stringify(note, null, 2), 'utf-8');
  res.status(201).json(note);
});

app.put('/api/notes/:id', (req, res) => {
  const found = findNoteInVault(req.params.id);
  if (!found) return res.status(404).json({ error: 'Note not found' });

  const { note, filePath } = found;
  const updated = { ...note, ...req.body, id: note.id, createdAt: note.createdAt, updatedAt: new Date().toISOString() };
  const oldFolderId = note.folderId || null;
  const newFolderId = (updated.folderId !== undefined ? updated.folderId : oldFolderId) || null;

  if (oldFolderId !== newFolderId) {
    let newDir = VAULT_DIR;
    if (newFolderId) {
      const newFolder = findFolderById(newFolderId);
      if (!newFolder) return res.status(404).json({ error: 'Target folder not found' });
      newDir = newFolder.dirPath;
    }
    fs.writeFileSync(path.join(newDir, `${req.params.id}.json`), JSON.stringify(updated, null, 2), 'utf-8');
    try { fs.unlinkSync(filePath); } catch {}
  } else {
    fs.writeFileSync(filePath, JSON.stringify(updated, null, 2), 'utf-8');
  }
  res.json(updated);
});

app.delete('/api/notes/:id', (req, res) => {
  const found = findNoteInVault(req.params.id);
  if (!found) return res.status(404).json({ error: 'Note not found' });
  try { fs.unlinkSync(found.filePath); } catch {}
  res.json({ success: true });
});

// ── Folders API ───────────────────────────────────────────────────────────────

app.get('/api/folders', (_req, res) => {
  try {
    const folders = getAllFolders();
    folders.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    res.json(folders);
  } catch { res.status(500).json({ error: 'Failed to read folders' }); }
});

app.post('/api/folders', (req, res) => {
  const { name, parentId = null, pinned = false } = req.body;
  if (!name) return res.status(400).json({ error: 'Name is required' });

  let parentDir = VAULT_DIR;
  if (parentId) {
    const parent = findFolderById(parentId);
    if (!parent) return res.status(404).json({ error: 'Parent folder not found' });
    parentDir = parent.dirPath;
  }

  const id = generateId();
  const now = new Date().toISOString();
  const base = sanitizeFolderName(name);
  let realPath = path.join(parentDir, base);
  let n = 1;
  while (fs.existsSync(realPath)) realPath = path.join(parentDir, `${base}_${++n}`);

  try {
    fs.mkdirSync(realPath, { recursive: true });
    const folder = { id, name, parentId: parentId || null, pinned: !!pinned, createdAt: now, updatedAt: now };
    fs.writeFileSync(path.join(realPath, '.foldermeta.json'), JSON.stringify(folder, null, 2), 'utf-8');
    res.status(201).json(folder);
  } catch { res.status(500).json({ error: 'Failed to create folder' }); }
});

app.put('/api/folders/:id', (req, res) => {
  const folder = findFolderById(req.params.id);
  if (!folder) return res.status(404).json({ error: 'Folder not found' });

  const { meta, dirPath } = folder;
  const updated = { ...meta, ...req.body, id: meta.id, parentId: meta.parentId, createdAt: meta.createdAt, updatedAt: new Date().toISOString() };

  let finalDir = dirPath;
  if (req.body.name && req.body.name !== meta.name) {
    const parentDir = path.dirname(dirPath);
    const base = sanitizeFolderName(req.body.name);
    let newDir = path.join(parentDir, base);
    let n = 1;
    while (fs.existsSync(newDir) && newDir !== dirPath) newDir = path.join(parentDir, `${base}_${++n}`);
    if (newDir !== dirPath) { fs.renameSync(dirPath, newDir); finalDir = newDir; }
  }

  fs.writeFileSync(path.join(finalDir, '.foldermeta.json'), JSON.stringify(updated, null, 2), 'utf-8');
  res.json(updated);
});

app.delete('/api/folders/:id', (req, res) => {
  const folder = findFolderById(req.params.id);
  if (!folder) return res.status(404).json({ error: 'Folder not found' });

  // Move all notes inside (recursively) to vault root before deleting
  function extractNotes(dir) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (fs.existsSync(path.join(dir, entry.name, '.foldermeta.json'))) extractNotes(path.join(dir, entry.name));
      } else if (entry.name.endsWith('.json') && entry.name !== '.foldermeta.json') {
        try {
          const src = path.join(dir, entry.name);
          const note = JSON.parse(fs.readFileSync(src, 'utf-8'));
          note.folderId = null;
          const dst = path.join(VAULT_DIR, entry.name);
          if (!fs.existsSync(dst)) fs.writeFileSync(dst, JSON.stringify(note, null, 2), 'utf-8');
        } catch {}
      }
    }
  }

  extractNotes(folder.dirPath);
  try { fs.rmSync(folder.dirPath, { recursive: true, force: true }); } catch {}
  res.json({ success: true });
});

// ── Tags API ──────────────────────────────────────────────────────────────────

const TAGS_FILE = path.join(__dirname, 'tags.json');

function readTags() {
  if (!fs.existsSync(TAGS_FILE)) {
    const seed = [
      { id: 'ideas',    name: 'Ideas',    color: '#f97316' },
      { id: 'research', name: 'Research', color: '#3b82f6' },
      { id: 'drafts',   name: 'Drafts',   color: '#22c55e' },
    ];
    fs.writeFileSync(TAGS_FILE, JSON.stringify(seed, null, 2), 'utf-8');
    return seed;
  }
  return JSON.parse(fs.readFileSync(TAGS_FILE, 'utf-8'));
}
function writeTags(tags) { fs.writeFileSync(TAGS_FILE, JSON.stringify(tags, null, 2), 'utf-8'); }

app.get('/api/tags', (_req, res) => {
  try { res.json(readTags()); } catch { res.status(500).json({ error: 'Failed to read tags' }); }
});

app.post('/api/tags', (req, res) => {
  const { name } = req.body;
  if (!name) return res.status(400).json({ error: 'Name is required' });
  const tags = readTags();
  if (tags.some(t => t.name.toLowerCase() === name.toLowerCase())) return res.status(409).json({ error: 'Tag already exists' });
  const tag = { id: generateId(), name, color: req.body.color || '#6b7280' };
  tags.push(tag);
  writeTags(tags);
  res.status(201).json(tag);
});

app.put('/api/tags/:id', (req, res) => {
  const tags = readTags();
  const idx = tags.findIndex(t => t.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Tag not found' });
  tags[idx] = { ...tags[idx], ...req.body, id: tags[idx].id };
  writeTags(tags);
  res.json(tags[idx]);
});

app.delete('/api/tags/:id', (req, res) => {
  const tags = readTags();
  const idx = tags.findIndex(t => t.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'Tag not found' });
  const [removed] = tags.splice(idx, 1);
  writeTags(tags);
  res.json({ success: true, removed });
});

// ── Tasks API ─────────────────────────────────────────────────────────────────

const TASKS_DIR = path.join(__dirname, 'tasks');
if (!fs.existsSync(TASKS_DIR)) fs.mkdirSync(TASKS_DIR, { recursive: true });

function readTask(id) {
  const fp = path.join(TASKS_DIR, `${id}.json`);
  if (!fs.existsSync(fp)) return null;
  return JSON.parse(fs.readFileSync(fp, 'utf-8'));
}
function writeTask(id, data) { fs.writeFileSync(path.join(TASKS_DIR, `${id}.json`), JSON.stringify(data, null, 2), 'utf-8'); }

app.get('/api/tasks', (_req, res) => {
  try {
    const tasks = fs.readdirSync(TASKS_DIR).filter(f => f.endsWith('.json'))
      .map(f => readTask(f.replace('.json', ''))).filter(Boolean);
    tasks.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    res.json(tasks);
  } catch { res.status(500).json({ error: 'Failed to read tasks' }); }
});

app.get('/api/tasks/:id', (req, res) => {
  const task = readTask(req.params.id);
  if (!task) return res.status(404).json({ error: 'Task not found' });
  res.json(task);
});

app.post('/api/tasks', (req, res) => {
  const id = generateId();
  const now = new Date().toISOString();
  const task = {
    id, title: req.body.title || 'New task', status: req.body.status || 'not_started',
    assignee: req.body.assignee || '', dueDate: req.body.dueDate || '',
    priority: req.body.priority || 'medium', taskType: req.body.taskType || 'feature_request',
    description: req.body.description || '', effortLevel: req.body.effortLevel || 'medium',
    createdAt: now, updatedAt: now,
  };
  writeTask(id, task);
  res.status(201).json(task);
});

app.put('/api/tasks/:id', (req, res) => {
  const existing = readTask(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Task not found' });
  const updated = { ...existing, ...req.body, id: existing.id, createdAt: existing.createdAt, updatedAt: new Date().toISOString() };
  writeTask(req.params.id, updated);
  res.json(updated);
});

app.delete('/api/tasks/:id', (req, res) => {
  const fp = path.join(TASKS_DIR, `${req.params.id}.json`);
  if (!fs.existsSync(fp)) return res.status(404).json({ error: 'Task not found' });
  fs.unlinkSync(fp);
  res.json({ success: true });
});

app.listen(PORT, () => {
  console.log(`Notes app running at http://localhost:${PORT}`);
});
