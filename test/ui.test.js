'use strict';
// Test d'interface sans navigateur : un faux DOM minimal charge public/app.js et public/admin.js
// et déroule le parcours complet (inscription → cible/mission → élimination → classement).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const APP_JS = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
const ADMIN_JS = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin.js'), 'utf8');

function makeEl(id) {
  return {
    id: id, value: '', textContent: '', disabled: false, selectionStart: 0, selectionEnd: 0, _h: {},
    addEventListener: function (t, f) { (this._h[t] = this._h[t] || []).push(f); },
    fire: function (t, ev) { (this._h[t] || []).forEach(function (f) { f(ev || {}); }); },
    focus: function () {}, setSelectionRange: function () {}, click: function () { this.fire('click'); }
  };
}

function boot(script, initialStorage) {
  const calls = [], intervals = [], storage = Object.assign({}, initialStorage || {});
  const els = new Map();
  const doc = { activeElement: null, addEventListener: function () {} };
  const appEl = {
    id: 'app', _html: '', _h: {},
    addEventListener: function (t, f) { (this._h[t] = this._h[t] || []).push(f); },
    click: function (ev) { (this._h.click || []).forEach(function (f) { f(ev || {}); }); }
  };
  Object.defineProperty(appEl, 'innerHTML', {
    get: function () { return this._html; },
    set: function (v) { this._html = String(v); els.clear(); }
  });
  doc.getElementById = function (id) {
    if (id === 'app') return appEl;
    if (!appEl._html.includes('id="' + id + '"')) return null;
    if (!els.has(id)) {
      const el = makeEl(id);
      // comme un navigateur : un attribut value="..." du HTML initialise la valeur du champ
      const m = appEl._html.match(new RegExp('id="' + id + '"[^>]*value="([^"]*)"'));
      if (m) el.value = m[1].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
      els.set(id, el);
    }
    return els.get(id);
  };
  const sandbox = {
    console: console,
    document: doc,
    localStorage: { getItem: function (k) { return Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null; }, setItem: function (k, v) { storage[k] = String(v); }, removeItem: function (k) { delete storage[k]; } },
    sessionStorage: { getItem: function () { return null; }, setItem: function () {}, removeItem: function () {} },
    setInterval: function (fn, ms) { intervals.push({ fn: fn, ms: ms }); return intervals.length; },
    setTimeout: setTimeout, clearInterval: function () {}, clearTimeout: clearTimeout,
    fetch: function (url, opts) {
      const body = JSON.parse(opts.body);
      calls.push(body);
      if (!sandbox._queue.length) return Promise.reject(new Error('réponse non prévue pour ' + body.action));
      const r = sandbox._queue.shift();
      return Promise.resolve({ json: function () { return Promise.resolve(r); } });
    },
    _queue: []
  };
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox, { filename: 'script.js' });
  return { appEl: appEl, doc: doc, calls: calls, intervals: intervals, storage: storage, queue: sandbox._queue };
}
async function flush() { for (let i = 0; i < 12; i++) await new Promise(function (r) { setImmediate(r); }); }

function pubInscription(now, names) {
  return { phase: 'inscription', now: now, deadline: now + 10 * 60000, createdAt: now, startedAt: null, finishedAt: null, minPlayers: 3, playersCount: names.length, aliveCount: names.length, registrationMinutes: 10, roster: names.map(function (n, i) { return { id: 'p_' + i, name: n, emoji: ['🙂', '😎', '🥳', '😺'][i % 4], alive: true, winner: false }; }) };
}

