'use strict';
// Tests du début programmé (heure fixe, ex. 20:00) et de la bibliothèque QR embarquée.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const game = require('../lib/game');

const T0 = 1800000000000;

test('début programmé : l’animateur fixe l’heure, les inscriptions restent ouvertes jusque-là puis la partie démarre seule', () => {
  const s = game.defaultState(T0, 10);
  ['A', 'B', 'C'].forEach(n => game.join(s, n, T0));
  const at = T0 + 5 * 3600 * 1000; // par exemple 15:00 → 20:00
  assert.equal(game.setDeadline(s, at, T0 + 1000), at);
  assert.equal(s.deadline, at);
  assert.equal(game.tick(s, at - 1), false);
  assert.equal(s.phase, 'inscription');
  game.join(s, 'D', at - 1); // on peut encore s'inscrire juste avant l'heure
  assert.equal(s.players.length, 4);
  assert.equal(game.tick(s, at), true);
  assert.equal(s.phase, 'jeu');
  assert.throws(() => game.join(s, 'E', at + 1), e => e.code === 'CLOSED');
  assert.ok(s.history.some(h => h.type === 'schedule' && h.deadline === at));
});

test('début programmé : refusé hors inscription, dans le passé ou au-delà de 7 jours', () => {
  const s = game.defaultState(T0, 10);
  ['A', 'B', 'C'].forEach(n => game.join(s, n, T0));
  assert.throws(() => game.setDeadline(s, T0 - 1, T0), e => e.code === 'TIME_PAST');
  assert.throws(() => game.setDeadline(s, T0 + 8 * 24 * 3600 * 1000, T0), e => e.code === 'TIME_FAR');
  assert.throws(() => game.setDeadline(s, 'demain', T0), e => e.code === 'BAD_TIME');
  assert.throws(() => game.setDeadline(s, null, T0), e => e.code === 'BAD_TIME');
  game.launch(s, T0 + 1000);
  assert.throws(() => game.setDeadline(s, T0 + 3600000, T0 + 1000), e => e.code === 'NOT_OPEN');
});

test('début programmé : peut être avancé ou retardé plusieurs fois pendant les inscriptions', () => {
  const s = game.defaultState(T0, 10);
  const a1 = T0 + 7200000, a2 = T0 + 3600000;
  game.setDeadline(s, a1, T0);
  game.setDeadline(s, a2, T0 + 500);
  assert.equal(s.deadline, a2);
  assert.equal(s.history.filter(h => h.type === 'schedule').length, 2);
});

test('QR code : la bibliothèque embarquée produit un SVG pour l’adresse de l’application et la page animateur la charge', () => {
  const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'qrcode.js'), 'utf8');
  const ctx = { console: console }; ctx.window = ctx; ctx.self = ctx;
  vm.createContext(ctx); vm.runInContext(code, ctx);
  const q = ctx.qrcode(0, 'M');
  q.addData('https://exemple.fr/killer/');
  q.make();
  const svg = q.createSvgTag({ cellSize: 6, margin: 3, scalable: true });
  assert.ok(svg.indexOf('<svg') >= 0 && svg.indexOf('</svg>') > 0);
  assert.ok(q.getModuleCount() >= 21 && q.getModuleCount() % 4 === 1);
  assert.ok(svg.length > 4000);
  const adminHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin.html'), 'utf8');
  assert.ok(adminHtml.indexOf('qrcode.js') > 0 && adminHtml.indexOf('admin.js') > 0);
  const adminJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin.js'), 'utf8');
  assert.ok(adminJs.indexOf('createSvgTag') > 0 && adminJs.indexOf("appUrl") > 0);
});
