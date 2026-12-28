/**
 * NYEGA - Préparation des données des graphiques (sans DOM). Dates au format 'AAAA-MM-JJ'.
 */
(function(root) {
  'use strict';

  function listDays(start, end) {
    const days = [];
    for (let t = Date.parse(start); t <= Date.parse(end); t += 86400000) {
      days.push(new Date(t).toISOString().split('T')[0]);
    }
    return days;
  }

  function dailyTotals(expenses, days) {
    const totals = new Map(days.map(d => [d, 0]));
    expenses.forEach(e => {
      if (totals.has(e.expense_date)) {
        totals.set(e.expense_date, totals.get(e.expense_date) + Math.round(Number(e.amount) || 0));
      }
    });
    return [...totals.values()];
  }

  // Cumul jour par jour ; null après lastDay pour que la courbe s'arrête là
  function cumulative(totals, days, lastDay) {
    let sum = 0;
    return totals.map((v, i) => {
      sum += v;
      return days[i] <= lastDay ? sum : null;
    });
  }

  // Rythme idéal : la même somme chaque jour jusqu'à la fin de la période
  function idealPace(budget, days) {
    return days.map((_, i) => Math.round((budget * (i + 1)) / days.length));
  }

  // Dépensé d'une période terminée, d'après les montants figés à sa clôture
  function closedBudgetSpent(b) {
    return Math.round(Number(b.monthly_amount) || 0) -
      (Number(b.closing_leftover) || 0) + (Number(b.closing_overspend) || 0);
  }

  const api = { listDays, dailyTotals, cumulative, idealPace, closedBudgetSpent };
  root.NyegaChartData = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : global);
