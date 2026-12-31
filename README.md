# 🔪 KILLER — le jeu du tueur

Application web pour jouer au killer entre amis ou en soirée : chacun s'inscrit avec un simple prénom pendant un compte à rebours, puis découvre sa **cible** et la **mission** qu'elle doit accomplir pour être éliminée. Une fois la mission réussie, le joueur déclare l'élimination et hérite de la mission et de la cible de sa victime. À la fin, un classement affiche les points et les personnes éliminées.

- **Base de données : un simple fichier JSON** (`data/store.json`), aucune installation de MySQL, SQLite ou autre.
- **Zéro dépendance** : un seul `node server.js` et c'est parti (Node.js 18 ou plus).
- Interface mobile d'abord (pensée pour les téléphones) + un espace animateur.
- **Accueil joueurs** : la liste des inscrits, ceux encore en vie et les éliminés (avec leur tueur) est visible pendant toute la partie ; le **classement complet n'apparaît qu'à la fin**.

## 1. Lancer le jeu

Prérequis : [Node.js](https://nodejs.org) 18+ installé sur l'ordinateur qui sert de serveur (un portable fait très bien l'affaire).

```bash
cd killer
node server.js
```

La console affiche alors :

```
  🔪 KILLER est lancé
  Sur cet ordinateur    : http://localhost:3000
  Sur les téléphones    : http://192.168.1.20:3000   (même Wi-Fi)
  Espace animateur      : http://localhost:3000/admin
  Code administrateur   : 482913   [config.json (créé)]
  Données JSON          : .../killer/data/store.json
```

1. Les joueurs connectent leur téléphone au **même Wi-Fi** et ouvrent l'adresse « Sur les téléphones ».
2. Chacun saisit son prénom et s'inscrit : un **compte à rebours** s'affiche (10 minutes par défaut, réglable par l'animateur).
3. À zéro, si au moins 3 joueurs sont inscrits, la partie démarre **automatiquement** : chacun voit la personne à éliminer et sa mission.
4. L'animateur peut aussi lancer avant l'échéance, prolonger le compte à rebours ou le régler à la création de la partie.

> Le port 3000 est occupé ? `PORT=3001 node server.js`. Le Wi-Fi bloque les connexions entre appareils ? Utilisez un point d'accès mobile ou déployez le serveur en ligne (voir § 6).

## 2. Règle du jeu

1. **Inscription** — prénom unique (insensible à la casse et aux accents), 20 caractères maximum.
2. **Coup d'envoi** — au lancement, les joueurs forment une chaîne : chacun est la cible d'un autre et doit lui faire accomplir **sa mission** (ex. « demande à ta cible de sauter à cloche-pied cinq fois de suite »).
3. **Élimination** — quand la mission est réussie, le joueur revient sur l'application depuis **le même téléphone** (sa session y est enregistrée dans un cookie HttpOnly), puis déclare **la personne qu'il a éliminée**. Le serveur vérifie que c'est bien sa cible actuelle, qu'elle est encore en vie, et que c'est bien lui grâce au cookie de session.
4. **Héritage** — le tueur récupère automatiquement **la mission et la cible** de la personne éliminée. Le cycle continue.
5. **Éliminer son propre assassin** — si la mission héritée concerne le tueur lui-même (la victime était chargée de le tuer), c'est qu'il vient d'éliminer son propre assassin : **+2 points bonus** et il remporte la partie. C'est toujours le dernier éliminé qui déclenche ce bonus.
6. **Classement final** — la partie se termine quand il ne reste qu'un survivant : tableau trié par points, avec pour chaque joueur le nombre d'éliminations, les noms des personnes qu'il a éliminées (★ pour le bonus), et par qui il a été éliminé.

**Points** : 1 point par élimination, +2 points bonus pour avoir éliminé son propre assassin.

**Mode action + mot (option)** : à la création d'une partie, l'animateur peut choisir ce mode. Chaque joueur reçoit alors, en plus de sa mission, un **mot à faire dire** à sa cible (tiré de la liste des mots ; 20 mots sont fournis par défaut). Faire prononcer le mot rapporte **+1 point bonus**, mais **seule l'action de la mission permet d'éliminer** : le mot ne tue jamais. En déclarant l'élimination, le tueur coche « ma cible a dit le mot » si c'est le cas. En héritant d'une cible, il hérite aussi de son mot. Au classement, ✦ marque un bonus mot.

## 3. Espace animateur

Ouvrir `http://<adresse>:3000/admin` et saisir le **code administrateur**. Il est généré au premier démarrage et enregistré dans `killer/config.json` ; on peut le changer en éditant ce fichier (ou avec la variable `KILLER_ADMIN_CODE`).

| Phase | Actions disponibles |
|---|---|
| Inscriptions | Lancer maintenant · Prolonger +1 / +5 / +10 min · Retirer un joueur · **Début programmé** (fixer l'heure de lancement, ex. 20:00) · Nouvelle partie… (choix de la durée du compte à rebours) |
| Partie en cours | Tableau des joueurs (cible, mission, points, éliminés, éliminé par) · **Élimination manuelle** (déclarer à la place d'un joueur) · **Annuler la dernière élimination** · Terminer la partie · Nouvelle partie… |
| Partie terminée | Classement final · Annuler la dernière élimination · Nouvelle partie… |

L'animateur peut aussi modifier la **liste des missions** (une par ligne ; 14 missions sont fournies par défaut). La liste est conservée d'une partie à l'autre.

En **mode action + mot** : le mode se choisit dans « Nouvelle partie… » (confirmations : OK = action + mot, Annuler = mode classique) ; une seconde liste, **mots à faire dire**, est modifiable de la même façon ; le tableau des joueurs affiche le mot de chacun ; l'élimination manuelle demande si le mot a été dit.

Pendant les inscriptions, la carte **Début programmé** fixe l'heure de lancement (par exemple 20:00 ; une heure déjà passée est reportée au lendemain). Le compte à rebours court jusque-là et la partie démarre seule à l'heure dite. L'espace animateur affiche aussi un **QR code d'accès** (généré localement dans le navigateur, sans service externe) avec le lien de l'écran joueurs : il suffit de le faire scanner. Côté joueur, un bouton **Partager** (icône QR) en haut de l'écran ouvre le même QR code avec un message prêt à envoyer à un autre joueur (partage natif du téléphone, WhatsApp ou copier-coller).

Chaque joueur reçoit à l'inscription un **emoji smiley** tiré au hasard (distinct des autres joueurs) ; avec son prénom, il sert de repère dans toutes les listes et dans le tableau de l'animateur. Les joueurs éliminés s'affichent avec ☠️.

## 4. Les données (JSON)

Tout est dans `killer/data/store.json`, créé automatiquement. Chaque action (inscription, élimination, réglage) réécrit le fichier de façon atomique.

```json
{
  "v": 1,
  "phase": "jeu",                       // inscription → jeu → fini
  "deadline": 1798780000000,            // fin du compte à rebours (ms epoch)
  "pool": ["Demande à ta cible de…"],
  "players": [
    { "id": "p_3fa9c1d2", "name": "Camille", "alive": true,
      "targetId": "p_91be04aa", "mission": "…", "word": "ananas",
      "points": 1, "kills": [{ "victimId": "p_77d0e1bc", "at": 1798771122334, "bonus": false, "word": false }],
      "killedById": null, "winner": false }
  ],
  "undo": [ … ],                        // 30 dernières photos d'avant élimination
  "history": [ … ]
}
```

- **Sauvegarde** : copier `data/store.json`. **Repartir de zéro** : « Nouvelle partie… » dans l'espace animateur, ou supprimer le fichier serveur arrêté.
- Le fichier n'est pas servi par le serveur HTTP (seules les pages de `public/` le sont).
- `data/` peut être déplacé hors du dossier de l'application avec `KILLER_DATA_DIR=/chemin/vers/dossier`.

## 5. Configuration

| Variable | Défaut | Rôle |
|---|---|---|
| `PORT` | `3000` | Port d'écoute |
| `HOST` | `0.0.0.0` | Interface d'écoute |
| `KILLER_ADMIN_CODE` | code de `config.json` | Code animateur imposé par l'environnement |
| `KILLER_DATA_DIR` | `./data` | Dossier du fichier JSON |

## 6. Mettre en ligne (facultatif)

Le jeu tient dans un seul processus Node sans dépendance : il se déploie tel quel sur un VPS, Render, Railway, Fly.io, etc.

- Commande de démarrage : `node server.js` (ou `npm start`), variable `PORT` respectée.
- Prévoir un disque persistant pour `data/` (sinon la partie est perdue à chaque redéploiement).
- Derrière un reverse proxy HTTPS (Caddy, Nginx…), pensez à `HOST=127.0.0.1`.

## 7. Tests et structure

```bash
npm test        # tests de la logique + test de bout en bout via l'API HTTP
```

```
killer/
├── server.js            serveur HTTP + API JSON sans dépendance
├── lib/game.js          règles du jeu (inscription, tirage, élimination, héritage, classement)
├── public/
│   ├── index.html · app.js · style.css     écran joueur
│   ├── admin.html · admin.js · qrcode.js   espace animateur + générateur de QR code (local)
├── test/game.test.js · test/mot.test.js · test/schedule.test.js · test/server.test.js · test/ui.test.js
├── config.json          code administrateur (créé au 1er démarrage)
└── data/store.json      base de données JSON (créée au 1er démarrage)
```

## 8. Bon à savoir

- **Session joueur** : à l'inscription, le serveur pose sur le téléphone un cookie `killer_sid` (HttpOnly, SameSite=Lax, Secure en HTTPS, 12 h) contenant un jeton aléatoire opaque. Toutes les actions du joueur (voir sa cible, déclarer une élimination) exigent ce cookie : impossible pour quelqu'un d'autre de reprendre la partie en saisissant simplement un prénom. Le prénom seul ne suffit plus à entrer dans une partie lancée.
- Le pied de page de l'écran joueur rappelle qu'il faut **garder le même téléphone et le même navigateur** du début à la fin. Si le cookie est perdu (téléphone changé, données effacées), la page affiche « Session introuvable » et invite à demander à l'animateur. Le jeu reste un jeu de confiance : l'animateur peut annuler une élimination déclarée à tort.
- Un joueur éliminé reste reconnu sur son téléphone : il voit qui l'a éliminé et le classement final.
- Si le serveur redémarre en pleine partie, la partie reprend exactement où elle en était (fichier JSON).
- Si le compte à rebours expire avec moins de 3 joueurs, la partie ne démarre pas : l'animateur peut prolonger ou lancer dès que le minimum est atteint.
