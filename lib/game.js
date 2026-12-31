'use strict';
// Logique du jeu KILLER — indépendante du serveur HTTP (testable seule).

const crypto = require('crypto');

const MIN_PLAYERS = 3;
const MAX_NAME = 20;
const MAX_UNDO = 30;

const DEFAULT_POOL = [
  "Demande à ta cible de sauter à cloche-pied cinq fois de suite.",
  "Demande à ta cible de porter un accessoire visible (chapeau, écharpe, lunettes de soleil…) pendant au moins dix minutes.",
  "Fais dire à ta cible « je suis un(e) champion(ne) » trois fois à voix haute.",
  "Demande à ta cible de te servir un verre d'eau avec une révérence.",
  "Fais chanter à ta cible le refrain d'une chanson, à voix haute.",
  "Demande à ta cible de faire trois compliments à trois personnes différentes.",
  "Demande à ta cible de te faire un check en disant « top chef ».",
  "Fais marcher ta cible à reculons sur au moins dix pas.",
  "Demande à ta cible de te raconter une blague et de rire avant la chute.",
  "Demande à ta cible de poser un genou à terre et de déclarer « je le jure ».",
  "Demande à ta cible de prendre la pose d'une statue pendant dix secondes.",
  "Demande à ta cible de parler avec un accent choisi par toi jusqu'à la fin de la conversation.",
  "Demande à ta cible de te présenter quelqu'un en disant « voici mon meilleur ami ».",
  "Fais lever les deux bras en l'air à ta cible et crier « hourra ! »."
];

class GameError extends Error {
  constructor(code, message) { super(message); this.name = 'GameError'; this.code = code; this.status = 400; }
}

function clone(o) { return JSON.parse(JSON.stringify(o)); }
function normName(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
function nameKey(s) { return normName(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); }
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} .'’\-]{0,19}$/u;

// Emojis smiley distribués au hasard à l'inscription (repère visuel avec le prénom dans les listes).
const EMOJIS = ['😀', '😃', '😄', '😁', '😆', '😅', '😂', '🙂', '😉', '😊', '😇', '🥰', '😍', '🤩', '😎', '🥳', '🤠', '🤓', '🧐', '😺'];
const DEAD_EMOJI = '☠️';

const DEFAULT_WORDS = [
  "ananas", "bicyclette", "chocolat", "parapluie", "flamant rose",
  "fromage", "tournevis", "hippopotame", "chaussette", "cornichon",
  "tyranosaure", "accordéon", "marguerite", "champignon", "poubelle",
  "escalope", "yaourt", "totem", "haricot", "saxophone"
];

function defaultState(now, minutes) {
  const m = Number.isFinite(Number(minutes)) && Number(minutes) >= 1 && Number(minutes) <= 240 ? Math.round(Number(minutes)) : 10;
  return {
    v: 1,
    phase: 'inscription',            // inscription -> jeu -> fini
    deadline: now + m * 60000,       // fin du compte à rebours d'inscription (ms epoch)
    createdAt: now,
    startedAt: null,
    finishedAt: null,
    settings: { registrationMinutes: m, mode: 'classique' },
    pool: DEFAULT_POOL.slice(),
    words: DEFAULT_WORDS.slice(),
    players: [],
    undo: [],
    history: []
  };
}

// Choisit un emoji smiley encore libre parmi les joueurs inscrits (au hasard), sinon n'importe lequel.
function pickEmoji(state) {
  const used = new Set(state.players.map(p => p.emoji));
  const free = EMOJIS.filter(e => !used.has(e));
  const pool = free.length ? free : EMOJIS;
  return pool[crypto.randomInt(0, pool.length)];
}

// Retrouve un joueur à partir du jeton de session (cookie HttpOnly). Comparaison à temps constant.
function playerByToken(state, token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{48}$/.test(token)) return null;
  const want = Buffer.from(token, 'hex');
  for (const p of state.players) {
    if (!p.sid || typeof p.sid !== 'string' || p.sid.length !== token.length) continue;
    const have = Buffer.from(p.sid, 'hex');
    if (have.length === want.length && crypto.timingSafeEqual(have, want)) return p;
  }
  return null;
}

