#!/usr/bin/env node
'use strict';
// KILLER — serveur HTTP sans dépendance. Stockage : un fichier JSON (data/store.json).

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const game = require('./lib/game');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = process.env.KILLER_DATA_DIR ? path.resolve(process.env.KILLER_DATA_DIR) : path.join(ROOT, 'data');
const STORE_FILE = path.join(DATA_DIR, 'store.json');
const CONFIG_FILE = path.join(ROOT, 'config.json');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const MAX_BODY = 200 * 1024;

function loadAdminCode() {
  if (process.env.KILLER_ADMIN_CODE) return { code: String(process.env.KILLER_ADMIN_CODE), source: 'env' };
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      if (cfg && typeof cfg.adminCode === 'string' && cfg.adminCode.length >= 3) return { code: cfg.adminCode, source: 'config.json' };
    }
  } catch (e) { console.warn('config.json illisible : ' + e.message); }
  const code = String(crypto.randomInt(100000, 1000000));
  try {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({ adminCode: code }, null, 2) + '\n', { mode: 0o600 });
    return { code, source: 'config.json (créé)' };
  } catch (e) {
    return { code, source: 'mémoire seulement (config.json non inscriptible)' };
  }
}
const admin = loadAdminCode();

function saveState(s) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = STORE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 1));
  fs.renameSync(tmp, STORE_FILE);
}

function loadState() {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const s = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
      if (s && s.v === 1 && Array.isArray(s.players) && Array.isArray(s.pool)) {
        // migration douce des parties créées avant le mode action + mot
        if (!s.settings) s.settings = {};
        if (!s.settings.mode) s.settings.mode = 'classique';
        if (!Array.isArray(s.words) || !s.words.length) s.words = game.DEFAULT_WORDS.slice();
        return s;
      }
    }
  } catch (e) {
    console.warn('store.json illisible (' + e.message + ') : copie de sauvegarde puis nouvelle partie.');
    try { fs.copyFileSync(STORE_FILE, STORE_FILE + '.corrupt-' + Date.now()); } catch (e2) {}
  }
  const s = game.defaultState(Date.now());
  saveState(s);
  return s;
}

let state = loadState();

function adminRequired(code) {
  if (String(code == null ? '' : code) !== admin.code) {
    const e = new game.GameError('BAD_CODE', "Code administrateur incorrect.");
    e.status = 403;
    throw e;
  }
}

// ---------- session joueur : cookie HttpOnly ----------
const SID_COOKIE = 'killer_sid';
const SID_MAX_AGE = 12 * 3600; // 12 heures, le temps d'une soirée

function parseCookies(req) {
  const out = {};
  const raw = req && req.headers ? req.headers.cookie : '';
  if (!raw) return out;
  String(raw).split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i < 0) return;
    const k = part.slice(0, i).trim();
    if (!k) return;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch (e) { out[k] = part.slice(i + 1).trim(); }
  });
  return out;
}
function sidCookieHeader(sid, secure) {
  return SID_COOKIE + '=' + sid + '; Max-Age=' + SID_MAX_AGE + '; Path=/; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : '');
}
function clearSidCookieHeader(secure) {
  return SID_COOKIE + '=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : '');
}
// Le joueur est identifié par le jeton de son cookie, jamais par un identifiant envoyé dans le corps de la requête.
function sessionRequired() {
  const e = new game.GameError('SESSION', "Session introuvable : utilise le même téléphone que celui de ton inscription.");
  e.status = 401;
  return e;
}

