# PauseDéj : rendu du TP J3 (parcours de préparation)

**Auteur :** Seghilani Anais

Deux routes ajoutées à l'API existante, réservées aux employés et aux administrateurs :

| Méthode | Route | Rôle |
|---|---|---|
| PATCH | `/api/commandes/:id/statut` | Faire avancer une commande d'une étape |
| GET | `/api/commandes/a-preparer` | Lister les commandes `en_attente` et `en_preparation` |

## 1. Installation et lancement

Node 22 minimum (exigé par `better-sqlite3`), testé avec Node 24.19. Depuis le dossier qui contient `package.json` (PowerShell) :

```powershell
npm install   # et non npm ci, voir section 4
Copy-Item .env.example .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Copier la valeur affichée dans `JWT_SECRET` du fichier `.env`, puis initialiser la base et créer un employé (identifiants fictifs) :

```powershell
npm run db:init
$env:STAFF_EMAIL = "employe@example.test"
$env:STAFF_PASSWORD = "MotDePasseDemo2026!"
$env:STAFF_ROLE = "employe"
npm run staff:create
Remove-Item Env:STAFF_EMAIL, Env:STAFF_PASSWORD, Env:STAFF_ROLE
npm run dev
```

- **Tests automatisés :** `npm test`. Ni `.env` ni base à préparer : chaque fichier de test crée une base temporaire et la supprime.
- **Tests manuels :** copier `requests_TP.http` en `requests.local.http` (ignoré par Git), y coller les tokens, puis exécuter les requêtes de haut en bas (REST Client).

Les commandes pour Linux/macOS figurent dans `README.md`.

## 2. Choix techniques

### Répartition dans les couches

| Couche | Ajout |
|---|---|
| `routes/commandes.js` | Les deux routes et `requireRole(EMPLOYE, ADMIN)` |
| `CommandesController` | `getAPreparer`, `changerStatut` : HTTP uniquement |
| `CommandesService` | Table des transitions, validations, 400/404/409 |
| `CommandeRepo` | `getAllByStatuts`, `updateStatut` : SQL paramétré |

Aucune migration n'est nécessaire : la colonne `statut` existait déjà. Le stock, l'authentification et les rôles ne sont pas modifiés. Dans le code existant, seul le contrôle d'identifiant de `getOneById` a été extrait dans `validateId`, à comportement identique, pour être partagé.

### Workflow

La table `TRANSITIONS` associe à chaque statut son unique successeur. Une seule comparaison refuse donc les sauts, les retours et les répétitions. `livree` n'a pas de successeur : elle est terminale.

| Cas | Réponse |
|---|---|
| Token absent ou invalide | 401 |
| Étudiant, même propriétaire de la commande | 403 |
| Identifiant invalide | 400 |
| Statut absent, inconnu ou `annulee` | 400 |
| Propriété autre que `statut` dans le corps | 400 |
| Commande inconnue, données valides | 404 |
| Saut, retour, répétition, état terminal, conflit | 409 |
| Transition acceptée | 200 et commande mise à jour |

- **Corps strict :** l'énoncé précise que le JSON contient uniquement le statut. Toute autre propriété est donc refusée.
- **`en_attente` demandé : 409.** C'est un statut connu du workflow, mais aucune transition n'y mène.
- **Ordre des contrôles (une fois le corps JSON lu, voir section 5) :** 401, 403, 400, 404 puis 409. Un étudiant ne peut pas savoir si une commande existe.

### Concurrence

La lecture et l'écriture se font dans la transaction injectée (`BEGIN IMMEDIATE`). En complément, `UPDATE ... WHERE id = ? AND statut = ?` n'écrit que si le statut n'a pas changé depuis sa lecture ; sinon, la réponse est 409.

### File de préparation

`/a-preparer` est déclarée avant `/:id`, sinon Express prendrait « a-preparer » pour un identifiant. Le tri est fait par SQL et le format vient de `getOneById`, commun aux autres routes.

## 3. Tests et vérifications

### Tests automatisés

`npm test` exécute **25 tests** (25 réussis, 0 échec) :

| Fichier | Tests | Contenu |
|---|---|---|
| `tests/statut-commandes.test.js` | 21 | Ajoutés pour ce TP, dont les quatre obligatoires, préfixés « Obligatoire » |
| `tests/commandes.test.js` | 3 | Existants, inchangés : commandes et stock |
| `tests/auth-http.test.js` | 1 | Existant, inchangé : recette HTTP du matin |

Chaque fichier utilise sa propre base temporaire. La persistance est vérifiée par une seconde connexion SQLite, indépendante de celle de l'API. Le conflit est simulé en injectant un faux repository.

### Vérifications techniques (exécutées par l'IA)

- `requests_TP.http` : les 28 requêtes ont été rejouées par un script sur un serveur réel et une base neuve ; chaque statut HTTP correspond à celui annoncé.
- 14 altérations volontaires du code, sur une copie : toutes détectées par les nouveaux tests.
- Installation sans lockfile, puis suite de tests, dans un dossier vide.

### Vérifications manuelles

Exécutées avec Thunder Client le 01/12/2026, sur le serveur local (`http://localhost:3002`) :