function getPlayer(state, ref) {
  if (ref == null) return null;
  const s = String(ref);
  return state.players.find(p => p.id === s) || state.players.find(p => nameKey(p.name) === nameKey(s)) || null;
}

function join(state, rawName, now) {
  tick(state, now);
  if (state.phase !== 'inscription') throw new GameError('CLOSED', "Les inscriptions sont closes.");
  if (now >= state.deadline) throw new GameError('DEADLINE', "Le compte à rebours est terminé, les inscriptions sont closes.");
  const name = normName(rawName);
  if (!name) throw new GameError('NAME_EMPTY', "Entre ton prénom.");
  if (!NAME_RE.test(name)) throw new GameError('NAME_INVALID', "Prénom invalide : 20 caractères maximum (lettres, chiffres, tirets, apostrophes).");
  if (state.players.some(p => nameKey(p.name) === nameKey(name))) {
    throw new GameError('NAME_TAKEN', "Ce prénom est déjà inscrit. Ajoute une initiale, par exemple « Camille B. ».");
  }
  const p = {
    id: 'p_' + crypto.randomBytes(4).toString('hex'),
    name,
    emoji: pickEmoji(state),
    sid: crypto.randomBytes(24).toString('hex'),   // jeton de session (cookie), jamais exposé publiquement
    joinedAt: now,
    alive: true,
    targetId: null,
    mission: null,
    word: null,
    kills: [],
    points: 0,
    killedById: null,
    killedAt: null,
    winner: false
  };
  state.players.push(p);
  state.history.push({ at: now, type: 'join', playerId: p.id, name: p.name });
  return p;
}

function shuffle(arr, rng) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

// Attribue les cibles (un seul cycle) et les missions. Rendu aléatoire via rng (injectable pour les tests).
function launch(state, now, rng) {
  rng = rng || Math.random;
  if (state.phase !== 'inscription') throw new GameError('ALREADY_STARTED', "La partie est déjà lancée.");
  if (state.players.length < MIN_PLAYERS) {
    throw new GameError('NOT_ENOUGH', "Il faut au moins " + MIN_PLAYERS + " joueurs pour lancer la partie (" + state.players.length + " actuellement).");
  }
  const pool = state.pool.map(m => String(m).trim()).filter(Boolean);
  if (!pool.length) throw new GameError('NO_MISSIONS', "Ajoute au moins une mission avant de lancer la partie.");
  const order = shuffle(state.players, rng);
  const missions = shuffle(pool, rng);
  // Mode action + mot : chaque joueur reçoit en plus un mot à faire dire à sa cible.
  const modeMot = !!(state.settings && state.settings.mode === 'mot');
  const words = modeMot ? shuffle(state.words && state.words.length ? state.words : DEFAULT_WORDS, rng) : [];
  for (let i = 0; i < order.length; i++) {
    const p = order[i];
    p.targetId = order[(i + 1) % order.length].id;
    p.mission = missions[i % missions.length];
    p.word = modeMot ? words[i % words.length] : null;
  }
  state.phase = 'jeu';
  state.startedAt = now;
  state.history.push({ at: now, type: 'launch', players: state.players.length });
  return state;
}

// Lance automatiquement la partie quand le compte à rebours est écoulé et qu'il y a assez de joueurs.
function tick(state, now) {
  if (state.phase === 'inscription' && now >= state.deadline && state.players.length >= MIN_PLAYERS) {
    try { launch(state, now); return true; } catch (e) { return false; }
  }
  return false;
}

function aliveCount(state) { return state.players.filter(p => p.alive).length; }

