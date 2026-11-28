const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();

// ── Config ────────────────────────────────────────────────────────────────────
// Port precedence: $PORT → ../config.json (projects.NotesApp.port | ports.NotesApp) → 3001.
// The shared config is optional — the app must still start when it is missing.
function resolvePort() {
  if (process.env.PORT) return Number(process.env.PORT);
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
    return cfg.projects?.NotesApp?.port ?? cfg.ports?.NotesApp ?? 3001;
  } catch { return 3001; }
}
const PORT = resolvePort();

const VAULT_DIR   = path.join(__dirname, 'vault');
const NOTES_DIR   = path.join(__dirname, 'notes');    // legacy — migration source only
const FOLDERS_DIR = path.join(__dirname, 'folders');  // legacy — migration source only
const META_FILE   = '.foldermeta.json';

// ── Helpers ───────────────────────────────────────────────────────────────────

function generateId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

// A folder name becomes a real directory name, so it must be safe on disk:
// no separators / reserved characters, no leading dots (would hide it or become "..").
function sanitizeFolderName(name) {
  return String(name || '')
    .replace(/[\u0000-\u001f/\\:*?"<>|]/g, '')
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '')
    .slice(0, 80) || 'Folder';
}

function readJson(fp) {
  try { return JSON.parse(fs.readFileSync(fp, 'utf-8')); } catch { return null; }
}

// Write-then-rename so a crash mid-write can never leave a half-written note.
function writeJson(fp, data) {
  const tmp = `${fp}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmp, fp);
}

function uniquePath(parentDir, base, ext = '') {
  let candidate = path.join(parentDir, base + ext);
  let n = 1;
  while (fs.existsSync(candidate)) candidate = path.join(parentDir, `${base}_${++n}${ext}`);
  return candidate;
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// ── Vault index ───────────────────────────────────────────────────────────────
// The vault is a real directory tree and is the single source of truth:
//   • a sub-directory = a folder (identity lives in <dir>/.foldermeta.json)
//   • a *.json file   = a note   (its folder is simply the directory it sits in)
// We keep an id → location index in memory so lookups don't walk the disk, and
// re-scan only when something changed (our own writes, or edits made out-of-band
// in Finder / an editor / git, which fs.watch reports).

let index = { notes: new Map(), folders: new Map() };
let dirty = true;
const parseCache = new Map(); // filePath → { mtimeMs, size, data }

function readNoteCached(fp) {
  let st;
  try { st = fs.statSync(fp); } catch { return null; }
  const hit = parseCache.get(fp);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.data;
  const data = readJson(fp);
  parseCache.set(fp, { mtimeMs: st.mtimeMs, size: st.size, data });
  return data;
}

function scanVault() {
  const notes = new Map();
  const folders = new Map();
  const seenFiles = new Set();

  (function walk(dir, parentId) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }

    for (const entry of entries) {
      if (entry.name.startsWith('.') && entry.name !== META_FILE) continue;
      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') continue;
        const metaPath = path.join(full, META_FILE);
        let meta = readJson(metaPath);
        // Adopt folders created by hand (mkdir / Finder / git checkout): the
        // directory tree is the truth, so a bare directory becomes a folder.
        if (!meta || !meta.id || folders.has(meta.id)) {
          const now = new Date().toISOString();
          meta = { id: generateId(), name: entry.name, parentId: parentId, pinned: false, createdAt: now, updatedAt: now };
          try { writeJson(metaPath, meta); } catch { continue; }
        }
        meta = { ...meta, parentId: parentId };      // parent is derived from location, never trusted from disk
        folders.set(meta.id, { meta, dirPath: full });
        walk(full, meta.id);

      } else if (entry.name.endsWith('.json') && entry.name !== META_FILE) {
        const data = readNoteCached(full);
        if (!data || typeof data.id !== 'string' || notes.has(data.id)) continue;
        seenFiles.add(full);
        notes.set(data.id, { note: { ...data, folderId: parentId }, filePath: full, dirPath: dir });
      }
    }
  })(VAULT_DIR, null);

  for (const fp of parseCache.keys()) if (!seenFiles.has(fp)) parseCache.delete(fp);
  index = { notes, folders };
  dirty = false;
}

function ensureIndex() { if (dirty) scanVault(); }
function invalidate()  { dirty = true; }

function findNote(id) {
  ensureIndex();
  let hit = index.notes.get(id);
  if (!hit) { scanVault(); hit = index.notes.get(id); }     // self-heal after out-of-band edits
  return hit || null;
}

function findFolder(id) {
  ensureIndex();
  let hit = index.folders.get(id);
  if (!hit) { scanVault(); hit = index.folders.get(id); }
  return hit || null;
}

function dirForFolderId(folderId) {
  if (!folderId) return VAULT_DIR;
  const f = findFolder(folderId);
  return f ? f.dirPath : null;
}

function watchVault() {
  try {
    let timer = null;
    fs.watch(VAULT_DIR, { recursive: true }, () => {
      clearTimeout(timer);
      timer = setTimeout(invalidate, 150);
    }).on('error', () => {});
  } catch { /* recursive watch unsupported — lookups still self-heal on a miss */ }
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
        const dir = uniquePath(VAULT_DIR, sanitizeFolderName(f.name));
        fs.mkdirSync(dir, { recursive: true });
        const meta = {
          id: f.id, name: f.name, parentId: null, pinned: f.pinned || false,
          createdAt: f.createdAt || new Date().toISOString(),
          updatedAt: f.createdAt || new Date().toISOString(),
        };
        writeJson(path.join(dir, META_FILE), meta);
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

// ── Tasks are notes ───────────────────────────────────────────────────────────
// A task is an ordinary note file that carries a `task` object (status, priority,
// due date …). Its body — the whole write-up — is the note content, so it is
// readable and editable in the Notes app too. Every task note lives in one
// built-in vault folder (meta.system === 'tasks'), created on demand.

const LEGACY_TASKS_DIR = path.join(__dirname, 'tasks');       // old one-file-per-task store (migration source)
const COLUMNS_FILE     = path.join(__dirname, 'task-columns.json');
const DEFAULT_TASK     = { status: 'not_started', priority: '', dueDate: '', assignee: '', taskType: 'task', effortLevel: '' };

function tasksFolder() {
  ensureIndex();
  for (const h of index.folders.values()) if (h.meta.system === 'tasks') return h;
  const now = new Date().toISOString();
  const dir = uniquePath(VAULT_DIR, 'Tasks');
  fs.mkdirSync(dir, { recursive: true });
  const meta = { id: generateId(), name: 'Tasks', parentId: null, pinned: true, system: 'tasks', createdAt: now, updatedAt: now };
  writeJson(path.join(dir, META_FILE), meta);
  scanVault();
  return index.folders.get(meta.id);
}

// Only accept the shapes the UI produces; anything else is dropped or defaulted.
function sanitizeTask(input, base = DEFAULT_TASK) {
  const t = { ...DEFAULT_TASK, ...base };
  const str = (v, max) => String(v ?? '').trim().slice(0, max);
  if ('status' in input)      t.status      = str(input.status, 64) || t.status;
  if ('priority' in input)    t.priority    = ['high', 'medium', 'low'].includes(input.priority) ? input.priority : '';
  if ('dueDate' in input)     t.dueDate     = /^\d{4}-\d{2}-\d{2}$/.test(input.dueDate || '') ? input.dueDate : '';
  if ('assignee' in input)    t.assignee    = str(input.assignee, 80);
  if ('taskType' in input)    t.taskType    = str(input.taskType, 40).replace(/[^\w -]/g, '') || t.taskType;
  if ('effortLevel' in input) t.effortLevel = ({ low: 'small', high: 'large' })[input.effortLevel] || (['small', 'medium', 'large'].includes(input.effortLevel) ? input.effortLevel : '');
  return t;
}

const escHtml = x => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// One-time: move tasks/<id>.json (the old separate store) into Tasks-folder notes.
// Same ids, so nothing dangles; originals stay on disk, a marker stops it re-running.
function migrateLegacyTasks() {
  const marker = path.join(LEGACY_TASKS_DIR, '.migrated-to-vault');
  if (!fs.existsSync(LEGACY_TASKS_DIR) || fs.existsSync(marker)) return;
  const files = fs.readdirSync(LEGACY_TASKS_DIR).filter(f => f.endsWith('.json'));
  if (!files.length) return;
  const dest = tasksFolder().dirPath;
  let moved = 0;
  for (const f of files) {
    const t = readJson(path.join(LEGACY_TASKS_DIR, f));
    if (!t || !t.id || index.notes.has(t.id)) continue;
    const body = (t.description || '').trim();
    const folderId = tasksFolder().meta.id;
    writeJson(path.join(dest, `${t.id}.json`), {
      id: t.id, title: t.title || 'Untitled task',
      content: body ? `<div>${escHtml(body).replace(/\r?\n/g, '<br>')}</div>` : '',
      color: null, tag: '', folderId, starred: false, archived: false, trashed: false,
      createdAt: t.createdAt || new Date().toISOString(), updatedAt: t.updatedAt || t.createdAt || new Date().toISOString(),
      task: sanitizeTask(t, DEFAULT_TASK),
    });
    moved++;
  }
  fs.writeFileSync(marker, `Migrated ${moved} task(s) into the vault Tasks folder on ${new Date().toISOString()}\n`);
  invalidate();
  console.log(`[Notes] Migrated ${moved} task(s) into vault/${path.basename(tasksFolder().dirPath)}/`);
}

// ── Startup ───────────────────────────────────────────────────────────────────

if (!fs.existsSync(VAULT_DIR)) migrateToVault();
fs.mkdirSync(VAULT_DIR, { recursive: true });
scanVault();
tasksFolder();
migrateLegacyTasks();
watchVault();

app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ── Notes API ─────────────────────────────────────────────────────────────────

const NOTE_FIELDS = ['title', 'content', 'color', 'tag', 'starred', 'archived', 'trashed', 'folderId'];

app.get('/api/notes', (_req, res) => {
  try {
    ensureIndex();
    const notes = [...index.notes.values()].map(h => h.note);
    notes.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
    res.json(notes);
  } catch { res.status(500).json({ error: 'Failed to read notes' }); }
});

app.get('/api/notes/:id', (req, res) => {
  const hit = findNote(req.params.id);
  if (!hit) return res.status(404).json({ error: 'Note not found' });
  res.json(hit.note);
});

app.post('/api/notes', (req, res) => {
  const { title, content } = req.body;
  if (!title && !content) return res.status(400).json({ error: 'Title or content is required' });

  const isTask = req.body.task && typeof req.body.task === 'object';
  // A task with no explicit folder goes to the built-in Tasks folder
  const folderId = req.body.folderId || (isTask ? tasksFolder().meta.id : null);
  const targetDir = dirForFolderId(folderId);
  if (!targetDir) return res.status(404).json({ error: 'Folder not found' });

  const id = generateId();
  const now = new Date().toISOString();
  const note = {
    id, title: title || 'Untitled', content: content || '',
    color: req.body.color || null, tag: req.body.tag || '',
    folderId,
    starred: false, archived: false, trashed: false,
    createdAt: now, updatedAt: now,
  };
  if (isTask) note.task = sanitizeTask(req.body.task);

  try {
    writeJson(path.join(targetDir, `${id}.json`), note);
    invalidate();
    res.status(201).json(note);
  } catch { res.status(500).json({ error: 'Failed to create note' }); }
});

app.put('/api/notes/:id', (req, res) => {
  const hit = findNote(req.params.id);
  if (!hit) return res.status(404).json({ error: 'Note not found' });

  const { note, filePath, dirPath } = hit;
  const patch = {};
  for (const k of NOTE_FIELDS) if (k in req.body) patch[k] = req.body[k];

  let newFolderId = ('folderId' in patch ? patch.folderId : note.folderId) || null;
  const updated = { ...note, ...patch, id: note.id, createdAt: note.createdAt, updatedAt: new Date().toISOString() };

  // `task: {…}` edits the task fields; `task: null` turns it back into a plain note.
  if ('task' in req.body) {
    if (req.body.task && typeof req.body.task === 'object') {
      updated.task = sanitizeTask(req.body.task, note.task || DEFAULT_TASK);
      // Becoming a task files the note in the Tasks folder (unless told otherwise)
      if (!note.task && !('folderId' in patch)) newFolderId = tasksFolder().meta.id;
    } else {
      delete updated.task;
    }
  }
  updated.folderId = newFolderId;

  try {
    const newDir = newFolderId === (note.folderId || null) ? dirPath : dirForFolderId(newFolderId);
    if (!newDir) return res.status(404).json({ error: 'Target folder not found' });

    if (newDir !== dirPath) {
      writeJson(path.join(newDir, `${note.id}.json`), updated);
      try { fs.unlinkSync(filePath); } catch {}
    } else {
      writeJson(filePath, updated);
    }
    invalidate();
    res.json(updated);
  } catch { res.status(500).json({ error: 'Failed to save note' }); }
});

app.delete('/api/notes/:id', (req, res) => {
  const hit = findNote(req.params.id);
  if (!hit) return res.status(404).json({ error: 'Note not found' });
  try { fs.unlinkSync(hit.filePath); } catch {}
  invalidate();
  res.json({ success: true });
});

// ── Folders API ───────────────────────────────────────────────────────────────

app.get('/api/folders', (_req, res) => {
  try {
    ensureIndex();
    const folders = [...index.folders.values()].map(h => h.meta);
    folders.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    res.json(folders);
  } catch { res.status(500).json({ error: 'Failed to read folders' }); }
});

app.post('/api/folders', (req, res) => {
  const { name, parentId = null, pinned = false } = req.body;
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Name is required' });

  const parentDir = dirForFolderId(parentId);
  if (!parentDir) return res.status(404).json({ error: 'Parent folder not found' });

  const id = generateId();
  const now = new Date().toISOString();
  const realPath = uniquePath(parentDir, sanitizeFolderName(name));

  try {
    fs.mkdirSync(realPath, { recursive: true });
    const folder = { id, name: String(name).trim(), parentId: parentId || null, pinned: !!pinned, createdAt: now, updatedAt: now };
    writeJson(path.join(realPath, META_FILE), folder);
    invalidate();
    res.status(201).json(folder);
  } catch { res.status(500).json({ error: 'Failed to create folder' }); }
});

// Rename, pin/unpin and — new — move a folder (change parentId) in one call.
app.put('/api/folders/:id', (req, res) => {
  const hit = findFolder(req.params.id);
  if (!hit) return res.status(404).json({ error: 'Folder not found' });

  const { meta, dirPath } = hit;
  const body = req.body || {};
  let finalDir = dirPath;
  const updated = { ...meta, updatedAt: new Date().toISOString() };

  try {
    // Move
    if ('parentId' in body && (body.parentId || null) !== (meta.parentId || null)) {
      const targetParentDir = dirForFolderId(body.parentId || null);
      if (!targetParentDir) return res.status(404).json({ error: 'Target folder not found' });
      if (isInside(targetParentDir, dirPath)) return res.status(400).json({ error: 'Cannot move a folder into itself' });
      const dest = uniquePath(targetParentDir, path.basename(dirPath));
      fs.renameSync(dirPath, dest);
      finalDir = dest;
      updated.parentId = body.parentId || null;
    }

    // Rename
    if (typeof body.name === 'string' && body.name.trim() && body.name.trim() !== meta.name) {
      updated.name = body.name.trim();
      const parentDir = path.dirname(finalDir);
      const base = sanitizeFolderName(updated.name);
      if (base !== path.basename(finalDir)) {
        const dest = uniquePath(parentDir, base);
        fs.renameSync(finalDir, dest);
        finalDir = dest;
      }
    }

    if ('pinned' in body) updated.pinned = !!body.pinned;

    writeJson(path.join(finalDir, META_FILE), updated);
    invalidate();
    res.json(updated);
  } catch { res.status(500).json({ error: 'Failed to update folder' }); }
});

// Deleting a folder never destroys content: everything inside (notes, sub-folders,
// any other files) is lifted into the folder's parent, then the empty shell is removed.
app.delete('/api/folders/:id', (req, res) => {
  const hit = findFolder(req.params.id);
  if (!hit) return res.status(404).json({ error: 'Folder not found' });

  const { meta, dirPath } = hit;
  if (meta.system) return res.status(400).json({ error: 'The Tasks folder is built in and can’t be deleted' });
  const parentId = meta.parentId || null;
  const parentDir = path.dirname(dirPath);
  let moved = 0;

  try {
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      if (entry.name === META_FILE) continue;
      const src = path.join(dirPath, entry.name);
      if (entry.name === '.DS_Store') { fs.rmSync(src, { force: true }); continue; }

      if (entry.isDirectory()) {
        const dst = uniquePath(parentDir, entry.name);
        fs.renameSync(src, dst);
        const m = readJson(path.join(dst, META_FILE));
        if (m) writeJson(path.join(dst, META_FILE), { ...m, parentId });
        moved++;
      } else if (entry.name.endsWith('.json')) {
        const data = readJson(src);
        if (data && data.id) {
          const dst = path.join(parentDir, entry.name);
          writeJson(fs.existsSync(dst) ? uniquePath(parentDir, path.basename(entry.name, '.json'), '.json') : dst, { ...data, folderId: parentId });
          fs.unlinkSync(src);
          moved++;
          continue;
        }
        fs.renameSync(src, uniquePath(parentDir, path.basename(entry.name, '.json'), '.json'));
      } else {
        const ext = path.extname(entry.name);
        fs.renameSync(src, uniquePath(parentDir, path.basename(entry.name, ext), ext));
      }
    }
    if (fs.readdirSync(dirPath).some(n => n !== META_FILE)) throw new Error('folder not empty');
    fs.rmSync(path.join(dirPath, META_FILE), { force: true });
    fs.rmdirSync(dirPath);
    invalidate();
    res.json({ success: true, movedTo: parentId, moved });
  } catch { invalidate(); res.status(500).json({ error: 'Failed to delete folder' }); }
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

// ── Task board columns (statuses) ────────────────────────────────────────────
// Task data itself lives in the notes API (notes with a `task` field). Only the
// ordered list of statuses is kept separately, so it survives clearing the browser.

const DEFAULT_COLUMNS = [
  { id: 'not_started', label: 'Not started', dot: '#9ca3af', isDefault: true },
  { id: 'in_progress', label: 'In progress', dot: '#3b82f6', isDefault: true },
  { id: 'done',        label: 'Done',        dot: '#22c55e', isDefault: true },
];

app.get('/api/task-columns', (_req, res) => {
  const saved = readJson(COLUMNS_FILE);
  res.json(Array.isArray(saved) && saved.length ? saved : DEFAULT_COLUMNS);
});

app.put('/api/task-columns', (req, res) => {
  const cols = Array.isArray(req.body) ? req.body : null;
  if (!cols || !cols.length || cols.length > 24) return res.status(400).json({ error: 'Invalid columns' });
  const clean = cols.map(c => ({
    id: String(c.id || '').replace(/[^\w-]/g, '').slice(0, 64),
    label: String(c.label || '').trim().slice(0, 40) || 'Untitled',
    dot: /^#[0-9a-f]{3,8}$/i.test(c.dot || '') ? c.dot : '#9ca3af',
    isDefault: !!c.isDefault,
  })).filter(c => c.id);
  if (!clean.some(c => c.id === 'done')) return res.status(400).json({ error: 'A "done" column is required' });
  writeJson(COLUMNS_FILE, clean);
  res.json(clean);
});

app.listen(PORT, () => {
  console.log(`Notes app running at http://localhost:${PORT}`);
});
