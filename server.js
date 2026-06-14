const http = require('http');
const fs = require('fs');
const path = require('path');

const DATA_DIR = './daily_challenges';
const COMPILED_PATH = path.join(__dirname, 'compiled_players.json');
const PORT = 3456;
const HOST = '0.0.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

function send(res, code, data, type) {
  res.writeHead(code, {
    'Content-Type': type || 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(typeof data === 'string' ? data : JSON.stringify(data));
}

function sendJSON(res, code, data) {
  send(res, code, JSON.stringify(data, null, 2), 'application/json; charset=utf-8');
}

function getFiles() {
  return fs.readdirSync(DATA_DIR)
    .filter(f => f.endsWith('.json'))
    .sort((a, b) => parseInt(a) - parseInt(b))
    .map(f => ({
      name: f,
      id: parseInt(f.replace('.json', '')),
      path: path.join(DATA_DIR, f),
    }));
}

// ============ COMPILE PLAYERS ============
function compilePlayers() {
  const files = getFiles();
  const playersMap = {}; // id -> player data
  const remitMap = {};   // challengeId -> [remit flat]

  for (const f of files) {
    const raw = JSON.parse(fs.readFileSync(f.path, 'utf-8'));
    const gameData = raw.gameData || {};
    const players = gameData.players || [];
    const remit = gameData.remit || [];
    const remitFlat = remit.flat();
    remitMap[f.id] = remitFlat;

    for (const p of players) {
      const pid = p.id;
      if (!pid) continue;
      if (!playersMap[pid]) {
        playersMap[pid] = {
          id: pid,
          f: p.f || '',
          g: p.g || '',
          challenges: {},
        };
      }
      // If name differs, prefer non-empty
      if (p.f && !playersMap[pid].f) playersMap[pid].f = p.f;
      if (p.g && !playersMap[pid].g) playersMap[pid].g = p.g;
      // Overwrite with longer/more complete name
      if (p.f && p.f.length > playersMap[pid].f.length) playersMap[pid].f = p.f;
      if (p.g && p.g.length > playersMap[pid].g.length) playersMap[pid].g = p.g;

      playersMap[pid].challenges[f.id] = {
        v: p.v || [],
        p: p.p || '',
      };
    }
  }

  return {
    compiledAt: new Date().toISOString(),
    totalPlayers: Object.keys(playersMap).length,
    totalChallenges: files.length,
    players: Object.fromEntries(
      Object.entries(playersMap).sort(([, a], [, b]) => {
        const nameA = (a.g + ' ' + a.f).trim().toLowerCase();
        const nameB = (b.g + ' ' + b.f).trim().toLowerCase();
        return nameA.localeCompare(nameB, 'ar');
      })
    ),
    remitMap,
  };
}

function saveCompiled() {
  const data = compilePlayers();
  fs.writeFileSync(COMPILED_PATH, JSON.stringify(data, null, 2), 'utf-8');
  return data;
}

function loadCompiled() {
  if (fs.existsSync(COMPILED_PATH)) {
    try {
      return JSON.parse(fs.readFileSync(COMPILED_PATH, 'utf-8'));
    } catch {}
  }
  return saveCompiled();
}

// ============ SAVE PLAYER EDITS BACK TO FILES ============
function applyPlayerEdits(compiledData) {
  const files = getFiles();
  const fileMap = {};
  for (const f of files) {
    fileMap[f.id] = JSON.parse(fs.readFileSync(f.path, 'utf-8'));
  }

  for (const [pidStr, playerData] of Object.entries(compiledData.players)) {
    const pid = Number(pidStr);
    const challenges = playerData.challenges || {};

    for (const [chIdStr, chData] of Object.entries(challenges)) {
      const chId = Number(chIdStr);
      if (!fileMap[chId]) continue;

      const gameData = fileMap[chId].gameData || {};
      const players = gameData.players || [];
      const idx = players.findIndex(p => p.id === pid);
      if (idx === -1) continue;

      const target = players[idx];
      if (playerData.f) target.f = playerData.f;
      if (playerData.g !== undefined) target.g = playerData.g;
      if (chData.v !== undefined) target.v = chData.v;
      if (chData.p !== undefined) {
        if (chData.p) target.p = chData.p;
        else delete target.p;
      }

      fileMap[chId].gameData.players[idx] = target;
    }
  }

  // Write all modified files
  for (const f of files) {
    const existing = JSON.parse(fs.readFileSync(f.path, 'utf-8'));
    const updated = fileMap[f.id];
    if (JSON.stringify(existing) !== JSON.stringify(updated)) {
      fs.writeFileSync(f.path, JSON.stringify(updated, null, 2), 'utf-8');
    }
  }

  // Recompile and save
  return saveCompiled();
}

// ============ HTTP SERVER ============
const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const parts = url.pathname.split('/').filter(Boolean);

  // API: List challenge files
  if (req.method === 'GET' && url.pathname === '/api/files') {
    const files = getFiles();
    return sendJSON(res, 200, { files: files.map(f => ({ name: f.name, id: f.id })) });
  }

  // API: Get challenge file content
  if (req.method === 'GET' && url.pathname.startsWith('/api/files/')) {
    const fileName = parts[2];
    const filePath = path.join(DATA_DIR, fileName);
    if (!fs.existsSync(filePath)) return sendJSON(res, 404, { error: 'File not found' });
    const content = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return sendJSON(res, 200, { fileName, ...content });
  }

  // API: Save challenge file
  if (req.method === 'POST' && url.pathname.startsWith('/api/files/')) {
    const fileName = parts[2];
    const filePath = path.join(DATA_DIR, fileName);
    if (!fs.existsSync(filePath)) return sendJSON(res, 404, { error: 'File not found' });

    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const data = JSON.parse(body);
        const existing = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        const merged = {
          gameData: {
            remit: data.gameData?.remit ?? existing.gameData.remit,
            players: data.gameData?.players ?? existing.gameData.players,
          }
        };
        const full = { ...data, gameData: merged.gameData };
        fs.writeFileSync(filePath, JSON.stringify(full, null, 2), 'utf-8');
        return sendJSON(res, 200, { success: true, fileName });
      } catch (e) {
        return sendJSON(res, 400, { error: 'Invalid JSON: ' + e.message });
      }
    });
    return;
  }

  // API: Compile all players
  if (req.method === 'POST' && url.pathname === '/api/players/compile') {
    const data = saveCompiled();
    return sendJSON(res, 200, data);
  }

  // API: Get compiled players
  if (req.method === 'GET' && url.pathname === '/api/players/compiled') {
    const data = loadCompiled();
    return sendJSON(res, 200, data);
  }

  // API: Save player edits (write back to individual challenge files)
  if (req.method === 'POST' && url.pathname === '/api/players/save') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const compiledData = JSON.parse(body);
        const result = applyPlayerEdits(compiledData);
        return sendJSON(res, 200, { success: true, ...result });
      } catch (e) {
        return sendJSON(res, 400, { error: 'Save failed: ' + e.message });
      }
    });
    return;
  }

  // Serve static files
  let filePath = path.join(__dirname, 'public', url.pathname === '/' ? 'index.html' : url.pathname);
  if (!fs.existsSync(filePath)) {
    filePath = path.join(__dirname, 'public', 'players.html');
  }

  const ext = path.extname(filePath);
  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    send(res, 200, content, MIME[ext] || 'text/html; charset=utf-8');
  } catch {
    // Fallback: serve index
    const fallback = path.join(__dirname, 'public', 'index.html');
    if (fs.existsSync(fallback)) {
      const content = fs.readFileSync(fallback, 'utf-8');
      return send(res, 200, content, 'text/html; charset=utf-8');
    }
    sendJSON(res, 404, { error: 'Not found' });
  }
});

// Pre-compile on startup
try {
  saveCompiled();
  console.log('✅ Players compiled on startup');
} catch (e) {
  console.error('⚠️ Initial compile failed:', e.message);
}

server.listen(PORT, HOST, () => {
  console.log(`📸 Dashboard: http://localhost:${PORT}/`);
  console.log(`👥 Players:  http://localhost:${PORT}/players.html`);
  console.log(`📁 Data: ${DATA_DIR} (${getFiles().length} files)`);
});
