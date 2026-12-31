'use strict';
// Tests de la logique du jeu : node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const game = require('../lib/game');

const T0 = 1800000000000; // horodatage de référence (ms)
function rngFrom(seed) {
  let x = seed >>> 0;
  return function () { x = (x * 1664525 + 1013904223) >>> 0; return x / 4294967296; };
}
function mk(names) {
  const s = game.defaultState(T0, 10);
  names.forEach(n => game.join(s, n, T0));
  return s;
}
function byId(s, id) { return s.players.find(p => p.id === id); }

test('inscription : prénom simple, unicité insensible aux accents et à la casse', () => {
  const s = mk(['Camille', 'Léa', 'Tom']);
  assert.equal(s.players.length, 3);
  assert.equal(s.players[0].name, 'Camille');
  assert.throws(() => game.join(s, '  camille ', T0), /déjà inscrit/);
  assert.throws(() => game.join(s, 'LEA', T0), /déjà inscrit/);
  assert.throws(() => game.join(s, '', T0), /prénom/i);
  assert.throws(() => game.join(s, 'a'.repeat(21), T0), /invalide/);
  assert.throws(() => game.join(s, '<script>', T0), /invalide/);
  const p = game.join(s, '  Jean   Pierre ', T0);
  assert.equal(p.name, 'Jean Pierre');
});

test('inscription : fermée après le compte à rebours', () => {
  // moins de 3 joueurs : le compte à rebours expire sans lancer la partie
  const s = mk(['A', 'B']);
  assert.throws(() => game.join(s, 'D', T0 + 10 * 60000 + 1), e => e.code === 'DEADLINE');
  // 3 joueurs ou plus : la partie se lance et les inscriptions sont closes
  const s2 = mk(['A', 'B', 'C']);
  assert.throws(() => game.join(s2, 'D', T0 + 10 * 60000 + 1), e => e.code === 'CLOSED');
  assert.equal(s2.phase, 'jeu');
});

test('lancement : minimum 3 joueurs, un seul cycle, missions distribuées', () => {
  const s2 = mk(['A', 'B']);
  assert.throws(() => game.launch(s2, T0 + 1, rngFrom(1)), e => e.code === 'NOT_ENOUGH');
  const s = mk(['A', 'B', 'C', 'D', 'E']);
  game.launch(s, T0 + 1, rngFrom(42));
  assert.equal(s.phase, 'jeu');
  const seen = new Set();
  let cur = s.players[0];
  while (!seen.has(cur.id)) {
    seen.add(cur.id);
    assert.notEqual(cur.targetId, cur.id);
    const t = byId(s, cur.targetId);
    assert.ok(t, 'la cible existe');
    cur = t;
  }
  assert.equal(seen.size, s.players.length);
  assert.equal(cur.id, s.players[0].id);
  for (const p of s.players) {
    assert.ok(p.mission && p.mission.length > 5);
    assert.ok(s.pool.includes(p.mission));
  }
});

test('compte à rebours : lancement automatique à l\'échéance si assez de joueurs', () => {
  const s = mk(['A', 'B', 'C']);
  assert.equal(game.tick(s, T0 + 10 * 60000 - 1), false);
  assert.equal(s.phase, 'inscription');
  assert.equal(game.tick(s, T0 + 10 * 60000), true);
  assert.equal(s.phase, 'jeu');
  const s2 = mk(['A', 'B']);
  assert.equal(game.tick(s2, T0 + 11 * 60000), false);
  assert.equal(s2.phase, 'inscription');
});

test('kill : seule la cible actuelle peut être déclarée', () => {
  const s = mk(['A', 'B', 'C', 'D']);
  game.launch(s, T0 + 1, rngFrom(7));
  const k = s.players[0];
  const wrong = s.players.find(p => p.id !== k.id && p.id !== k.targetId);
  assert.throws(() => game.kill(s, { playerId: k.id, victimId: wrong.id }, T0 + 2), e => e.code === 'NOT_TARGET');
  assert.throws(() => game.kill(s, { playerId: k.id, victimId: k.id }, T0 + 2), e => e.code === 'SELF');
  assert.equal(s.players.filter(p => p.alive).length, 4);
});