function handleApi(msg, ctx) {
  ctx = ctx || { token: '', secure: false };
  const now = Date.now();
  const action = msg && msg.action;
  switch (action) {
    case 'sync': {
      if (game.tick(state, now)) saveState(state);
      let view = null, gone = false;
      if (ctx.token) {
        const p = game.playerByToken(state, ctx.token);
        if (p) view = game.viewFor(state, p, now); else { gone = true; ctx.clearSid = true; }
      }
      return { ok: true, pub: game.pubState(state, now), view, gone };
    }
    case 'join': {
      const p = game.join(state, msg.name, now);
      saveState(state);
      ctx.setSid = p.sid; // le cookie HttpOnly est posé par la réponse
      return { ok: true, playerId: p.id, emoji: p.emoji, pub: game.pubState(state, now), view: game.viewFor(state, p, now) };
    }
    case 'me': {
      // La session seule fait foi : plus d'entrée dans la partie par simple saisie d'un prénom.
      if (game.tick(state, now)) saveState(state);
      const p = game.playerByToken(state, ctx.token);
      if (!p) { ctx.clearSid = !!ctx.token; throw sessionRequired(); }
      return { ok: true, playerId: p.id, pub: game.pubState(state, now), view: game.viewFor(state, p, now) };
    }
    case 'kill': {
      const me = game.playerByToken(state, ctx.token);
      if (!me) throw sessionRequired();
      const r = game.kill(state, { playerId: me.id, victimId: msg.victimId, victimName: msg.victimName, word: msg.word }, now);
      saveState(state);
      return { ok: true, pub: game.pubState(state, now), view: r.view, result: { outcome: r.outcome, bonus: r.bonus, word: r.word, victimName: r.victimName } };
    }
    case 'admin_sync': {
      adminRequired(msg.code);
      if (game.tick(state, now)) saveState(state);
      return { ok: true, admin: game.adminState(state, now) };
    }
    case 'admin_launch': {
      adminRequired(msg.code);
      game.launch(state, now);
      saveState(state);
      return { ok: true, admin: game.adminState(state, now) };
    }
    case 'admin_extend': {
      adminRequired(msg.code);
      game.extend(state, msg.minutes, now);
      saveState(state);
      return { ok: true, admin: game.adminState(state, now) };
    }
    case 'admin_deadline': {
      adminRequired(msg.code);
      const dl = game.setDeadline(state, msg.at, now);
      saveState(state);
      return { ok: true, admin: game.adminState(state, now), deadline: dl };
    }
    case 'admin_reset': {
      adminRequired(msg.code);
      state = game.reset(state, now, msg.minutes, msg.mode);
      saveState(state);
      return { ok: true, admin: game.adminState(state, now) };
    }
    case 'admin_undo': {
      adminRequired(msg.code);
      game.undoLast(state, now);
      saveState(state);
      return { ok: true, admin: game.adminState(state, now) };
    }
    case 'admin_remove': {
      adminRequired(msg.code);
      game.removePlayer(state, msg.playerId, now);
      saveState(state);
      return { ok: true, admin: game.adminState(state, now) };
    }
    case 'admin_pool': {
      adminRequired(msg.code);
      game.setPool(state, msg.pool);
      saveState(state);
      return { ok: true, admin: game.adminState(state, now) };
    }
    case 'admin_words': {
      adminRequired(msg.code);
      game.setWords(state, msg.words);
      saveState(state);
      return { ok: true, admin: game.adminState(state, now) };
    }
    case 'admin_kill': {
      adminRequired(msg.code);
      const r = game.kill(state, { playerId: msg.killerId, victimId: msg.victimId, word: msg.word }, now);
      saveState(state);
      return { ok: true, admin: game.adminState(state, now), result: { outcome: r.outcome, bonus: r.bonus, word: r.word, victimName: r.victimName } };
    }
    case 'admin_end': {
      adminRequired(msg.code);
      game.endGame(state, now);
      saveState(state);
      return { ok: true, admin: game.adminState(state, now) };
    }
    default: {
      const e = new game.GameError('UNKNOWN_ACTION', "Action inconnue.");
      e.status = 404;
      throw e;
    }
  }
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' };

function sendJson(res, status, obj, extraHeaders) {
  const body = Buffer.from(JSON.stringify(obj));
  const headers = Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' }, extraHeaders || {});
  res.writeHead(status, headers);
  res.end(body);
}

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  if (rel === '/admin' || rel === '/admin/') rel = '/admin.html';
  let decoded;
  try { decoded = decodeURIComponent(rel); } catch (e) { decoded = rel; }
  const file = path.normalize(path.join(PUBLIC_DIR, decoded));
  if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); res.end('Interdit'); return; }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Introuvable'); return; }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-cache' });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  let pathname;
  try { pathname = new URL(req.url, 'http://localhost').pathname; } catch (e) { res.writeHead(400); res.end(); return; }
  if (pathname === '/api') {
    if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: { code: 'METHOD', message: 'Méthode non autorisée.' } }); return; }
    let raw = '', size = 0, tooBig = false;
    req.on('data', c => { size += c.length; if (size > MAX_BODY) { tooBig = true; } else { raw += c; } });
    req.on('end', () => {
      if (tooBig) { sendJson(res, 413, { ok: false, error: { code: 'TOO_BIG', message: 'Requête trop volumineuse.' } }); return; }
      let msg;
      try { msg = JSON.parse(raw || '{}'); } catch (e) { sendJson(res, 400, { ok: false, error: { code: 'BAD_JSON', message: 'Requête illisible.' } }); return; }
      const ctx = { token: parseCookies(req)[SID_COOKIE] || '', secure: !!req.socket.encrypted || String(req.headers['x-forwarded-proto'] || '') === 'https' };
      try {
        const out = handleApi(msg, ctx);
        const extra = {};
        if (ctx.setSid) extra['Set-Cookie'] = sidCookieHeader(ctx.setSid, ctx.secure);
        else if (ctx.clearSid) extra['Set-Cookie'] = clearSidCookieHeader(ctx.secure);
        sendJson(res, 200, out, extra);
      } catch (e) {
        if (e instanceof game.GameError) { sendJson(res, e.status || 400, { ok: false, error: { code: e.code, message: e.message } }); return; }
        console.error(e);
        sendJson(res, 500, { ok: false, error: { code: 'SERVER', message: 'Erreur interne du serveur.' } });
      }
    });
    req.on('error', () => {});
    return;
  }
  if (req.method === 'GET' || req.method === 'HEAD') { serveStatic(req, res, pathname); return; }
  res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Méthode non autorisée');
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') console.error('Le port ' + PORT + ' est déjà utilisé. Essayez : PORT=3001 node server.js');
  else console.error(err);
  process.exit(1);
});

setInterval(() => {
  try { if (game.tick(state, Date.now())) saveState(state); } catch (e) { console.error(e); }
}, 1000);

server.listen(PORT, HOST, () => {
  const lan = [];
  try {
    const ifaces = os.networkInterfaces();
    Object.keys(ifaces).forEach(k => (ifaces[k] || []).forEach(i => { if (i.family === 'IPv4' && !i.internal) lan.push(i.address); }));
  } catch (e) { /* liste des interfaces indisponible sur ce système */ }
  console.log('');
  console.log('  🔪 KILLER est lancé');
  console.log('  ------------------------------------------');
  console.log('  Sur cet ordinateur    : http://localhost:' + PORT);
  lan.forEach(a => console.log('  Sur les téléphones    : http://' + a + ':' + PORT + '   (même Wi-Fi)'));
  console.log('  Espace animateur      : http://localhost:' + PORT + '/admin');
  console.log('  Code administrateur   : ' + admin.code + '   [' + admin.source + ']');
  console.log('  Données JSON          : ' + STORE_FILE);
  console.log('');
});
