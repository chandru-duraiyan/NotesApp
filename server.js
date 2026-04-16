const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const NOTES_DIR = path.join(__dirname, 'notes');

// Load shared port config
const sharedConfig = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
const PORT = sharedConfig.ports?.NotesApp ?? 3001;

// Ensure notes directory exists
if (!fs.existsSync(NOTES_DIR)) {
  fs.mkdirSync(NOTES_DIR, { recursive: true });
}

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Helper: generate unique ID
function generateId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

// Helper: read note file
function readNote(id) {
  const filePath = path.join(NOTES_DIR, `${id}.json`);
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

// Helper: write note file
function writeNote(id, data) {
  const filePath = path.join(NOTES_DIR, `${id}.json`);
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
}

// GET all notes
app.get('/api/notes', (req, res) => {
  try {
    const files = fs.readdirSync(NOTES_DIR).filter(f => f.endsWith('.json'));
    const notes = files.map(file => {
      const id = file.replace('.json', '');
      return readNote(id);
    }).filter(Boolean);

    // Sort by updatedAt descending
    notes.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
    res.json(notes);
  } catch (err) {
    res.status(500).json({ error: 'Failed to read notes' });
  }
});

// GET single note
app.get('/api/notes/:id', (req, res) => {
  const note = readNote(req.params.id);
  if (!note) return res.status(404).json({ error: 'Note not found' });
  res.json(note);
});

// POST create note
app.post('/api/notes', (req, res) => {
  const { title, content, color } = req.body;
  if (!title && !content) {
    return res.status(400).json({ error: 'Title or content is required' });
  }

  const id = generateId();
  const now = new Date().toISOString();
  const note = {
    id,
    title: title || 'Untitled',
    content: content || '',
    color: color || '#ffffff',
    createdAt: now,
    updatedAt: now
  };

  writeNote(id, note);
  res.status(201).json(note);
});

// PUT update note
app.put('/api/notes/:id', (req, res) => {
  const existing = readNote(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Note not found' });

  const { title, content, color } = req.body;
  const updated = {
    ...existing,
    title: title !== undefined ? title : existing.title,
    content: content !== undefined ? content : existing.content,
    color: color !== undefined ? color : existing.color,
    updatedAt: new Date().toISOString()
  };

  writeNote(req.params.id, updated);
  res.json(updated);
});

// DELETE note
app.delete('/api/notes/:id', (req, res) => {
  const filePath = path.join(NOTES_DIR, `${req.params.id}.json`);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'Note not found' });
  }
  fs.unlinkSync(filePath);
  res.json({ success: true });
});

// ── Tasks API ────────────────────────────────────────────────────────────────
const TASKS_DIR = path.join(__dirname, 'tasks');
if (!fs.existsSync(TASKS_DIR)) fs.mkdirSync(TASKS_DIR, { recursive: true });

function readTask(id) {
  const fp = path.join(TASKS_DIR, `${id}.json`);
  if (!fs.existsSync(fp)) return null;
  return JSON.parse(fs.readFileSync(fp, 'utf-8'));
}

function writeTask(id, data) {
  fs.writeFileSync(path.join(TASKS_DIR, `${id}.json`), JSON.stringify(data, null, 2), 'utf-8');
}

app.get('/api/tasks', (_req, res) => {
  try {
    const tasks = fs.readdirSync(TASKS_DIR)
      .filter(f => f.endsWith('.json'))
      .map(f => readTask(f.replace('.json', '')))
      .filter(Boolean);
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
    id,
    title:       req.body.title       || 'New task',
    status:      req.body.status      || 'not_started',
    assignee:    req.body.assignee    || '',
    dueDate:     req.body.dueDate     || '',
    priority:    req.body.priority    || 'medium',
    taskType:    req.body.taskType    || 'feature_request',
    description: req.body.description || '',
    effortLevel: req.body.effortLevel || 'medium',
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
