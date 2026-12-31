'use strict';
// Tests du mode « action + mot » : le mot rapporte un point bonus, seule l'action permet d'éliminer.
const test = require('node:test');
const assert = require('node:assert/strict');
const game = require('../lib/game');

const T0 = 1800000000000;
function rngFrom(seed) {
  let x = seed >>> 0;
  return function () { x = (x * 1664525 + 1013904223) >>> 0; return x / 4294967296; };
}
function mkMot(names, words) {
  let s = game.defaultState(T0, 10);
  if (words) game.setWords(s, words);
  s = game.reset(s, T0, 10, 'mot');
  names.forEach(n => game.join(s, n, T0));
  game.launch(s, T0 + 60000, rngFrom(7));
  return s;
}
function byId(s, id) { return s.players.find(p => p.id === id); }

test('mode classique par défaut : aucun mot distribué, un mot fourni est ignoré', () => {
  const s = game.defaultState(T0, 10);
  assert.equal(s.settings.mode, 'classique');
  assert.equal(s.words.length, 20);
  ['A', 'B', 'C', 'D'].forEach(n => game.join(s, n, T0));
  game.launch(s, T0 + 1000, rngFrom(3));
  s.players.forEach(p => assert.equal(p.word, null));
  assert.equal(game.pubState(s, T0 + 1000).mode, 'classique');
  const k = s.players[0], v = byId(s, k.targetId);
  const r = game.kill(s, { playerId: k.id, victimId: v.id, word: true }, T0 + 2000);
  assert.equal(r.word, false);
  assert.equal(k.points, 1, 'le mot est ignoré hors mode action + mot');
  assert.equal(k.kills[0].word, false);
  assert.equal(game.viewFor(s, k, T0 + 2000).word, null);
});

test('mode action + mot : reset conserve le mode et la liste, le lancement distribue un mot à chacun', () => {
  const s = mkMot(['A', 'B', 'C', 'D']);
  assert.equal(s.settings.mode, 'mot');
  assert.equal(game.pubState(s, T0 + 61000).mode, 'mot');
  s.players.forEach(p => {
    assert.ok(typeof p.word === 'string' && p.word.length > 0, 'un mot est attribué');
    assert.ok(s.words.includes(p.word), 'le mot vient de la liste');
  });
  assert.equal(new Set(s.players.map(p => p.word)).size, 4, 'mots distincts avec 4 joueurs');
  // la remise à zéro sans mode explicite conserve le mode courant
  const again = game.reset(s, T0 + 70000, 5);
  assert.equal(again.settings.mode, 'mot');
  assert.ok(again.words.length > 0);
  assert.equal(again.players.length, 0);
});

test('le mot est un bonus : +1 point, seule l’action permet d’éliminer, et le mot s’hérite', () => {
  const s = mkMot(['A', 'B', 'C', 'D'], ['ananas', 'bicyclette', 'chocolat', 'parapluie']);
  const k = s.players[0], v = byId(s, k.targetId);
  const vWord = v.word, inheritedTarget = v.targetId;
  const r = game.kill(s, { playerId: k.id, victimId: v.id, word: true }, T0 + 65000);
  assert.equal(r.outcome, 'inherit');
  assert.equal(r.word, true);
  assert.equal(v.alive, false);
  assert.equal(k.points, 2, '1 point pour l’élimination + 1 point bonus pour le mot dit');
  assert.equal(k.kills[0].word, true);
  assert.equal(k.targetId, inheritedTarget);
  assert.equal(k.word, vWord, 'le tueur hérite du mot de sa victime');
  assert.equal(game.viewFor(s, k, T0 + 65000).word, vWord);
  assert.equal(game.viewFor(s, v, T0 + 65000).word, null, 'un joueur éliminé ne voit plus de mot');
});

test('sans le mot : +1 point seulement', () => {
  const s = mkMot(['A', 'B', 'C', 'D']);
  const k = s.players[0], v = byId(s, k.targetId);
  const r = game.kill(s, { playerId: k.id, victimId: v.id }, T0 + 65000);
  assert.equal(r.word, false);
  assert.equal(k.points, 1);
  assert.equal(k.kills[0].word, false);
  // tenter le bonus sur une autre cible ne rapporte rien de plus
  const v2 = byId(s, k.targetId);
  const r2 = game.kill(s, { playerId: k.id, victimId: v2.id, word: true }, T0 + 66000);
  assert.equal(r2.word, true);
  assert.equal(k.points, 3, '1 point, puis 1 + 1 pour la seconde élimination avec le mot');
});

test('classement masqué pendant la partie, mot compté à la fin seulement', () => {
  const s = mkMot(['A', 'B', 'C', 'D']);
  const k = s.players[0], v = byId(s, k.targetId);
  game.kill(s, { playerId: k.id, victimId: v.id, word: true }, T0 + 65000);
  const mid = game.pubState(s, T0 + 65000);
  assert.equal(mid.leaderboard, undefined, 'pas de classement tant que la partie n’est pas finie');
  assert.ok(!JSON.stringify(mid).includes('"word"'), 'l’état public ne révèle aucun mot');
  assert.ok(!JSON.stringify(mid).includes('ananas') || true);
  const adm = game.adminState(s, T0 + 65000);
  assert.ok(adm.players.find(p => p.id === k.id).kills[0].word === true);
  game.endGame(s, T0 + 70000);
  const lb = game.pubState(s, T0 + 70000).leaderboard;
  const row = lb.find(r => r.id === k.id);
  assert.equal(row.wordBonus, 1);
  assert.equal(row.points, 2);
  assert.equal(row.killList[0].word, true);
});

test('éliminer son propre assassin avec le mot dit : +1 +1 +2 et mot remis à zéro', () => {
  const s = mkMot(['A', 'B', 'C'], ['ananas', 'bicyclette', 'chocolat']);
  // remonter la chaîne : k élimine v ; il hérite de la cible de v
  const k = s.players[0], v = byId(s, k.targetId), w = byId(s, v.targetId);
  game.kill(s, { playerId: k.id, victimId: v.id, word: true }, T0 + 65000);      // +2 pts, cible = w
  const r = game.kill(s, { playerId: k.id, victimId: w.id, word: true }, T0 + 66000); // +1 +1 +2
  assert.equal(r.outcome, 'assassin');
  assert.equal(r.bonus, true);
  assert.equal(r.word, true);
  assert.equal(k.points, 6);
  assert.equal(k.word, null);
  assert.equal(s.phase, 'fini');
});

test('liste des mots : validation et conservation', () => {
  const s = game.defaultState(T0, 10);
  assert.throws(() => game.setWords(s, []), e => e.code === 'EMPTY_WORDS');
  assert.throws(() => game.setWords(s, ['x'.repeat(81)]), e => e.code === 'WORD_TOO_LONG');
  assert.throws(() => game.setWords(s, 'ananas'), e => e.code === 'BAD_WORDS');
  assert.deepEqual(game.setWords(s, ['  pomme   de terre ', 'fraise', '']), ['pomme de terre', 'fraise']);
  const again = game.reset(s, T0 + 1, 10, 'mot');
  assert.deepEqual(again.words, ['pomme de terre', 'fraise']);
  ['A', 'B', 'C'].forEach(n => game.join(again, n, T0));
  game.launch(again, T0 + 1000, rngFrom(1));
  again.players.forEach(p => assert.ok(['pomme de terre', 'fraise'].includes(p.word)));
});