test('écran joueur : inscription, cible et mission, élimination avec héritage, classement final', async function () {
  const now = Date.now();
  const s = boot(APP_JS, {});
  // 1. premier chargement : écran d'inscription, formulaire, compte à rebours
  s.queue.push({ ok: true, pub: pubInscription(now, []), view: null, gone: false });
  s.intervals[0].fn(); // sync initial (le script l'appelle déjà au chargement, on en ajoute un pour être sûr)
  await flush();
  s.queue.push({ ok: true, pub: pubInscription(now, []), view: null, gone: false });
  s.intervals[0].fn();
  await flush();
  assert.match(s.appEl.innerHTML, /Fin des inscriptions/);
  assert.match(s.appEl.innerHTML, /Je m'inscris/);
  assert.match(s.appEl.innerHTML, /10:00/);
  assert.equal(s.calls[0].action, 'sync');

  // 2. saisie du prénom et clic sur « Je m'inscris »
  const input = s.doc.getElementById('name-input');
  input.value = 'Camille';
  const view1 = { id: 'p_1', name: 'Camille', alive: true, points: 0, winner: false, kills: [], targetName: null, mission: null, killedByName: null, killedAt: null };
  s.queue.push({ ok: true, playerId: 'p_1', pub: pubInscription(now, ['Camille']), view: view1 });
  s.doc.getElementById('btn-join').click();
  await flush();
  assert.equal(s.calls[s.calls.length - 1].action, 'join');
  assert.equal(s.calls[s.calls.length - 1].name, 'Camille');
  assert.ok(!('killer.playerId' in s.storage), 'aucun identifiant stocké : le cookie HttpOnly fait foi');
  assert.match(s.appEl.innerHTML, /🙂 Camille/, 'le joueur est repéré par son emoji et son prénom');
  assert.match(s.appEl.innerHTML, /Tu es inscrit\(e\)/);
  assert.match(s.appEl.innerHTML, /Bienvenue Camille/);

  // 3. la partie démarre : cible + mission
  const pubJeu = pubInscription(now, ['Camille', 'Léa', 'Tom', 'Yanis']);
  pubJeu.phase = 'jeu'; pubJeu.startedAt = now;
  const view2 = { id: 'p_1', name: 'Camille', alive: true, points: 0, winner: false, kills: [], targetName: 'Léa', mission: 'Demande à ta cible de sauter à cloche-pied cinq fois.', killedByName: null, killedAt: null };
  s.queue.push({ ok: true, pub: pubJeu, view: view2 });
  s.intervals[0].fn();
  await flush();
  assert.match(s.appEl.innerHTML, /Ta cible/);
  assert.match(s.appEl.innerHTML, /Léa/);
  assert.match(s.appEl.innerHTML, /sauter à cloche-pied cinq fois/);
  assert.match(s.appEl.innerHTML, /Déclarer une élimination/);
  assert.match(s.appEl.innerHTML, /Joueurs · 4 en vie/);
  assert.match(s.appEl.innerHTML, /Personne n’est encore éliminé/);
  assert.ok(!s.appEl.innerHTML.includes('Classement final'), 'le classement n’est pas affiché pendant la partie');

  // 4. le joueur ouvre le formulaire, choisit la victime et confirme
  s.doc.getElementById('btn-open-kill').click();
  assert.match(s.appEl.innerHTML, /victim-select/);
  assert.match(s.appEl.innerHTML, /option value="p_2"/);
  const sel = s.doc.getElementById('victim-select');
  sel.value = 'p_2'; sel.fire('change');
  const view3 = { id: 'p_1', name: 'Camille', alive: true, points: 1, winner: false, kills: [{ victimName: 'Léa', at: now, bonus: false }], targetName: 'Tom', mission: 'Fais chanter ta cible.', killedByName: null, killedAt: null };
  const pub4 = Object.assign({}, pubJeu, { aliveCount: 3, roster: pubJeu.roster.map(function (p) { return p.name === 'Léa' ? Object.assign({}, p, { alive: false, killedByName: 'Camille' }) : p; }) });
  s.queue.push({ ok: true, pub: pub4, view: view3, result: { outcome: 'inherit', bonus: false, victimName: 'Léa' } });
  s.doc.getElementById('btn-confirm-kill').click();
  await flush();
  const killCall = s.calls[s.calls.length - 1];
  assert.equal(killCall.action, 'kill');
  assert.equal(killCall.playerId, undefined, 'le client n’envoie plus d’identifiant : le cookie fait foi');
  assert.equal(killCall.victimId, 'p_2');
  assert.match(s.appEl.innerHTML, /Léa est éliminé\(e\)/);
  assert.match(s.appEl.innerHTML, /hérites de sa mission/);
  assert.match(s.appEl.innerHTML, /Tom/);
  assert.match(s.appEl.innerHTML, /Fais chanter ta cible/);
  assert.match(s.appEl.innerHTML, /Joueurs · 3 en vie · 1 éliminé/);
  assert.match(s.appEl.innerHTML, /Éliminé\(e\)s : ☠️ Léa \(par Camille\)/);
  assert.match(s.appEl.innerHTML, /chip out me">☠️ Léa/, 'le joueur éliminé porte ☠️ dans la liste');

  // 5. un autre joueur élimine Camille : elle voit l'écran « éliminé »
  const viewDead = { id: 'p_1', name: 'Camille', alive: false, points: 1, winner: false, kills: [{ victimName: 'Léa', at: now, bonus: false }], targetName: null, mission: null, killedByName: 'Yanis', killedAt: now };
  s.queue.push({ ok: true, pub: pubJeu, view: viewDead });
  s.intervals[0].fn();
  await flush();
  assert.match(s.appEl.innerHTML, /Tu es éliminé\(e\)/);
  assert.match(s.appEl.innerHTML, /Yanis/);

  // 6. fin de partie : vainqueur, classement avec personnes tuées et bonus
  const pubFini = Object.assign({}, pubJeu, { phase: 'fini', finishedAt: now, leaderboard: [
    { id: 'p_3', name: 'Yanis', alive: true, winner: true, points: 3, kills: 1, bonus: 1, victims: ['Tom'], killList: [{ name: 'Tom', bonus: true }], killedByName: null, rank: 1 },
    { id: 'p_1', name: 'Camille', alive: false, winner: false, points: 1, kills: 1, bonus: 0, victims: ['Léa'], killList: [{ name: 'Léa', bonus: false }], killedByName: 'Yanis', rank: 2 }
  ] });
  pubFini.roster = pubFini.roster.map(function (p) { return p.name === 'Yanis' ? Object.assign({}, p, { winner: true, alive: true }) : Object.assign({}, p, { alive: false }); });
  s.queue.push({ ok: true, pub: pubFini, view: viewDead });
  s.intervals[0].fn();
  await flush();
  assert.match(s.appEl.innerHTML, /Classement final/);
  assert.match(s.appEl.innerHTML, /Yanis remporte la partie/);
  assert.match(s.appEl.innerHTML, /éliminé\(e\) par Yanis/);
  assert.match(s.appEl.innerHTML, /Léa/);
  assert.match(s.appEl.innerHTML, /<span class="star">★<\/span>/);
});

test('écran animateur : connexion, tableau de bord, actions déléguées', async function () {
  const now = Date.now();
  const s = boot(ADMIN_JS, {});
  assert.match(s.appEl.innerHTML, /Accès animateur/);
  assert.match(s.appEl.innerHTML, /code administrateur/i);

  // mauvais code → message d'erreur, on reste sur l'écran de connexion
  const inp = s.doc.getElementById('code-input');
  assert.ok(inp, 'champ code présent');
  inp.value = 'mauvais';
  s.queue.push({ ok: false, error: { code: 'BAD_CODE', message: 'Code administrateur incorrect.' } });
  s.appEl.click({ target: { closest: function () { return { getAttribute: function (n) { return n === 'data-act' ? 'login' : null; }, disabled: false }; } } });
  await flush();
  assert.match(s.appEl.innerHTML, /Accès animateur/);
  assert.match(s.appEl.innerHTML, /Code administrateur incorrect/);

  // bon code → tableau de bord
  const adminState = {
    phase: 'inscription', now: now, deadline: now + 300000, startedAt: null, finishedAt: null, minPlayers: 3,
    settings: { registrationMinutes: 10 }, pool: ['Mission A', 'Mission B'], canUndo: 0,
    players: [{ id: 'p_1', name: 'Camille', alive: true, points: 0, winner: false, targetId: null, targetName: null, mission: null, kills: [], killedByName: null, joinedAt: now }],
    leaderboard: null, history: []
  };
  const inp2 = s.doc.getElementById('code-input');
  assert.ok(inp2, 'le champ code est toujours là après une erreur');
  assert.equal(inp2.value, 'mauvais', 'le code saisi est conservé après une erreur');
  inp2.value = 'code-de-test';
  s.queue.push({ ok: true, admin: adminState });
  s.appEl.click({ target: { closest: function () { return { getAttribute: function (n) { return n === 'data-act' ? 'login' : null; }, disabled: false }; } } });
  await flush();
  assert.match(s.appEl.innerHTML, /Inscriptions en cours/);
  assert.match(s.appEl.innerHTML, /Lancer maintenant/);
  assert.match(s.appEl.innerHTML, /Camille/);
  assert.match(s.appEl.innerHTML, /Mission A\nMission B/);
  assert.match(s.appEl.innerHTML, /data-act="extend" data-min="5"/);
  assert.match(s.appEl.innerHTML, /Début programmé/);
  assert.match(s.appEl.innerHTML, /data-act="schedule"/);
  assert.match(s.appEl.innerHTML, /id="start-time"/);
  assert.match(s.appEl.innerHTML, /Début de la partie : /);
  assert.match(s.appEl.innerHTML, /Accès des joueurs/);
  assert.match(s.appEl.innerHTML, /id="qr-box"/);
});

test('écran joueur en mode action + mot : carte mot, case bonus cochée, mot transmis et hérité', async function () {
  const now = Date.now();
  const s = boot(APP_JS, {});
  const pub = pubInscription(now, ['Camille', 'Léa', 'Tom']);
  pub.phase = 'jeu'; pub.startedAt = now; pub.mode = 'mot'; pub.aliveCount = 3;
  const view = { id: 'p_1', name: 'Camille', alive: true, points: 0, winner: false, kills: [], targetName: 'Léa', mission: 'Fais sauter ta cible.', word: 'ananas', killedByName: null, killedAt: null };
  s.queue.push({ ok: true, pub: pub, view: view, gone: false });
  s.intervals[0].fn();
  await flush();
  assert.match(s.appEl.innerHTML, /Le mot à faire dire/);
  assert.match(s.appEl.innerHTML, /ananas/);
  assert.match(s.appEl.innerHTML, /Seule l'action de la mission permet de l'éliminer/);
  assert.equal(s.appEl.innerHTML.includes('Classement final'), false);

  // formulaire d'élimination : la case « mot dit » apparaît
  s.doc.getElementById('btn-open-kill').click();
  assert.match(s.appEl.innerHTML, /id="word-check"/);
  assert.match(s.appEl.innerHTML, /Ma cible a dit le mot/);
  const sel = s.doc.getElementById('victim-select');
  sel.value = 'p_2'; sel.fire('change');
  s.doc.getElementById('word-check').checked = true;
  const view2 = Object.assign({}, view, { points: 2, kills: [{ victimName: 'Léa', at: now, bonus: false, word: true }], targetName: 'Tom', mission: 'Fais chanter ta cible.', word: 'bicyclette' });
  const pub2 = Object.assign({}, pub, { aliveCount: 2, roster: pub.roster.map(function (p) { return p.name === 'Léa' ? Object.assign({}, p, { alive: false, killedByName: 'Camille' }) : p; }) });
  s.queue.push({ ok: true, pub: pub2, view: view2, result: { outcome: 'inherit', bonus: false, word: true, victimName: 'Léa' } });
  s.doc.getElementById('btn-confirm-kill').click();
  await flush();
  const killCall = s.calls[s.calls.length - 1];
  assert.equal(killCall.action, 'kill');
  assert.equal(killCall.word, true);
  assert.equal(killCall.playerId, undefined, 'le client n’envoie plus d’identifiant : le cookie fait foi');
  assert.equal(killCall.victimId, 'p_2');
  assert.match(s.appEl.innerHTML, /point bonus pour le mot dit/);
  assert.match(s.appEl.innerHTML, /bicyclette/, 'le mot hérité de la victime est affiché');
  assert.match(s.appEl.innerHTML, /wordstar/);
  assert.match(s.appEl.innerHTML, /Joueurs · 2 en vie · 1 éliminé/);

  // sans cocher la case, kill.word vaut false
  s.doc.getElementById('btn-open-kill').click();
  const sel2 = s.doc.getElementById('victim-select');
  sel2.value = 'p_3'; sel2.fire('change');
  const view3 = Object.assign({}, view2, { points: 3, kills: view2.kills.concat([{ victimName: 'Tom', at: now, bonus: true, word: false }]), targetName: null, mission: null, word: null, winner: true });
  s.queue.push({ ok: true, pub: Object.assign({}, pub2, { phase: 'fini', leaderboard: [] }), view: view3, result: { outcome: 'assassin', bonus: true, word: false, victimName: 'Tom' } });
  s.doc.getElementById('btn-confirm-kill').click();
  await flush();
  const killCall2 = s.calls[s.calls.length - 1];
  assert.equal(killCall2.action, 'kill');
  assert.equal(killCall2.word, false);
  assert.match(s.appEl.innerHTML, /Classement final/, 'le classement apparaît à la fin');
});

test('écran joueur : bouton QR et message de partage pour inviter un autre joueur', async function () {
  const now = Date.now();
  const s = boot(APP_JS, {});
  s.queue.push({ ok: true, pub: pubInscription(now, ['Camille']), view: null, gone: false });
  s.intervals[0].fn();
  await flush();
  s.queue.push({ ok: true, pub: pubInscription(now, ['Camille']), view: null, gone: false });
  s.intervals[0].fn();
  await flush();
  // le bouton est présent dans la barre du haut, le panneau est fermé par défaut
  assert.match(s.appEl.innerHTML, /id="btn-qr"/);
  assert.match(s.appEl.innerHTML, /aria-label="Partager le jeu avec un QR code"/);
  assert.ok(!s.appEl.innerHTML.includes('qr-sheet'), 'panneau fermé par défaut');

  // ouverture du panneau : QR code, lien, message prêt à envoyer
  s.doc.getElementById('btn-qr').click();
  const html = s.appEl.innerHTML;
  assert.match(html, /id="qr-sheet"/);
  assert.match(html, /id="qr-box"/);
  assert.match(html, /Partager le jeu/);
  assert.match(html, /envoie-lui le message/);
  assert.match(html, /Jeu KILLER : inscris-toi avec ton prénom/);
  assert.match(html, /https:\/\/wa\.me\/\?text=/);
  assert.match(html, /id="btn-qr-copy"/);
  assert.match(html, /Copier le message/);

  // fermeture par la croix
  s.doc.getElementById('btn-qr-close').click();
  assert.ok(!s.appEl.innerHTML.includes('qr-sheet'), 'le panneau se referme');
  assert.match(s.appEl.innerHTML, /id="btn-qr"/);
});


test('écran joueur : sans cookie de session pendant la partie, pas de réidentification par prénom ; rappel du même téléphone', async function () {
  const now = Date.now();
  const s = boot(APP_JS, {});
  const pub = pubInscription(now, ['Camille', 'Léa', 'Tom']);
  pub.phase = 'jeu'; pub.startedAt = now;
  s.queue.push({ ok: true, pub: pub, view: null, gone: false });
  s.intervals[0].fn();
  await flush();
  const html = s.appEl.innerHTML;
  assert.match(html, /Session introuvable/);
  assert.match(html, /Reprends le même téléphone/);
  assert.ok(!html.includes('id="name-input"'), 'plus de champ prénom pour entrer dans la partie');
  assert.ok(!html.includes('btn-identify'), 'plus de bouton d’identification par prénom');
  assert.match(html, /même téléphone et le même navigateur du début à la fin/);
  assert.match(html, /☠️|🙂/, 'la liste des joueurs reste visible avec les emojis');
});

test('écran joueur : règles « Comment jouer ? » corrigées (classement après les autres, clin d’œil, arbitrage)', async function () {
  const now = Date.now();
  const s = boot(APP_JS, {});
  s.queue.push({ ok: true, pub: pubInscription(now, ['Camille', 'Léa']), view: null, gone: false });
  s.intervals[0].fn();
  await flush();
  const html = s.appEl.innerHTML;
  assert.match(html, /<summary>Comment jouer \?<\/summary>/);
  assert.match(html, /tu termines la partie\. Attends que tous les autres joueurs aient terminé pour découvrir ton classement\./);
  assert.match(html, /Si tu es assassin\(e\), ne le révèle pas trop fort/);
  assert.match(html, /Trinque avec ta victime et finis-lui un clin d'œil en lui montrant ta mission\./);
  assert.match(html, /le maître du jeu \(Christophe\) pourra arbitrer une situation litigieuse\./);
  assert.ok(!html.includes('arbitrer de situation'), 'ancienne faute supprimée');
  assert.ok(!html.includes('Pour les'), 'fragment inachevé non repris');
});
