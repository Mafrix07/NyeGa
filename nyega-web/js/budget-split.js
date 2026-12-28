/**
 * NYEGA - Répartition du budget par catégorie (montants entiers en FCFA)
 */
(function(root) {
  'use strict';

  // Répartition proposée par défaut, en % du budget
  const DEFAULT_BUDGET_WEIGHTS = {
    'Alimentation': 40,
    'Transport': 20,
    'Connexion internet': 10,
    'Autres': 10,
    'Soins et beauté': 8,
    'Plaisirs': 7,
    'Crédit d\'appel': 5
  };

  /**
   * Répartit total selon des poids { nom: poids }. La somme vaut toujours exactement total.
   * Montants arrondis à la centaine inférieure ; le reste va à la catégorie de plus grand poids.
   */
  function splitBudget(total, weights) {
    let entries = Object.entries(weights || {});
    let sum = entries.reduce((s, [, w]) => s + w, 0);
    if (sum <= 0) {
      entries = Object.entries(DEFAULT_BUDGET_WEIGHTS);
      sum = 100;
    }
    const result = {};
    let assigned = 0;
    let largest = entries[0];
    entries.forEach(entry => {
      const [name, weight] = entry;
      result[name] = Math.floor((total * weight) / sum / 100) * 100;
      assigned += result[name];
      if (weight > largest[1]) largest = entry;
    });
    result[largest[0]] += total - assigned;
    return result;
  }

  root.DEFAULT_BUDGET_WEIGHTS = DEFAULT_BUDGET_WEIGHTS;
  root.splitBudget = splitBudget;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { DEFAULT_BUDGET_WEIGHTS, splitBudget };
  }
})(typeof window !== 'undefined' ? window : global);