test('kill : héritage de la mission et de la cible de la victime', () => {
  const s = mk(['A', 'B', 'C', 'D', 'E']);
  game.launch(s, T0 + 1, rngFrom(3));
  const k = s.players[0];
  const v = byId(s, k.targetId);
  const vTarget = v.targetId, vMission = v.mission;
  const r = game.kill(s, { playerId: k.id, victimId: v.id }, T0 + 2);
  assert.equal(r.outcome, 'inherit');
  assert.equal(v.alive, false);
  assert.equal(v.killedById, k.id);
  assert.equal(k.targetId, vTarget);
  assert.equal(k.mission, vMission);
  assert.equal(k.points, 1);
  assert.equal(k.kills.length, 1);
  const pubApres = game.pubState(s, T0 + 2);
  const rv = pubApres.roster.find(r => r.id === v.id);
  assert.equal(rv.alive, false);
  assert.equal(rv.killedByName, k.name, 'l\'état public indique qui a éliminé la victime');
  assert.equal(pubApres.leaderboard, undefined, 'aucun classement tant que la partie n\'est pas finie');
  assert.throws(() => game.kill(s, { playerId: v.id, victimId: vTarget }, T0 + 3), e => e.code === 'DEAD');
  assert.throws(() => game.kill(s, { playerId: k.id, victimId: v.id }, T0 + 3), e => e.code === 'VICTIM_DEAD');
});

test('partie complète : cycle respecté, vainqueur = dernier vivant ayant éliminé son propre assassin (+2)', () => {
  for (const seed of [1, 2, 3, 4, 5, 11, 99]) {
    const s = mk(['Alice', 'Bruno', 'Chloé', 'David', 'Emma', 'Fayçal']);
    game.launch(s, T0 + 1, rngFrom(seed));
    let now = T0 + 2, steps = 0;
    while (s.phase === 'jeu') {
      steps++;
      assert.ok(steps < 20);
      const alive = s.players.filter(p => p.alive);
      for (const p of alive) assert.ok(byId(s, p.targetId).alive, 'la cible d\'un vivant est vivante');
      const killer = alive[0];
      const victim = byId(s, killer.targetId);
      const before = { target: victim.targetId, mission: victim.mission, points: killer.points };
      const r = game.kill(s, { playerId: killer.id, victimId: victim.id }, now++);
      if (r.outcome === 'inherit') {
        assert.equal(killer.targetId, before.target);
        assert.equal(killer.mission, before.mission);
        assert.equal(killer.points, before.points + 1);
      } else {
        assert.equal(r.outcome, 'assassin');
        assert.equal(before.target, killer.id, 'la mission héritée concernait le tueur lui-même');
        assert.equal(killer.points, before.points + 3, '1 point de kill + 2 points bonus');
        assert.equal(killer.winner, true);
        assert.equal(killer.targetId, null);
        assert.equal(s.phase, 'fini');
      }
    }
    const alive = s.players.filter(p => p.alive);
    assert.equal(alive.length, 1);
    assert.equal(alive[0].winner, true);
    const board = game.leaderboard(s);
    assert.equal(board.length, s.players.length);
    assert.equal(board[0].name, alive[0].name);
    for (let i = 1; i < board.length; i++) assert.ok(board[i - 1].points >= board[i].points);
    const victims = board.flatMap(r => r.victims);
    assert.equal(victims.length, s.players.length - 1);
    assert.equal(new Set(victims).size, s.players.length - 1);
  }
});

test('annulation : l\'animateur peut revenir sur la dernière élimination', () => {
  const s = mk(['A', 'B', 'C', 'D']);
  game.launch(s, T0 + 1, rngFrom(5));
  const k = s.players[0], v = byId(s, k.targetId);
  const before = JSON.stringify(s.players);
  game.kill(s, { playerId: k.id, victimId: v.id }, T0 + 2);
  assert.notEqual(JSON.stringify(s.players), before);
  game.undoLast(s, T0 + 3);
  assert.equal(JSON.stringify(s.players), before);
  assert.equal(s.phase, 'jeu');
  assert.throws(() => game.undoLast(s, T0 + 4), e => e.code === 'NO_UNDO');
});