// Déclare l'élimination de victim par killer (playerId = le joueur qui revendique le kill).
// Retourne { outcome: 'inherit' | 'assassin', bonus, victimName, view }.
function kill(state, args, now) {
  args = args || {};
  tick(state, now);
  if (state.phase !== 'jeu') throw new GameError('NOT_RUNNING', state.phase === 'fini' ? "La partie est terminée." : "La partie n'a pas encore commencé.");
  const killer = state.players.find(p => p.id === args.playerId) || getPlayer(state, args.playerId);
  if (!killer) throw new GameError('PLAYER_NOT_FOUND', "Joueur inconnu. Réidentifie-toi.");
  if (!killer.alive) throw new GameError('DEAD', "Tu es éliminé(e), tu ne peux plus éliminer personne.");
  let victim = null;
  if (args.victimId != null) victim = state.players.find(p => p.id === args.victimId) || null;
  else if (args.victimName != null) victim = state.players.find(p => nameKey(p.name) === nameKey(args.victimName)) || null;
  if (!victim) throw new GameError('VICTIM_NOT_FOUND', "Choisis la personne que tu as éliminée.");
  if (victim.id === killer.id) throw new GameError('SELF', "Tu ne peux pas t'éliminer toi-même.");
  if (!victim.alive) throw new GameError('VICTIM_DEAD', victim.name + " est déjà éliminé(e).");
  if (killer.targetId !== victim.id) throw new GameError('NOT_TARGET', victim.name + " n'est pas ta cible actuelle.");

  // photo de l'état avant le kill, pour annulation par l'animateur
  state.undo.push({ at: now, snapshot: clone({ phase: state.phase, startedAt: state.startedAt, finishedAt: state.finishedAt, players: state.players, history: state.history }) });
  if (state.undo.length > MAX_UNDO) state.undo.shift();

  victim.alive = false;
  victim.killedById = killer.id;
  victim.killedAt = now;

  const inheritedTarget = victim.targetId;
  const inheritedMission = victim.mission;
  const inheritedWord = victim.word || null;
  const entry = { victimId: victim.id, at: now, bonus: false, word: false };
  killer.kills.push(entry);
  killer.points += 1;
  // Mode action + mot : le mot dit rapporte 1 point bonus, mais seule l'action permet d'éliminer.
  const wordClaimed = !!(state.settings && state.settings.mode === 'mot') && !!args.word && !!killer.word;
  if (wordClaimed) { entry.word = true; killer.points += 1; }

  let outcome;
  if (inheritedTarget === killer.id) {
    // La mission héritée concerne le tueur lui-même : il vient d'éliminer son propre assassin.
    entry.bonus = true;
    killer.points += 2;
    killer.winner = true;
    killer.targetId = null;
    killer.mission = null;
    killer.word = null;
    state.phase = 'fini';
    state.finishedAt = now;
    outcome = 'assassin';
  } else {
    killer.targetId = inheritedTarget;
    killer.mission = inheritedMission;
    killer.word = inheritedWord;
    outcome = 'inherit';
    const alive = state.players.filter(p => p.alive);
    if (alive.length <= 1) { // sécurité : ne devrait pas arriver hors cas ci-dessus
      if (alive[0]) { alive[0].winner = true; alive[0].targetId = null; alive[0].mission = null; alive[0].word = null; }
      state.phase = 'fini';
      state.finishedAt = now;
    }
  }
  state.history.push({ at: now, type: 'kill', killerId: killer.id, killerName: killer.name, victimId: victim.id, victimName: victim.name, outcome, bonus: entry.bonus, word: entry.word });
  return { outcome, bonus: entry.bonus, word: entry.word, victimName: victim.name, view: viewFor(state, killer, now) };
}

function viewFor(state, player, now) {
  const byId = new Map(state.players.map(p => [p.id, p]));
  const target = player.targetId ? byId.get(player.targetId) : null;
  const killerOf = player.killedById ? byId.get(player.killedById) : null;
  const inGame = state.phase === 'jeu' && player.alive;
  return {
    id: player.id,
    name: player.name,
    emoji: player.emoji || '🙂',
    alive: player.alive,
    points: player.points,
    winner: !!player.winner,
    kills: player.kills.map(k => ({ victimName: byId.get(k.victimId) ? byId.get(k.victimId).name : '?', at: k.at, bonus: !!k.bonus, word: !!k.word })),
    targetName: inGame && target ? target.name : null,
    mission: inGame ? player.mission : null,
    word: inGame ? (player.word || null) : null,
    killedByName: killerOf ? killerOf.name : null,
    killedAt: player.killedAt || null
  };
}

