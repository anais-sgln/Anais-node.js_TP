import { test, after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import Database from "better-sqlite3";
import jwt from "jsonwebtoken";

// La base temporaire doit être définie AVANT d'importer le code de src/.
const dir = mkdtempSync(join(tmpdir(), "pausedej-statut-"));
process.env.NODE_ENV = "test";
process.env.DB_PATH = join(dir, "test.sqlite");
process.env.JWT_SECRET = randomBytes(32).toString("hex");
process.env.PORT = "3002";
execFileSync(process.execPath, ["scripts/init-db.js"], { env: process.env });

const password = "MotDePasseDemo2026!";
for (const role of ["employe", "admin"]) {
  execFileSync(process.execPath, ["scripts/create-staff.js"], {
    env: { ...process.env, STAFF_EMAIL: `${role}@example.test`, STAFF_PASSWORD: password, STAFF_ROLE: role },
  });
}

const { default: app } = await import("../src/app.js");
const { db } = await import("../src/db/connection.js");
const { transaction } = await import("../src/db/transaction.js");
const { CommandesService } = await import("../src/services/CommandesService.js");
const { CommandeRepo } = await import("../src/repos/CommandeRepo.js");
const { PlatsRepo } = await import("../src/repos/PlatsRepo.js");

const repo = new CommandeRepo();
const plats = new PlatsRepo();
let server, base, alice, aliceToken, employeToken, adminToken;

async function request(path, { method = "GET", body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(base + path, {
    method,
    headers,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

async function login(email) {
  const res = await request("/api/auth/login", { method: "POST", body: { email, password } });
  assert.equal(res.status, 200);
  return res.data.token;
}

function changer(id, body, token = employeToken) {
  return request(`/api/commandes/${id}/statut`, { method: "PATCH", body, token });
}

function creer(statut = "en_attente", userId = alice.id) {
  return repo.storeOne({ totalCentimes: 850, statut, userId });
}

// Relit SQLite par une connexion indépendante de celle de l'API.
function relireStatut(id) {
  const lecture = new Database(process.env.DB_PATH, { readonly: true });
  try {
    return lecture.prepare("SELECT statut FROM commandes WHERE id = ?").get(id).statut;
  } finally {
    lecture.close();
  }
}

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}`;
  const inscription = await request("/api/auth/register", { method: "POST", body: { email: "alice@example.test", password } });
  assert.equal(inscription.status, 201);
  alice = inscription.data;
  aliceToken = await login("alice@example.test");
  employeToken = await login("employe@example.test");
  adminToken = await login("admin@example.test");
});

// Chaque test part d'une table de commandes vide (base temporaire uniquement).
beforeEach(() => {
  db.exec("DELETE FROM lignes_commandes; DELETE FROM commandes;");
});

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

// ---------- Les quatre tests obligatoires ----------

test("Obligatoire 1 : une transition normale est acceptée (200)", async () => {
  const id = creer();
  const res = await changer(id, { statut: "en_preparation" });
  assert.equal(res.status, 200);
  assert.equal(res.data.id, id);
  assert.equal(res.data.statut, "en_preparation");
  assert.equal(res.data.userId, alice.id);
});

test("Obligatoire 2 : un saut de statut est refusé (409) sans modifier la base", async () => {
  const id = creer();
  for (const statut of ["prete", "livree"]) {
    assert.equal((await changer(id, { statut })).status, 409);
  }
  assert.equal(relireStatut(id), "en_attente");
});

test("Obligatoire 3 : un étudiant ne peut pas changer le statut (403)", async () => {
  const id = creer(); // commande qui lui appartient pourtant
  assert.equal((await changer(id, { statut: "en_preparation" }, aliceToken)).status, 403);
  // Le 403 précède toute validation ou lecture en base.
  assert.equal((await changer(999999, { statut: "en_preparation" }, aliceToken)).status, 403);
  assert.equal((await changer("abc", {}, aliceToken)).status, 403);
  assert.equal(relireStatut(id), "en_attente");
});

test("Obligatoire 4 : le statut est persisté, relu par une autre connexion SQLite", async () => {
  const id = creer();
  assert.equal(relireStatut(id), "en_attente");
  assert.equal((await changer(id, { statut: "en_preparation" })).status, 200);
  assert.equal(relireStatut(id), "en_preparation");
});

// ---------- Workflow ----------

test("La chaîne complète est acceptée, par un employé comme par un admin", async () => {
  for (const token of [employeToken, adminToken]) {
    const id = creer();
    for (const statut of ["en_preparation", "prete", "livree"]) {
      const res = await changer(id, { statut }, token);
      assert.equal(res.status, 200);
      assert.equal(res.data.statut, statut);
      assert.equal(relireStatut(id), statut);
    }
  }
});

test("Toute autre transition est refusée (409) : retour, répétition, saut, état terminal", async () => {
  const autorisees = ["en_attente>en_preparation", "en_preparation>prete", "prete>livree"];
  const cibles = ["en_attente", "en_preparation", "prete", "livree"];
  for (const depart of [...cibles, "annulee"]) {
    const id = creer(depart);
    for (const statut of cibles) {
      if (autorisees.includes(`${depart}>${statut}`)) continue;
      assert.equal((await changer(id, { statut })).status, 409, `${depart} > ${statut}`);
    }
    assert.equal(relireStatut(id), depart);
  }
});

test("Seule la commande visée est modifiée", async () => {
  const id = creer();
  const autre = creer();
  assert.equal((await changer(id, { statut: "en_preparation" })).status, 200);
  assert.equal(relireStatut(autre), "en_attente");
});

test("Un conflit de modification renvoie 409 et n'écrase pas l'autre changement", () => {
  const id = creer();
  // Repository injecté : simule un collègue plus rapide, entre lecture et écriture.
  const repoConcurrent = {
    getOneById: repo.getOneById,
    updateStatut: (...args) => {
      db.prepare("UPDATE commandes SET statut = 'prete' WHERE id = ?").run(id);
      return repo.updateStatut(...args);
    },
  };
  // Sans rollback, pour observer ce que l'UPDATE conditionnel laisse en base.
  const service = new CommandesService(repoConcurrent, plats, (callback) => callback());
  assert.throws(() => service.changerStatut(id, { statut: "en_preparation" }), { name: "HttpError", status: 409 });
  assert.equal(relireStatut(id), "prete");
});

test("Le changement de statut s'exécute dans la transaction injectée", () => {
  const id = creer();
  let appels = 0;
  const service = new CommandesService(repo, plats, (callback) => {
    appels += 1;
    return transaction(callback);
  });
  service.changerStatut(id, { statut: "en_preparation" });
  assert.equal(appels, 1);
});

// ---------- Erreurs 400, 401, 404 ----------

test("400 : identifiant invalide", async () => {
  for (const id of ["abc", "0", "-1", "1.5"]) {
    const res = await changer(id, { statut: "en_preparation" });
    assert.equal(res.status, 400, id);
    assert.deepEqual(Object.keys(res.data), ["erreur"]);
  }
});

test("400 : corps invalide, statut absent ou non autorisé", async () => {
  const id = creer();
  const corps = [
    undefined, {}, [], ["en_preparation"], "{json-casse",
    { statut: null }, { statut: "" }, { statut: 1 }, { statut: ["en_preparation"] },
    { statut: "inconnu" }, { statut: "EN_PREPARATION" }, { statut: "annulee" },
    { role: "admin" },
  ];
  for (const body of corps) {
    assert.equal((await changer(id, body)).status, 400, JSON.stringify(body));
  }
  assert.equal(relireStatut(id), "en_attente");
});

test("400 : une propriété supplémentaire est refusée", async () => {
  const id = creer();
  for (const extra of [{ userId: 1 }, { role: "admin" }, { total: 0 }, { id: 2 }]) {
    assert.equal((await changer(id, { statut: "en_preparation", ...extra })).status, 400);
  }
  assert.equal(relireStatut(id), "en_attente");
});

test("404 : commande inconnue avec des données valides ; 400 reste prioritaire", async () => {
  assert.equal((await changer(999999, { statut: "en_preparation" })).status, 404);
  assert.equal((await changer(999999, { statut: "annulee" })).status, 400);
});

test("401 : token absent, invalide, forgé ou expiré, sur les deux routes", async () => {
  const id = creer();
  const options = { subject: "1", algorithm: "HS256", issuer: "pausedej-api", audience: "pausedej-client" };
  const forge = jwt.sign({ role: "admin" }, randomBytes(32).toString("hex"), { ...options, expiresIn: "1h" });
  const expire = jwt.sign({}, process.env.JWT_SECRET, { ...options, expiresIn: -10 });
  for (const token of [undefined, "FAUX", forge, expire]) {
    const patch = await request(`/api/commandes/${id}/statut`, { method: "PATCH", body: { statut: "en_preparation" }, token });
    assert.equal(patch.status, 401);
    assert.equal((await request("/api/commandes/a-preparer", { token })).status, 401);
  }
  assert.equal(relireStatut(id), "en_attente");
});

test("403 : le rôle lu en base fait foi, pas celui ajouté dans le JWT", async () => {
  const id = creer();
  const token = jwt.sign({ role: "admin" }, process.env.JWT_SECRET, {
    subject: String(alice.id), algorithm: "HS256", issuer: "pausedej-api", audience: "pausedej-client", expiresIn: "1h",
  });
  assert.equal((await changer(id, { statut: "en_preparation" }, token)).status, 403);
  assert.equal((await request("/api/commandes/a-preparer", { token })).status, 403);
});

// ---------- File de préparation ----------

test("File : 403 pour un étudiant, 200 pour l'employé et l'admin", async () => {
  assert.equal((await request("/api/commandes/a-preparer", { token: aliceToken })).status, 403);
  assert.equal((await request("/api/commandes/a-preparer", { token: employeToken })).status, 200);
  assert.equal((await request("/api/commandes/a-preparer", { token: adminToken })).status, 200);
});

test("File : 200 et [] si aucune commande ne correspond", async () => {
  for (const statut of ["prete", "livree", "annulee"]) creer(statut);
  const res = await request("/api/commandes/a-preparer", { token: employeToken });
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, []);
});

test("File : deux statuts seulement, triés par id croissant, même format JSON", async () => {
  // Ids insérés dans le désordre, statuts alternés.
  const insert = db.prepare("INSERT INTO commandes(id, total_centimes, statut, user_id) VALUES(?, 0, ?, ?)");
  for (const [id, statut] of [[50, "en_attente"], [10, "en_preparation"], [40, "en_preparation"], [20, "en_attente"], [30, "prete"], [60, "livree"], [70, "annulee"]]) {
    insert.run(id, statut, alice.id);
  }
  const { data: creee } = await request("/api/commandes", { method: "POST", token: aliceToken, body: { lignes: [{ platId: 2, quantite: 1 }] } });
  const { data: file } = await request("/api/commandes/a-preparer", { token: employeToken });
  assert.deepEqual(file.map((c) => [c.id, c.statut]), [
    [10, "en_preparation"], [20, "en_attente"], [40, "en_preparation"], [50, "en_attente"], [creee.id, "en_attente"],
  ]);
  const detail = await request(`/api/commandes/${creee.id}`, { token: employeToken });
  assert.deepEqual(file.at(-1), detail.data);
});

test("File : une commande la quitte lorsqu'elle devient prête", async () => {
  const id = creer("en_preparation");
  assert.equal((await request("/api/commandes/a-preparer", { token: employeToken })).data.length, 1);
  assert.equal((await changer(id, { statut: "prete" })).status, 200);
  assert.deepEqual((await request("/api/commandes/a-preparer", { token: employeToken })).data, []);
});

// ---------- Non-régression ----------

test("Le changement de statut ne modifie ni le stock, ni le reste de la commande", async () => {
  const { data: avant } = await request("/api/commandes", { method: "POST", token: aliceToken, body: { lignes: [{ platId: 1, quantite: 2 }] } });
  const stock = plats.getOneById(1).stock;
  const res = await changer(avant.id, { statut: "en_preparation" });
  assert.deepEqual(res.data, { ...avant, statut: "en_preparation" });
  assert.equal(plats.getOneById(1).stock, stock);
});

test("Une commande sans propriétaire est gérée par le personnel mais invisible à l'étudiant", async () => {
  const id = creer("en_attente", null);
  assert.equal((await changer(id, { statut: "en_preparation" })).status, 200);
  assert.equal((await request("/api/commandes/a-preparer", { token: employeToken })).data[0].id, id);
  assert.equal((await request(`/api/commandes/${id}`, { token: aliceToken })).status, 404);
  assert.deepEqual((await request("/api/commandes/miennes", { token: aliceToken })).data, []);
});