| Requête | Cas | Obtenu |
|---|---|---|
| `GET /health` | Serveur démarré | 200 |
| `GET /api/commandes` | Token refusé | 401 |
| `POST /api/auth/login` | Connexion du compte admin | 200 |
| `POST /api/auth/register` | E-mail déjà inscrit | 409 |

Ces requêtes portent sur les routes existantes. Les deux routes du TP sont vérifiées par les tests automatisés et par le script qui rejoue `requests_TP.http`.

## 4. Difficultés rencontrées

Points délicats du sujet :

- l'ordre de déclaration de `/a-preparer` et de `/:id` ;
- la priorité du 400 sur le 404 : réutiliser `getOneById` aurait renvoyé 404 pour un corps invalide sur une commande inconnue ;
- la différence entre statut non autorisé (400) et transition interdite (409) ;
- la reproduction d'un conflit de modification dans un test.

Problème d'installation rencontré : avec npm 11.17 sous Windows, sans Python, `npm ci` et `npm install` échouent en présence du `package-lock.json` généré. npm lance alors `node-gyp rebuild` pour `better-sqlite3`, ce qui exige Python et des outils C++. Sans lockfile, `npm install` réussit. Le ZIP livré ne contient donc pas de lockfile ; s'il y en a un dans le dossier, supprimer `package-lock.json` et `node_modules`, puis relancer `npm install`.

## 5. Limites

- Le JSON est lu avant l'authentification (ordre existant dans `server.js`) : sans token, un JSON mal formé reçoit 400 et un corps de plus de 32 Kio reçoit 413, au lieu de 401.
- Plusieurs cas reçoivent un 500 générique, sans détail interne dans la réponse, car `errorHandler` n'a pas été modifié : une URL mal encodée (`/%ZZ/statut`), un charset ou un `Content-Encoding` non pris en charge, un corps gzip corrompu et une base verrouillée plus de 5 secondes par un autre processus.
- Sans lockfile, les versions exactes des dépendances peuvent évoluer dans les plages de `package.json`.
- `statut` n'a pas de contrainte `CHECK` en base : la validation repose sur le service.
- L'identifiant est converti par `Number` : `1e0` ou `0x1` désignent la commande 1.
- Une commande déjà `annulee` en base ne peut plus changer de statut par cette route.
- La file n'est pas paginée et exécute plusieurs requêtes SQL par commande, comme `getAll`.
- L'auteur et la date des changements de statut ne sont pas enregistrés.

## 6. Usages de l'IA

**Outil :** Claude Code (Anthropic), modèle Claude Opus 5.5.

- **Analyse :** lecture du projet et de l'énoncé, diagnostic et plan fichier par fichier, validés avant toute modification.
- **Code :** l'IA a écrit les ajouts du repository et du service.
- **Tests et documents :** l'IA a écrit `tests/statut-commandes.test.js`, `requests_TP.http` et ce README, relu et corrigé par moi meme. 
- **Décision humaine :** l'IA proposait d'ignorer les propriétés supplémentaires du corps. J'ai demandé une validation stricte (400).
- **Erreur de l'IA corrigée :** son plan prévoyait de livrer `package-lock.json`. Le test de réinstallation a échoué et le fichier a été exclu du ZIP.

