'use strict';
// Test de bout en bout : lance le vrai serveur sur un port libre et déroule une partie via l'API HTTP.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');

const ROOT = path.join(__dirname, '..');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function startServer() {
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'killer-data-'));
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: Object.assign({}, process.env, { PORT: String(port), HOST: '127.0.0.1', KILLER_DATA_DIR: dataDir, KILLER_ADMIN_CODE: 'code-de-test' }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  child.stdout.on('data', d => { out += d.toString(); });
  child.stderr.on('data', d => { out += d.toString(); });
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(base + '/api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'sync' }) }); if (r.ok) break; } catch (e) {}
    await sleep(50);
  }
  return { child, base, dataDir, getOut: () => out };
}
async function api(base, action, payload, cookie) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers.Cookie = cookie;
  const r = await fetch(base + '/api', { method: 'POST', headers, body: JSON.stringify(Object.assign({ action }, payload || {})) });
  const j = await r.json();
  j._status = r.status;
  const sc = r.headers.get('set-cookie');
  if (sc) { j._setCookie = sc; j._cookie = sc.split(';')[0]; }
  return j;
}

test('bout en bout : inscription, lancement, éliminations, héritage, classement', async () => {
  const srv = await startServer();
  try {
    const base = srv.base;
    // pages servies
    const home = await fetch(base + '/');
    assert.equal(home.status, 200);
    assert.match(await home.text(), /KILLER/);
    const adminPage = await fetch(base + '/admin');
    assert.equal(adminPage.status, 200);
    assert.match(await adminPage.text(), /espace animateur/i);
    // fichier de données inaccessible en HTTP
    assert.equal((await fetch(base + '/data/store.json')).status, 404);

    // inscription de 4 joueurs : chacune reçoit un cookie de session HttpOnly et un emoji
    const ids = {};
    const cookies = {};
    const emojis = new Set();
    for (const n of ['Camille', 'Léa', 'Tom', 'Yanis']) {
      const r = await api(base, 'join', { name: n });
      assert.equal(r.ok, true, JSON.stringify(r));
      ids[n] = r.playerId;
      cookies[n] = r._cookie;
      assert.match(r._cookie, /^killer_sid=[a-f0-9]{48}$/, 'cookie de session opaque');
      assert.match(r._setCookie, /HttpOnly/);
      assert.match(r._setCookie, /SameSite=Lax/);
      assert.notEqual(r._cookie, 'killer_sid=' + r.playerId, 'le cookie n\'est pas l\'identifiant public');
      assert.ok(r.view.emoji, 'chaque joueur reçoit un emoji');
      emojis.add(r.view.emoji);
      assert.equal(r.view.name, n);
      assert.equal(r.view.targetName, null, 'pas de cible pendant les inscriptions');
    }
    assert.equal(emojis.size, 4, 'les emojis sont distincts entre joueurs');
    assert.ok(!JSON.stringify((await api(base, 'sync', {})).pub).includes('sid'), 'le jeton de session ne fuit jamais dans l\'état public');
    const dup = await api(base, 'join', { name: 'camille' });
    assert.equal(dup.ok, false);
    assert.equal(dup.error.code, 'NAME_TAKEN');

    // la partie n'a pas encore commencé : kill refusé
    const early = await api(base, 'kill', { victimId: ids.Léa }, cookies.Camille);
    assert.equal(early.ok, false);
    assert.equal(early.error.code, 'NOT_RUNNING');
    // sans cookie, aucun droit : ni par playerId, ni par prénom
    const noCookie = await api(base, 'sync', { playerId: ids.Camille });
    assert.equal(noCookie.view, null);
    const byName = await api(base, 'me', { name: 'Camille' });
    assert.equal(byName.ok, false);
    assert.equal(byName._status, 401);
    assert.equal(byName.error.code, 'SESSION');

    // admin : mauvais code refusé, bon code accepté
    assert.equal((await api(base, 'admin_sync', { code: 'mauvais' }))._status, 403);
    const st = await api(base, 'admin_sync', { code: 'code-de-test' });
    assert.equal(st.ok, true);
    assert.equal(st.admin.phase, 'inscription');
    assert.equal(st.admin.players.length, 4);
    // les cibles ne fuient pas dans l'état public
    const pub = await api(base, 'sync', {});
    const rawPub = JSON.stringify(pub.pub);
    assert.ok(!rawPub.includes('targetId') && !rawPub.includes('mission') && !rawPub.includes('pool'), 'aucune fuite de cible ou de mission dans l\'état public');
    assert.ok(pub.pub.roster.every(p => !('targetId' in p) && !('mission' in p)));

    // lancement par l'animateur (moins de joueurs que le minimum → refus)
    // (ici 4 joueurs, donc OK)
    const launched = await api(base, 'admin_launch', { code: 'code-de-test' });
    assert.equal(launched.ok, true);
    assert.equal(launched.admin.phase, 'jeu');

    // chaque joueur voit sa cible et sa mission
    const views = {};
    const targets = {};
    for (const n of Object.keys(ids)) {
      const r = await api(base, 'sync', {}, cookies[n]);
      assert.equal(r.ok, true);
      assert.ok(r.view.targetName && r.view.mission);
      views[n] = r.view;
      targets[n] = r.view.targetName;
    }
    // cibles = un cycle sans doublon
    assert.deepEqual(Object.values(targets).sort(), Object.keys(ids).sort());

    // mauvais kill refusé
    const me = 'Camille';
    const wrong = Object.keys(ids).find(n => n !== me && n !== targets[me]);
    const bad = await api(base, 'kill', { victimId: ids[wrong] }, cookies[me]);
    assert.equal(bad.ok, false);
    assert.equal(bad.error.code, 'NOT_TARGET');

    // bon kill : héritage
    const firstVictim = targets[me];
    const ok1 = await api(base, 'kill', { victimId: ids[firstVictim] }, cookies[me]);
    assert.equal(ok1.ok, true);
    assert.equal(ok1.result.outcome, 'inherit');
    assert.equal(ok1.view.targetName, targets[firstVictim], 'hérite de la cible de la victime');
    assert.equal(ok1.view.mission, views[firstVictim].mission, 'hérite de la mission de la victime');
    assert.equal(ok1.view.points, 1);

    // la victime est éliminée et ne peut plus jouer
    const vv = await api(base, 'sync', {}, cookies[firstVictim]);
    assert.equal(vv.view.alive, false);
    assert.equal(vv.view.killedByName, me);
    const dead = await api(base, 'kill', { victimId: ids[targets[firstVictim]] }, cookies[firstVictim]);
    assert.equal(dead.ok, false);
    assert.equal(dead.error.code, 'DEAD');

    // on termine la partie en tuant jusqu'au bout, en restant dans les règles
    let guard = 0, lastResult = null;
    while (guard++ < 10) {
      const a = await api(base, 'admin_sync', { code: 'code-de-test' });
      if (a.admin.phase !== 'jeu') break;
      const alive = a.admin.players.filter(p => p.alive);
      const k = alive[0];
      const kName = Object.keys(ids).find(n => ids[n] === k.id);
      lastResult = await api(base, 'kill', { victimId: k.targetId }, cookies[kName]);
      assert.equal(lastResult.ok, true, JSON.stringify(lastResult));
    }
    assert.ok(lastResult);
    const fin = await api(base, 'sync', {});
    assert.equal(fin.pub.phase, 'fini');
    const board = fin.pub.leaderboard;
    assert.equal(board.length, 4);
    assert.ok(board[0].winner);
    assert.equal(board[0].points, board[0].kills + 2, 'le vainqueur a le bonus de 2 points');
    assert.ok(board[0].killList.some(k => k.bonus), 'le bonus est marqué sur le kill de son assassin');
    assert.equal(board.reduce((n, r) => n + r.kills, 0), 3, '3 éliminations en tout');
    // le classement public liste les personnes tuées
    assert.ok(board.some(r => r.victims.length > 0));

    // annulation par l'animateur : on revient à l'état d'avant la dernière élimination
    const undo = await api(base, 'admin_undo', { code: 'code-de-test' });
    assert.equal(undo.ok, true);
    assert.equal(undo.admin.phase, 'jeu');
    assert.equal(undo.admin.players.filter(p => p.alive).length, 2);

    // persistance : le fichier JSON existe et contient la partie
    const file = path.join(srv.dataDir, 'store.json');
    assert.ok(fs.existsSync(file));
    const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(disk.v, 1);
    assert.equal(disk.players.length, 4);

    // réinitialisation
    const reset = await api(base, 'admin_reset', { code: 'code-de-test', minutes: 3 });
    assert.equal(reset.ok, true);
    assert.equal(reset.admin.phase, 'inscription');
    assert.equal(reset.admin.players.length, 0);
    assert.ok(reset.admin.pool.length > 0);
    // l'ancien identifiant ne vaut plus rien
    const gone = await api(base, 'sync', {}, cookies.Camille);
    assert.equal(gone.gone, true);
    assert.equal(gone.view, null);
    assert.match(gone._setCookie, /Max-Age=0/, 'le cookie périmé est effacé');
    // un joueur peut se réinscrire avec un nouveau cookie
    const again = await api(base, 'join', { name: 'Camille' });
    assert.equal(again.ok, true);
    assert.equal((await api(base, 'sync', {}, again._cookie)).view.name, 'Camille');
  } finally {
    srv.child.kill();
    try { fs.rmSync(srv.dataDir, { recursive: true, force: true }); } catch (e) {}
  }
});

test('API : erreurs propres (action inconnue, JSON invalide, méthode)', async () => {
  const srv = await startServer();
  try {
    const unknown = await api(srv.base, 'nimporte_quoi', {});
    assert.equal(unknown.ok, false);
    assert.equal(unknown.error.code, 'UNKNOWN_ACTION');
    const badJson = await fetch(srv.base + '/api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' });
    assert.equal(badJson.status, 400);
    const getApi = await fetch(srv.base + '/api');
    assert.equal(getApi.status, 405);
    const traverse = await fetch(srv.base + '/..%2f..%2fserver.js');
    assert.ok(traverse.status === 403 || traverse.status === 404);
  } finally {
    srv.child.kill();
    try { fs.rmSync(srv.dataDir, { recursive: true, force: true }); } catch (e) {}
  }
});
