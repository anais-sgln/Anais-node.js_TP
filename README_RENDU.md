# PauseDéj : rendu du TP J3 (parcours de préparation)

**Auteur :** À COMPLÉTER (NOM Prénom)

Deux routes ajoutées à l'API existante, réservées aux employés et aux administrateurs :

| Méthode | Route | Rôle |
|---|---|---|
| PATCH | `/api/commandes/:id/statut` | Faire avancer une commande d'une étape |
| GET | `/api/commandes/a-preparer` | Lister les commandes `en_attente` et `en_preparation` |

## 1. Installation et lancement

Développé et testé avec Node 24. Depuis le dossier qui contient `package.json` (PowerShell) :

```powershell
npm install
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
- **Tests manuels :** copier `requests_TP.http` en `requests.local.http` (ignoré par Git) et y coller les tokens.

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
- **Ordre des contrôles :** 401, 403, 400, 404 puis 409. Un étudiant ne peut pas savoir si une commande existe.

### Concurrence

La lecture et l'écriture se font dans la transaction injectée (`BEGIN IMMEDIATE`). En complément, `UPDATE ... WHERE id = ? AND statut = ?` n'écrit que si le statut n'a pas changé depuis sa lecture ; sinon, la réponse est 409.

### File de préparation

`/a-preparer` est déclarée avant `/:id`, sinon Express prendrait « a-preparer » pour un identifiant. Le tri est fait par SQL et le format vient de `getOneById`, commun aux autres routes.

### Tests

`tests/statut-commandes.test.js` contient 21 tests, dont les quatre obligatoires, préfixés « Obligatoire ». La persistance est vérifiée par une seconde connexion SQLite, indépendante de celle de l'API. Le conflit est simulé en injectant un faux repository.

## 3. Difficultés rencontrées

Points délicats du sujet :

- l'ordre de déclaration de `/a-preparer` et de `/:id` ;
- la priorité du 400 sur le 404 : réutiliser `getOneById` aurait renvoyé 404 pour un corps invalide sur une commande inconnue ;
- la différence entre statut non autorisé (400) et transition interdite (409) ;
- la reproduction d'un conflit de modification dans un test.

À COMPLÉTER : difficultés personnelles et manière dont elles ont été résolues.

## 4. Limites

- Le JSON est lu avant l'authentification (ordre existant dans `server.js`) : un JSON mal formé sans token reçoit 400 et non 401.
- Trois cas reçoivent un 500 générique, sans détail interne dans la réponse, car `errorHandler` n'a pas été modifié : une URL mal encodée (`/%ZZ/statut`), un charset inconnu et une base verrouillée plus de 5 secondes par un autre processus.
- `statut` n'a pas de contrainte `CHECK` en base : la validation repose sur le service.
- Une commande déjà `annulee` en base ne peut plus changer de statut par cette route.
- La file n'est pas paginée et exécute plusieurs requêtes SQL par commande, comme `getAll`.
- L'auteur et la date des changements de statut ne sont pas enregistrés.

## 5. Usages de l'IA

**Outil :** Claude Code (Anthropic), modèle Claude Opus 5.5.

- **Analyse :** lecture du projet et de l'énoncé, diagnostic et plan fichier par fichier, validés avant toute modification.
- **Code :** l'IA a écrit les ajouts du repository, du service, du controller et des routes.
- **Tests et documents :** l'IA a écrit `tests/statut-commandes.test.js`, `requests_TP.http` et la base de ce README.
- **Décision humaine :** l'IA proposait d'ignorer les propriétés supplémentaires du corps. J'ai demandé une validation stricte (400), conforme à l'énoncé.
- **Vérifications exécutées par l'IA :** tests existants avant et après modification, suite complète, et 19 altérations volontaires du code sur une copie, toutes détectées par les nouveaux tests.

À COMPLÉTER : vérifications faites personnellement (lecture du code, `npm test`, requêtes HTTP).