test('annulation : fonctionne aussi après la fin de partie', () => {
  const s = mk(['A', 'B', 'C']);
  game.launch(s, T0 + 1, rngFrom(8));
  while (s.phase === 'jeu') { const k = s.players.find(p => p.alive); game.kill(s, { playerId: k.id, victimId: k.targetId }, T0 + 2); }
  assert.equal(s.phase, 'fini');
  game.undoLast(s, T0 + 3);
  assert.equal(s.phase, 'jeu');
  assert.equal(s.players.filter(p => p.alive).length, 2);
});

test('animateur : prolonger, retirer un joueur, modifier les missions, terminer, réinitialiser', () => {
  const s = mk(['A', 'B', 'C']);
  const d0 = s.deadline;
  game.extend(s, 5, T0 + 1000);
  assert.equal(s.deadline, d0 + 5 * 60000);
  game.extend(s, 2, d0 + 10 * 60000);
  assert.equal(s.deadline, d0 + 12 * 60000);
  game.removePlayer(s, s.players[2].id, T0);
  assert.equal(s.players.length, 2);

  game.setPool(s, ['  Mission une  ', '', 'Mission deux']);
  assert.deepEqual(s.pool, ['Mission une', 'Mission deux']);
  assert.throws(() => game.setPool(s, []), e => e.code === 'EMPTY_POOL');

  const keep = s.pool.slice();
  game.join(s, 'D', T0);
  game.launch(s, T0 + 1, rngFrom(2));
  assert.throws(() => game.removePlayer(s, s.players[0].id, T0 + 2), e => e.code === 'LOCKED');
  game.endGame(s, T0 + 3);
  assert.equal(s.phase, 'fini');
  assert.ok(Array.isArray(game.pubState(s, T0 + 4).leaderboard));

  const s2 = game.reset(s, T0 + 5, 7);
  assert.equal(s2.phase, 'inscription');
  assert.equal(s2.players.length, 0);
  assert.equal(s2.deadline, T0 + 5 + 7 * 60000);
  assert.deepEqual(s2.pool, keep, 'la liste des missions est conservée');
});

test('vue joueur : cible et mission seulement tant que la partie est en cours et le joueur vivant', () => {
  const s = mk(['A', 'B', 'C']);
  assert.equal(game.viewFor(s, s.players[0], T0).targetName, null);
  game.launch(s, T0 + 1, rngFrom(4));
  const p = s.players[0];
  const v = game.viewFor(s, p, T0 + 2);
  assert.equal(v.targetName, byId(s, p.targetId).name);
  assert.equal(v.mission, p.mission);
  while (s.phase === 'jeu' && p.alive) {
    const victim = byId(s, p.targetId);
    if (!victim || !victim.alive) break;
    game.kill(s, { playerId: p.id, victimId: victim.id }, T0 + 3);
  }
  const end = game.viewFor(s, p, T0 + 9);
  assert.equal(end.targetName, null);
  assert.equal(end.mission, null);
});


test('emojis et jeton de session : attribués à l\'inscription, jamais exposés publiquement', () => {
  const g = require('../lib/game');
  const s = g.defaultState(T0);
  const a = g.join(s, 'Alice', T0 + 1);
  const b = g.join(s, 'Bob', T0 + 2);
  const c = g.join(s, 'Chloé', T0 + 3);
  for (const p of [a, b, c]) {
    assert.ok(g.EMOJIS.includes(p.emoji), 'emoji smiley du pool');
    assert.match(p.sid, /^[a-f0-9]{48}$/, 'jeton de session opaque');
  }
  assert.equal(new Set([a.emoji, b.emoji, c.emoji]).size, 3, 'emojis distincts');
  const pub = JSON.stringify(g.pubState(s, T0 + 4));
  const adm = JSON.stringify(g.adminState(s, T0 + 4));
  assert.ok(!pub.includes(a.sid) && !adm.includes(a.sid), 'le jeton ne fuit jamais');
  assert.ok(pub.includes(a.emoji), 'l\'emoji est public pour les listes');
  assert.equal(g.playerByToken(s, a.sid), a);
  assert.equal(g.playerByToken(s, 'x'.repeat(48)), null);
  assert.equal(g.playerByToken(s, 'court'), null);
  // ☠️ côté affichage : constante exportée
  assert.equal(g.DEAD_EMOJI, '☠️');
});
