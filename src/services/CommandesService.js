import { HttpError } from "../errors/HttpError.js";
import { Role } from "../enums/Role.js";
import { StatutCommande } from "../enums/StatutCommande.js";

// Chaque statut n'a qu'un seul successeur ; LIVREE n'en a pas (état terminal).
const TRANSITIONS = Object.freeze({
  [StatutCommande.EN_ATTENTE]: StatutCommande.EN_PREPARATION,
  [StatutCommande.EN_PREPARATION]: StatutCommande.PRETE,
  [StatutCommande.PRETE]: StatutCommande.LIVREE,
});

// ANNULEE existe dans l'enum mais ne fait pas partie de ce workflow.
const STATUTS_WORKFLOW = Object.freeze([
  StatutCommande.EN_ATTENTE,
  StatutCommande.EN_PREPARATION,
  StatutCommande.PRETE,
  StatutCommande.LIVREE,
]);

const STATUTS_A_PREPARER = Object.freeze([
  StatutCommande.EN_ATTENTE,
  StatutCommande.EN_PREPARATION,
]);

export class CommandesService {
  constructor(repo, platsRepo, transaction) {
    this.repo = repo;
    this.platsRepo = platsRepo;
    this.transaction = transaction;
  }

  getAll = () => {
    return this.repo.getAll();
  };

  getMiennes = (userId) => {
    return this.repo.getAllByUserId(userId);
  };

  getAPreparer = () => {
    return this.repo.getAllByStatuts(STATUTS_A_PREPARER);
  };

  validateId = (rawId) => {
    const id = Number(rawId);

    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new HttpError(400, "Identifiant invalide");
    }

    return id;
  };

  getOneById = (rawId, user) => {
    const id = this.validateId(rawId);

    const commande = this.repo.getOneById(id);

    if (!commande) {
      throw new HttpError(404, "Commande introuvable");
    }

    // Même réponse pour une commande absente ou appartenant à autrui.
    if (user.role === Role.ETUDIANT && commande.userId !== user.id) {
      throw new HttpError(404, "Commande introuvable");
    }

    return commande;
  };

  validateStatut = (body) => {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new HttpError(400, "Corps de requête invalide");
    }

    const proprietes = Object.keys(body);

    if (proprietes.length !== 1 || proprietes[0] !== "statut") {
      throw new HttpError(400, "Le corps doit contenir uniquement le statut");
    }

    if (!STATUTS_WORKFLOW.includes(body.statut)) {
      throw new HttpError(400, "Statut non autorisé");
    }

    return body.statut;
  };

  changerStatut = (rawId, body) => {
    // Données validées avant la lecture : 400 est prioritaire sur 404.
    const id = this.validateId(rawId);
    const nouveauStatut = this.validateStatut(body);

    return this.transaction(() => {
      const commande = this.repo.getOneById(id);

      if (!commande) {
        throw new HttpError(404, "Commande introuvable");
      }

      if (TRANSITIONS[commande.statut] !== nouveauStatut) {
        throw new HttpError(409, "Transition de statut interdite");
      }

      if (!this.repo.updateStatut(id, commande.statut, nouveauStatut)) {
        throw new HttpError(409, "La commande a été modifiée entre-temps");
      }

      return this.repo.getOneById(id);
    });
  };

  validateLigne = (ligne) => {
    if (
      !ligne ||
      typeof ligne !== "object" ||
      Array.isArray(ligne) ||
      !Number.isSafeInteger(ligne.platId) ||
      ligne.platId <= 0 ||
      !Number.isSafeInteger(ligne.quantite) ||
      ligne.quantite <= 0
    ) {
      throw new HttpError(400, "Ligne de commande invalide");
    }
  };

  storeOne = (body, userId) => {
    const lignes = body?.lignes;

    if (!Array.isArray(lignes) || lignes.length === 0) {
      throw new HttpError(400, "Au moins une ligne de commande est requise");
    }

    return this.transaction(() => {
      let totalCentimes = 0;

      const lignesValidees = [];

      for (const ligne of lignes) {
        this.validateLigne(ligne);

        const plat = this.platsRepo.getOneById(ligne.platId);

        if (!plat || !plat.disponible) {
          throw new HttpError(400, "Plat inexistant ou indisponible");
        }

        // Dans la même transaction : le stock est restauré en cas d'erreur.
        if (!this.platsRepo.decrementerStock(plat.id, ligne.quantite)) {
          throw new HttpError(409, "Stock insuffisant");
        }

        totalCentimes += plat.prix_centimes * ligne.quantite;

        if (!Number.isSafeInteger(totalCentimes)) {
          throw new HttpError(400, "Total trop élevé");
        }

        lignesValidees.push({
          platId: plat.id,
          nom: plat.nom,
          quantite: ligne.quantite,
          prixUnitaireCentimes: plat.prix_centimes,
        });
      }

      const commandeId = this.repo.storeOne({
        totalCentimes,
        statut: StatutCommande.EN_ATTENTE,
        userId,
      });

      for (const ligne of lignesValidees) {
        this.repo.storeLigne(commandeId, ligne);
      }

      return this.repo.getOneById(commandeId);
    });
  };
}
