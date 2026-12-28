/**
 * TESTS DE NON-RÉGRESSION : exécutent le vrai js/app.js avec un DOM et une base simulés.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const JS_DIR = path.join(__dirname, '../nyega-web/js');
const dict = require(path.join(JS_DIR, 'local-dictionary.js'));

const DAY = 86400000;
const isoDay = offset => new Date(Date.now() + offset * DAY).toISOString().split('T')[0];
const UUID = '3f2b8c1e-0d4a-4b57-9a65-1c2d3e4f5a6b';

async function loadApp({ budget, expenses, updateExpense, caisse = { balance: 0 } }) {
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
    getClosedBudgets: async () => [],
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
    updateExpense
  };
  const window = {
    ...dict, NyegaDB, location: { hash: '' },
    addEventListener() {}, scrollTo() {}
  };
  const context = {
    window, document, NyegaDB, console: { log() {}, warn() {}, error() {} },
    localStorage: { clear() {} }, sessionStorage: { clear() {} },
    formatFCFA: n => `${n} FCFA`,
    setTimeout: (fn, ms) => timers.push(ms), clearTimeout() {}
  };
  vm.runInNewContext(fs.readFileSync(path.join(JS_DIR, 'app.js'), 'utf8'), context);
  await listeners.DOMContentLoaded();
  return { window, document, elements, timers, rules };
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