function leaderboard(state) {
  const byId = new Map(state.players.map(p => [p.id, p]));
  const rows = state.players.map(p => ({
    id: p.id,
    name: p.name,
    emoji: p.emoji || '🙂',
    alive: p.alive,
    winner: !!p.winner,
    points: p.points,
    kills: p.kills.length,
    bonus: p.kills.filter(k => k.bonus).length,
    wordBonus: p.kills.filter(k => k.word).length,
    victims: p.kills.map(k => (byId.get(k.victimId) || {}).name || '?'),
    killList: p.kills.map(k => ({ name: (byId.get(k.victimId) || {}).name || '?', bonus: !!k.bonus, word: !!k.word })),
    killedByName: p.killedById ? ((byId.get(p.killedById) || {}).name || null) : null
  }));
  rows.sort((a, b) => b.points - a.points || b.kills - a.kills || (Number(b.winner) - Number(a.winner)) || (Number(b.alive) - Number(a.alive)) || a.name.localeCompare(b.name, 'fr'));
  let rank = 0, prev = null;
  rows.forEach((r, i) => {
    const sig = r.points + '|' + r.kills;
    if (sig !== prev) { rank = i + 1; prev = sig; }
    r.rank = rank;
  });
  return rows;
}

function pubState(state, now) {
  const byId = new Map(state.players.map(p => [p.id, p]));
  const out = {
    phase: state.phase,
    now,
    deadline: state.deadline,
    createdAt: state.createdAt,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    minPlayers: MIN_PLAYERS,
    playersCount: state.players.length,
    aliveCount: state.players.filter(p => p.alive).length,
    registrationMinutes: state.settings.registrationMinutes,
    mode: (state.settings && state.settings.mode) || 'classique',
    roster: state.players.map(p => ({ id: p.id, name: p.name, emoji: p.emoji || '🙂', alive: p.alive, winner: !!p.winner, killedByName: p.killedById && byId.has(p.killedById) ? byId.get(p.killedById).name : null }))
  };
  if (state.phase === 'fini') out.leaderboard = leaderboard(state);
  return out;
}

function adminState(state, now) {
  const byId = new Map(state.players.map(p => [p.id, p]));
  return {
    phase: state.phase,
    now,
    deadline: state.deadline,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    minPlayers: MIN_PLAYERS,
    settings: state.settings,
    pool: state.pool,
    words: state.words || [],
    canUndo: state.undo.length,
    players: state.players.map(p => ({
      id: p.id,
      name: p.name,
      emoji: p.emoji || '🙂',
      alive: p.alive,
      points: p.points,
      winner: !!p.winner,
      targetId: p.targetId,
      targetName: p.targetId ? ((byId.get(p.targetId) || {}).name || '?') : null,
      mission: p.mission,
      word: p.word || null,
      kills: p.kills.map(k => ({ victimName: (byId.get(k.victimId) || {}).name || '?', bonus: !!k.bonus, word: !!k.word, at: k.at })),
      killedByName: p.killedById ? ((byId.get(p.killedById) || {}).name || null) : null,
      joinedAt: p.joinedAt
    })),
    leaderboard: state.phase === 'fini' ? leaderboard(state) : null,
    history: state.history.slice(-40)
  };
}

