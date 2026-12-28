/**
 * TESTS DE NON-RÉGRESSION : exécutent le vrai js/app.js avec un DOM et une base simulés.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const JS_DIR = path.join(__dirname, '../nyega-web/js');
const dict = require(path.join(JS_DIR, 'local-dictionary.js'));
const split = require(path.join(JS_DIR, 'budget-split.js'));
const NyegaChartData = require(path.join(JS_DIR, 'chart-data.js'));

const DAY = 86400000;
const isoDay = offset => new Date(Date.now() + offset * DAY).toISOString().split('T')[0];
const UUID = '3f2b8c1e-0d4a-4b57-9a65-1c2d3e4f5a6b';

async function loadApp({ budget, expenses, updateExpense, caisse = { balance: 0 }, saved = [], saveAllocations, closed = [] }) {
  const elements = {};
  const makeEl = () => ({
    style: {}, value: '', textContent: '', innerText: '', innerHTML: '',
    classList: { add() {}, remove() {}, toggle() {} },
    appendChild() {}, addEventListener() {}, focus() {}, remove() {}, reset() {}, querySelector: () => null
  });
  const listeners = {};
  const timers = [];
  const rules = [];
  const document = {
    getElementById: id => (elements[id] = elements[id] || makeEl()),
    createElement: makeEl,
    querySelectorAll: () => [],
    addEventListener: (name, fn) => { listeners[name] = fn; }
  };
  const NyegaDB = {
    isLive: () => true,
    getUser: async () => ({ id: 'u1', email: 'a@b.c' }),
    closeExpiredBudgets: async () => [],
    getCategories: async () => [
      { id: 'c-alim', name: 'Alimentation', color: '#10B982', icon: 'fa-cutlery' },
      { id: 'c-autres', name: 'Autres', color: '#64748B', icon: 'fa-tag' }
    ],
    getBudget: async () => budget,
    getClosedBudgets: async () => closed,
    addExpense: async e => ({ id: 'new', ...e }),
    getLastClosedBudget: async () => null,
    getExpenses: async () => expenses,
    getUserRules: async () => rules,
    saveUserRule: async (keyword, category_name) => { rules.push({ keyword, category_name }); },
    getCaisseBalance: async () => caisse.balance,
    withdrawFromCaisse: async (amount, note) => {
      (caisse.calls = caisse.calls || []).push([amount, note]);
      return (caisse.balance -= amount);
    },
    getCaisseMovements: async () => [],
    saveBudget: async b => ({ ...budget, ...b }),
    saveBudgetAllocations: saveAllocations || (async (id, a) => { saved.push([id, { ...a }]); }),
    updateExpense
  };
  const charts = {};
  class Chart {
    constructor(canvas, config) {
      this.id = Object.keys(elements).find(k => elements[k] === canvas);
      charts[this.id] = config;
    }
    destroy() { delete charts[this.id]; }
  }
  const window = {
    ...dict, ...split, NyegaChartData, Chart, NyegaDB, location: { hash: '' },
    addEventListener() {}, scrollTo() {}
  };
  const context = {
    window, document, NyegaDB, Chart, console: { log() {}, warn() {}, error() {} },
    localStorage: { clear() {} }, sessionStorage: { clear() {} },
    formatFCFA: n => `${n} FCFA`,
    setTimeout: (fn, ms) => timers.push(ms), clearTimeout() {}
  };
  vm.runInNewContext(fs.readFileSync(path.join(JS_DIR, 'app.js'), 'utf8'), context);
  await listeners.DOMContentLoaded();
  return { window, document, charts, elements, timers, rules };
}

const budget = { status: 'active', monthly_amount: 50000, period_start: isoDay(-3), period_end: isoDay(20) };
const expense = (id, amount, date) => ({
  id, amount, expense_date: date, description: 'chemise', category_id: 'c-autres'
});

const tests = {
  "Correction 1-tap d'une dépense existante (id UUID)": async () => {
    const calls = [];
    const expenses = [expense(UUID, 1000, isoDay(0))];
    const app = await loadApp({ budget, expenses, updateExpense: async (id, d) => { calls.push([id, d.category_id]); } });
    app.window.open1TapCategoryPicker(UUID);
    await app.window.select1TapCategory('Alimentation', 'c-alim');
    assert.deepStrictEqual(calls, [[UUID, 'c-alim']]);
    assert.strictEqual(expenses[0].category_id, 'c-alim');
    assert.strictEqual(app.rules[0].keyword, 'chemise');
  },

  'Correction 1-tap en échec : catégorie inchangée, erreur affichée': async () => {
    const expenses = [expense(UUID, 1000, isoDay(0))];
    const app = await loadApp({ budget, expenses, updateExpense: async () => { throw new Error('réseau'); } });
    app.window.open1TapCategoryPicker(UUID);
    await app.window.select1TapCategory('Alimentation', 'c-alim');
    assert.strictEqual(expenses[0].category_id, 'c-autres');
    assert.strictEqual(app.rules.length, 0);
    assert.match(app.elements.nyegaToast.textContent, /réseau/);
  },

  'Analyse limitée à la période active': async () => {
    // 4 jours écoulés (J-3 à J inclus), 4000 F dans la période, 90000 F avant
    const expenses = [expense('a', 4000, isoDay(-1)), expense('b', 90000, isoDay(-40))];
    const app = await loadApp({ budget, expenses });
    app.window.navigateToScreen('analyse', false);
    assert.strictEqual(app.elements.statsAvgPerDay.innerText, '1000 FCFA');
    assert.strictEqual(app.elements.statsMaxExpense.innerText, '4000 FCFA');
  },

  'Retrait de caisse : montant envoyé, solde mis à jour, excès refusé': async () => {
    const caisse = { balance: 12000 };
    const app = await loadApp({ budget, expenses: [], caisse });
    await app.window.renderCaisseCard();
    const withdraw = async amount => {
      app.window.openWithdrawModal();
      app.document.getElementById('withdrawAmount').value = amount;
      app.document.getElementById('withdrawNote').value = 'livre';
      await app.window.handleWithdraw({ preventDefault() {} });
    };
    for (const invalid of ['12001', '0', '-5', '1.5']) await withdraw(invalid);
    assert.strictEqual(caisse.calls, undefined);
    await withdraw('2000');
    assert.deepStrictEqual(caisse.calls, [[2000, 'livre']]);
    assert.strictEqual(app.elements.homeCaisseBalance.innerText, '10000 FCFA');
    assert.strictEqual(app.elements.modalWithdraw.style.display, 'none');
  },

  'Répartition : somme toujours égale au budget': async () => {
    for (const total of [1, 99, 750, 50000, 33333, 1234567]) {
      const parts = Object.values(split.splitBudget(total, split.DEFAULT_BUDGET_WEIGHTS));
      assert.strictEqual(parts.reduce((a, b) => a + b, 0), total);
      assert.ok(parts.every(p => Number.isInteger(p) && p >= 0));
    }
    assert.strictEqual(split.splitBudget(50000, split.DEFAULT_BUDGET_WEIGHTS)['Alimentation'], 20000);
    assert.deepStrictEqual(split.splitBudget(2000, { a: 300, b: 700 }), { a: 600, b: 1400 });
  },

  'Répartition : modification, mise à l\'échelle, blocage du dépassement, enregistrement': async () => {
    const saved = [];
    const b = { ...budget, id: 'b1', category_allocations: { 'Alimentation': 30000, 'Autres': 20000 } };
    const app = await loadApp({ budget: b, expenses: [], saved });
    const field = (id, v) => { app.document.getElementById(id).value = v; };
    const save = () => app.window.handleSaveBudget({ preventDefault() {} });
    app.window.navigateToScreen('budget', false);
    field('budgetAmount', '100000');
    field('budgetStartDate', b.period_start);
    field('budgetEndDate', b.period_end);
    app.window.onBudgetAmountChange();
    app.window.onBudgetSplitInput(1, '50000'); // 60000 + 50000 > 100000
    await save();
    assert.strictEqual(saved.length, 0);
    app.window.onBudgetSplitInput(1, '35000');
    await save();
    assert.deepStrictEqual(saved, [['b1', { 'Alimentation': 60000, 'Autres': 35000 }]]);
  },

  'Accueil : reste et dépassement par catégorie, période active seulement': async () => {
    const b = { ...budget, category_allocations: { 'Alimentation': 30000, 'Autres': 1000 } };
    const expenses = [expense('a', 1500, isoDay(0)), expense('b', 9000, isoDay(-40))];
    const app = await loadApp({ budget: b, expenses });
    app.window.navigateToScreen('accueil', false);
    const html = app.elements.homeCategoryBudgets.innerHTML;
    assert.match(html, /Reste 30000 FCFA/);
    assert.match(html, /Dépassé de 500 FCFA/);
  },

  'Répartition non enregistrée : le budget est gardé et le problème signalé': async () => {
    const app = await loadApp({ budget, expenses: [], saveAllocations: async () => { throw new Error('colonne absente'); } });
    app.window.navigateToScreen('budget', false);
    app.document.getElementById('budgetStartDate').value = budget.period_start;
    app.document.getElementById('budgetEndDate').value = budget.period_end;
    await app.window.handleSaveBudget({ preventDefault() {} });
    assert.match(app.elements.nyegaToast.textContent, /mais pas la répartition/);
  },

  'Une dépense est retirée de sa catégorie et du budget total': async () => {
    const b = { ...budget, category_allocations: { 'Alimentation': 30000, 'Autres': 20000 } };
    const app = await loadApp({ budget: b, expenses: [] });
    const field = (id, v) => { app.document.getElementById(id).value = v; };
    field('expenseAmount', '1500');
    field('expenseDescription', 'riz');
    field('expenseDate', isoDay(0));
    field('expensePaymentMethod', 'Espèces');
    app.window.onDescriptionInputChange();
    await app.window.handleCreateExpense({ preventDefault() {} });
    const toast = app.elements.nyegaToast.textContent;
    assert.match(toast, /Alimentation : reste 28500 FCFA/);
    assert.match(toast, /Budget total : reste 48500 FCFA/);
    app.window.navigateToScreen('accueil', false);
    assert.strictEqual(app.elements.homeRemainingAmount.innerText, '48500 FCFA');
    assert.match(app.elements.homeCategoryBudgets.innerHTML, /Reste 28500 FCFA/);
    assert.match(app.elements.homeCategoryBudgets.innerHTML, /Reste 20000 FCFA/);
  },

  'Graphiques : rythme, catégories, jours et périodes': async () => {
    const b = { ...budget, monthly_amount: 48000, category_allocations: { 'Alimentation': 40000, 'Autres': 8000 } };
    const expenses = [expense('a', 9000, isoDay(-2)), expense('b', 3000, isoDay(0)), expense('c', 7777, isoDay(-40))];
    const closed = [
      { period_end: isoDay(-5), monthly_amount: 50000, closing_leftover: 12000, closing_overspend: 0 },
      { period_end: isoDay(-35), monthly_amount: 40000, closing_leftover: 0, closing_overspend: 3000 }
    ];
    const app = await loadApp({ budget: b, expenses, closed });
    app.window.navigateToScreen('analyse', false);
    app.window.navigateToScreen('analyse', false); // un second passage ne doit rien dupliquer
    const series = (id, i) => [...app.charts[id].data.datasets[i].data];
    assert.strictEqual(series('chartPace', 0).length, 25); // départ à 0, puis J-3 à J+20
    assert.deepStrictEqual(series('chartPace', 0).slice(0, 6), [0, 0, 9000, 9000, 12000, null]);
    assert.strictEqual(series('chartPace', 1).at(-1), 48000);
    assert.match(app.elements.chartPaceCaption.textContent, /4000 FCFA de plus/); // 12000 contre 8000
    assert.deepStrictEqual(series('chartDaily', 0).slice(0, 4), [0, 9000, 0, 3000]);
    assert.strictEqual(series('chartCategory0', 0)[4], 0);
    assert.strictEqual(series('chartCategory1', 0)[4], 12000);
    assert.deepStrictEqual(series('chartPeriods', 0), [40000, 50000]);
    assert.deepStrictEqual(series('chartPeriods', 1), [43000, 38000]);
  },

  'Graphiques : courbe visible dès le premier jour de la période': async () => {
    const b = { ...budget, period_start: isoDay(0), category_allocations: { 'Autres': 50000 } };
    const app = await loadApp({ budget: b, expenses: [expense('a', 3000, isoDay(0))] });
    app.window.navigateToScreen('analyse', false);
    for (const id of ['chartPace', 'chartCategory0']) {
      const line = app.charts[id].data.datasets[0];
      assert.deepStrictEqual([...line.data].slice(0, 3), [0, 3000, null]);
      assert.strictEqual(line.pointRadius({ dataIndex: 1 }), 4);
      assert.strictEqual(line.pointRadius({ dataIndex: 0 }), 0);
    }
  },

  'Graphiques : « Mes périodes » masqué avec une seule période terminée': async () => {
    const app = await loadApp({ budget, expenses: [], closed: [{ period_end: isoDay(-5), monthly_amount: 1 }] });
    app.window.navigateToScreen('analyse', false);
    assert.strictEqual(app.elements.cardPeriods.style.display, 'none');
    assert.strictEqual(app.charts.chartPeriods, undefined);
  },

  'showToast respecte la durée demandée': async () => {
    const app = await loadApp({ budget, expenses: [] });
    app.window.showToast('x', 6000);
    assert.strictEqual(app.timers.at(-1), 6000);
  },

  'Règles mémorisées comparées en mots entiers': async () => {
    const riz = [{ keyword: 'riz', category_name: 'Alimentation' }];
    assert.strictEqual(dict.resolveCategoryLocal('horizon lointain', riz), null);
    assert.strictEqual(dict.resolveCategoryLocal('riz au gras', riz).source, 'user_rule');
    const chemise = [{ keyword: 'chemise', category_name: 'Autres' }];
    assert.strictEqual(dict.resolveCategoryLocal('deux chemises', chemise).source, 'user_rule');
  }
};

(async () => {
  let failed = 0;
  for (const [name, fn] of Object.entries(tests)) {
    try {
      await fn();
      console.log(`✅ [PASS] ${name}`);
    } catch (err) {
      failed++;
      console.error(`❌ [FAIL] ${name}\n   ${err.message}`);
    }
  }
  process.exit(failed ? 1 : 0);
})();