function setPool(state, list) {
  if (!Array.isArray(list)) throw new GameError('BAD_POOL', "Format de liste invalide.");
  const clean = list.map(s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (!clean.length) throw new GameError('EMPTY_POOL', "La liste des missions ne peut pas être vide.");
  if (clean.length > 60) throw new GameError('TOO_MANY', "60 missions au maximum.");
  if (clean.some(s => s.length > 200)) throw new GameError('TOO_LONG', "Chaque mission doit tenir en 200 caractères maximum.");
  state.pool = clean;
  return state.pool;
}

// Programme l'heure de début (fin du compte à rebours d'inscription) à une date précise.
function setDeadline(state, at, now) {
  if (state.phase !== 'inscription') throw new GameError('NOT_OPEN', "Le début ne peut être programmé que pendant les inscriptions.");
  const t = Number(at);
  if (at == null || !Number.isFinite(t)) throw new GameError('BAD_TIME', "Heure de début invalide.");
  const atMs = Math.round(t);
  if (atMs <= now) throw new GameError('TIME_PAST', "Choisis une heure à venir.");
  if (atMs > now + 7 * 24 * 3600 * 1000) throw new GameError('TIME_FAR', "Le début doit être dans les 7 prochains jours.");
  state.deadline = atMs;
  state.history.push({ at: now, type: 'schedule', deadline: atMs });
  return atMs;
}

function extend(state, minutes, now) {
  if (state.phase !== 'inscription') throw new GameError('NOT_OPEN', "Les inscriptions ne sont plus ouvertes.");
  const m = Number(minutes);
  if (!Number.isFinite(m) || m < 1 || m > 240) throw new GameError('BAD_MINUTES', "Durée invalide (entre 1 et 240 minutes).");
  state.deadline = Math.max(now, state.deadline) + Math.round(m) * 60000;
  state.history.push({ at: now, type: 'extend', minutes: Math.round(m), deadline: state.deadline });
  return state.deadline;
}

function undoLast(state, now) {
  const entry = state.undo.pop();
  if (!entry) throw new GameError('NO_UNDO', "Aucune élimination à annuler.");
  const snap = entry.snapshot;
  state.phase = snap.phase;
  state.startedAt = snap.startedAt;
  state.finishedAt = snap.finishedAt;
  state.players = snap.players;
  state.history = snap.history;
  state.history.push({ at: now, type: 'undo' });
  return state;
}

function removePlayer(state, id, now) {
  if (state.phase !== 'inscription') throw new GameError('LOCKED', "On ne peut retirer un joueur qu'avant le lancement.");
  const i = state.players.findIndex(p => p.id === id);
  if (i < 0) throw new GameError('PLAYER_NOT_FOUND', "Joueur introuvable.");
  const p = state.players.splice(i, 1)[0];
  state.history.push({ at: now, type: 'remove', name: p.name });
  return p;
}

function endGame(state, now) {
  if (state.phase !== 'jeu') throw new GameError('NOT_RUNNING', "La partie n'est pas en cours.");
  state.phase = 'fini';
  state.finishedAt = now;
  const alive = state.players.filter(p => p.alive);
  if (alive.length === 1) { alive[0].winner = true; alive[0].targetId = null; alive[0].mission = null; }
  state.history.push({ at: now, type: 'end' });
  return state;
}

function setWords(state, list) {
  if (!Array.isArray(list)) throw new GameError('BAD_WORDS', "Format de liste de mots invalide.");
  const clean = list.map(s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (!clean.length) throw new GameError('EMPTY_WORDS', "La liste des mots à faire dire ne peut pas être vide.");
  if (clean.length > 60) throw new GameError('TOO_MANY_WORDS', "60 mots au maximum.");
  if (clean.some(s => s.length > 80)) throw new GameError('WORD_TOO_LONG', "Chaque mot doit tenir en 80 caractères maximum.");
  state.words = clean;
  return state.words;
}

function reset(state, now, minutes, mode) {
  const fresh = defaultState(now, minutes !== undefined ? minutes : (state.settings && state.settings.registrationMinutes) || 10);
  if (state.pool && state.pool.length) fresh.pool = state.pool.slice();
  if (state.words && state.words.length) fresh.words = state.words.slice();
  const keepMode = (state.settings && state.settings.mode) || 'classique';
  fresh.settings.mode = mode === 'mot' || mode === 'classique' ? mode : keepMode;
  return fresh;
}

module.exports = {
  MIN_PLAYERS, DEFAULT_POOL, DEFAULT_WORDS, EMOJIS, DEAD_EMOJI, GameError,
  defaultState, join, launch, tick, kill, viewFor, pubState, adminState, leaderboard, pickEmoji, playerByToken,
  setPool, setWords, setDeadline, extend, undoLast, removePlayer, endGame, reset, getPlayer, nameKey, normName
};
