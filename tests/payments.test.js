// 支払い管理の計算・データ処理のテスト(画面は対象外)。使うのは架空のデータだけ。
// 実行方法: node --test(リポジトリのいちばん上で)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};

require('../js/core/util.js');
require('../js/core/store.js');
require('../js/features/future/model.js'); // v7 → v8 の移行
require('../js/features/monthly/model.js');
require('../js/features/payments/model.js');
require('../js/features/payments/legacy.js');
require('../js/features/assets/model.js'); // v2 → v3 の移行
require('../js/features/inventory/model.js'); // v3 → v4 の移行
require('../js/features/sidejob/model.js');
require('../js/data/sample.js');

const { util: U, store, monthlyModel: M, paymentsModel: P, paymentsLegacy: L, sample } = globalThis.MT;

const NOW = new Date(2026, 10, 15); // 2026-11-15
const YM = '2026-11';

/** 架空の口座 2 つ(銀行・手元現金)と支払い管理の入ったデータ */
function fixture() {
  const d = store.createEmpty(NOW);
  const m = d.monthly;
  const a = M.addItem(m, 'cat_cash', '架空銀行A');
  const b = M.addItem(m, 'cat_cash', '架空銀行B');
  const w = M.addItem(m, 'cat_cash', '手元の現金');
  d.payments.month = YM;
  P.linkAccount(d, a.id, 'bank');
  P.linkAccount(d, b.id, 'bank');
  P.linkAccount(d, w.id, 'cash');
  P.setBalance(d.payments, a.id, 50000, '2026-11-01');
  P.setBalance(d.payments, b.id, 10000, '2026-11-01');
  P.setBalance(d.payments, w.id, 5000, '2026-11-01');
  return { d, p: d.payments, a: a.id, b: b.id, w: w.id };
}

function sumCategories(t, key) {
  return Object.values(t.byCategory).reduce((s, c) => s + c[key], 0);
}

test('段階1(v1)のデータを移行しても月末記録は変わらず、現金区分の項目が口座になる', () => {
  const v1 = {
    app: 'money-tracker',
    schemaVersion: 1,
    meta: {},
    monthly: {
      categories: [
        { id: 'cat_cash', name: '現金' },
        { id: 'cat_invest', name: '投資' },
      ],
      items: [
        { id: 'a', categoryId: 'cat_cash', name: '架空銀行' },
        { id: 'w', categoryId: 'cat_cash', name: '財布' },
        { id: 's', categoryId: 'cat_invest', name: '架空証券' },
      ],
      records: {
        '2026-08': { values: { a: 1000, w: 10 }, confirmed: {}, memo: '' },
        '2026-09': { values: { a: 2000 }, confirmed: {}, memo: 'メモ' },
      },
    },
  };
  const res = store.prepare(v1);
  assert.equal(res.ok, true);
  assert.equal(res.migrated, true);
  assert.equal(res.data.schemaVersion, store.SCHEMA_VERSION); // v1 → v2 → … と続けて移行
  assert.deepEqual(res.data.monthly.records['2026-09'].values, { a: 2000 });
  assert.equal(res.data.monthly.records['2026-09'].memo, 'メモ');
  assert.deepEqual(
    res.data.payments.accounts.map((x) => [x.itemId, x.kind, x.balance]),
    [
      ['a', 'bank', 2000], // 最新の記録の値
      ['w', 'cash', 10], // 最新で空なら、その前の値
    ]
  );
});

test('カテゴリ別・未済・合計は同じ明細から出るので必ず一致する(内訳・残り・特別支出を含む)', () => {
  const { p, a, b } = fixture();
  P.saveBill(p, {
    name: 'カードX',
    amount: 50000,
    dueDay: 10,
    accountId: a,
    category: 'variable',
    subItems: [
      { name: 'サブスク', amount: 1500, category: 'fixed' },
      { name: '終わった内訳', amount: 9999, category: 'fixed', endMonth: '2026-10' },
      { name: '積立', amount: 10000, category: 'investment' },
    ],
  });
  P.saveBill(p, { name: 'ローンY', amount: 30000, dueDay: 27, accountId: b, category: 'loan', done: true });
  P.saveBill(p, { name: '終了Z', amount: 7000, category: 'fixed', endMonth: '2026-10' });
  P.saveBill(p, { name: '未入力W', amount: null, category: 'variable', subItems: [{ name: '固定分', amount: 800, category: 'fixed' }] });
  P.saveSpecial(p, { name: '税金', amount: 20000, month: YM });
  P.saveSpecial(p, { name: '来年の税金', amount: 99999, month: '2027-05' });

  const t = P.totals(p, YM);
  assert.equal(t.byCategory.fixed.total, 1500 + 800);
  assert.equal(t.byCategory.investment.total, 10000);
  assert.equal(t.byCategory.variable.total, 50000 - 1500 - 10000); // 請求額の残り
  assert.equal(t.byCategory.loan.total, 30000);
  assert.equal(t.byCategory.special.total, 20000);
  assert.equal(t.total, 50000 + 30000 + 800 + 20000);
  assert.equal(t.unpaid, t.total - 30000);
  assert.equal(sumCategories(t, 'total'), t.total);
  assert.equal(sumCategories(t, 'unpaid'), t.unpaid);
  assert.equal(P.cashflow(p, YM).remaining, t.unpaid);
  assert.deepEqual(P.activeBills(p, YM).map((x) => x.name), ['カードX', 'ローンY', '未入力W']); // 終了Z は非表示
});

test('内訳の合計が請求額を超えると警告になり、それでも合計は一致する', () => {
  const { d, p, a } = fixture();
  P.saveBill(p, { name: '超過', amount: 1000, accountId: a, category: 'fixed', subItems: [{ name: 'x', amount: 1500, category: 'variable' }] });
  const bill = p.bills[0];
  assert.equal(P.isOverSub(bill, YM), true);
  assert.equal(P.warnings(d, YM).overSub.length, 1);
  const t = P.totals(p, YM);
  assert.equal(t.total, 1000); // 引き落とされるのは請求額
  assert.equal(sumCategories(t, 'total'), t.total);
});

test('口座ごとの引き落とし・入金予定・引落後予想(済は含めない)', () => {
  const { d, p, a, b, w } = fixture();
  P.setBalance(p, w, 0, '2026-11-01'); // 現金の余りを回さない形で見る
  P.saveBill(p, { name: '1', amount: 70000, accountId: a, category: 'fixed' });
  P.saveBill(p, { name: '2', amount: 5000, accountId: a, category: 'fixed', done: true });
  P.saveBill(p, { name: '3', amount: 12345, accountId: b, category: 'variable' });
  P.saveIncome(p, { name: '給与', amount: 100000, fixed: true, targetId: a });
  const rows = P.accountRows(d, YM);
  const ra = rows.find((r) => r.itemId === a);
  const rb = rows.find((r) => r.itemId === b);
  assert.equal(ra.withdraw, 70000);
  assert.equal(ra.withdrawAll, 75000);
  assert.equal(ra.need, 20000);
  assert.equal(rb.need, 3000); // 2,345 → 1,000 円単位で切り上げ
  assert.equal(ra.incoming + rb.incoming, 100000);
  assert.equal(rb.after, 10000 + 3000 - 12345);
  assert.equal(ra.after, 50000 + 97000 - 70000);
});

test('自動振り分け:優先振込先のある入金を先に使い、残りは優先振込先へ。指定なしの余りは振り分けない', () => {
  const { p, a, b, w } = fixture();
  P.setBalance(p, w, 0, '2026-11-01'); // 現金の余りを回さない形で見る
  P.saveBill(p, { name: 'A の引き落とし', amount: 80000, accountId: a, category: 'loan' });
  P.saveBill(p, { name: 'B の引き落とし', amount: 25500, accountId: b, category: 'fixed' });
  P.saveIncome(p, { id: 'free', name: '指定なし', amount: 20000, fixed: false, targetId: null });
  P.saveIncome(p, { id: 'toB', name: 'B宛て', amount: 50000, fixed: true, targetId: b });
  const plan = P.autoPlan(p, YM);
  // A の不足 30,000、B の不足 15,500 → 16,000
  // B宛て(先に使う):B に 16,000 → A に 30,000 → 残り 4,000 は B へ。指定なしは使わない
  const get = (inc, acc) => (plan.find((x) => x.incomeId === inc && x.accountId === acc) || {}).amount || 0;
  assert.equal(get('toB', b), 16000 + 4000);
  assert.equal(get('toB', a), 30000);
  assert.equal(get('free', a) + get('free', b), 0);
  const sum = P.planSummary(p, YM);
  assert.deepEqual(sum.unassigned.map((u) => [u.income.id, u.rest]), [['free', 20000]]);
});

test('口座の余り:回せる額は 1,000 円単位で、1,000 円以下の端数は残す', () => {
  const { p, a, b, w } = fixture();
  P.saveBill(p, { name: 'x', amount: 19500, accountId: a, category: 'fixed' }); // A:50,000 − 19,500 = 30,500
  P.saveBill(p, { name: 'y', amount: 9000, accountId: b, category: 'fixed' }); // B:10,000 − 9,000 = 1,000
  const sp = P.spareOf(p, YM);
  assert.equal(sp.get(a), 30000); // 500 円は残す
  assert.equal(sp.get(b), 0); // 1,000 円以下は回さない
  assert.equal(sp.get(w), 4000); // 5,000 ちょうど → 1,000 円は残す
  P.setBalance(p, a, null, '2026-11-01');
  assert.equal(P.spareOf(p, YM).get(a), 0); // 残高が未入力
});

test('自動振り分け:足りている口座の余りを、足りない口座へ回す(入金の残りより先)', () => {
  const { d, p, a, b, w } = fixture();
  // A:余り 50,000 − 20,000 = 30,000 → 回せる 29,000 / B:10,000 − 30,000 → 20,000 不足 / 現金:回せる 4,000
  const c = M.addItem(d.monthly, 'cat_cash', '架空銀行C').id;
  P.linkAccount(d, c, 'bank');
  P.setBalance(p, c, 2000, '2026-11-01');
  P.saveBill(p, { name: 'a', amount: 20000, accountId: a, category: 'fixed' });
  P.saveBill(p, { name: 'b', amount: 30000, accountId: b, category: 'fixed' });
  P.saveBill(p, { name: 'c', amount: 15500, accountId: c, category: 'fixed' }); // C:13,500 → 14,000 不足
  P.saveIncome(p, { id: 'sal', name: '給与', amount: 100000, fixed: true, targetId: c });
  const plan = P.autoPlan(p, YM);
  const tr = (from, to) => (plan.find((x) => x.fromId === from && x.accountId === to) || {}).amount || 0;
  const inc = (to) => (plan.find((x) => x.incomeId === 'sal' && x.accountId === to) || {}).amount || 0;
  // ① 給与は C の不足 14,000 を先に埋める(C へは余りを回さない)
  assert.equal(tr(a, c) + tr(w, c), 0);
  // ② B の不足 20,000 は、回せる額の多い A(29,000)から
  assert.equal(tr(a, b), 20000);
  assert.equal(tr(w, b), 0);
  // ③ 給与の残りは C へ
  assert.equal(inc(c), 100000);
  assert.equal(inc(b), 0);
  const rows = P.accountRows(d, YM);
  const row = (id) => rows.find((r) => r.itemId === id);
  assert.equal(row(a).outgoing, 20000);
  assert.equal(row(a).after, 50000 - 20000 - 20000);
  assert.equal(row(b).incoming, 20000);
  assert.equal(row(b).after, 0);
  assert.equal(P.planSummary(p, YM).outByAccount.get(a), 20000);
});

test('自動振り分け:余りだけで足りなければ、次に多い口座、そのあと入金', () => {
  const { p, a, b, w } = fixture();
  P.saveBill(p, { name: 'a', amount: 40000, accountId: a, category: 'fixed' }); // A:回せる 9,000
  P.saveBill(p, { name: 'b', amount: 30000, accountId: b, category: 'fixed' }); // B:20,000 不足
  P.saveIncome(p, { id: 'sal', name: '給与', amount: 50000, fixed: true });
  const plan = P.autoPlan(p, YM);
  const get = (k, v, to) => (plan.find((x) => x[k] === v && x.accountId === to) || {}).amount || 0;
  assert.equal(get('fromId', a, b), 9000);
  assert.equal(get('fromId', w, b), 4000);
  assert.equal(get('incomeId', 'sal', b), 7000);
});

test('移動した:両方の現在残高が動き、振り分けから消える(自動・手動)', () => {
  const { p, a, b } = fixture();
  P.saveBill(p, { name: 'a', amount: 20000, accountId: a, category: 'fixed' });
  P.saveBill(p, { name: 'b', amount: 30000, accountId: b, category: 'fixed' });
  const r = P.markTransferDone(p, YM, a, b, 20000, '2026-11-15');
  assert.deepEqual(r, { from: { before: 50000, after: 30000 }, to: { before: 10000, after: 30000 } });
  assert.equal(bal(p, a), 30000);
  assert.equal(bal(p, b), 30000);
  assert.equal(p.accounts.find((x) => x.itemId === b).balanceDate, '2026-11-15');
  assert.equal(P.autoPlan(p, YM).filter((x) => x.fromId).length, 0); // 足りたので、もう回さない
  // 手動:その行を消す
  P.saveBill(p, { name: 'b2', amount: 5000, accountId: b, category: 'fixed' });
  P.setTransfer(p, YM, a, b, 5000);
  assert.equal(p.allocation.mode, 'manual');
  P.markTransferDone(p, YM, a, b, 5000, '2026-11-16');
  assert.equal(p.allocation.items.filter((x) => x.fromId).length, 0);
  assert.equal(P.markTransferDone(p, YM, a, a, 1000, '2026-11-16'), null); // 同じ口座へは移せない
});

test('振り分けの口座からの行:手で直す・読み込みの点検・口座を外すと消える', () => {
  const { d, p, a, b, w } = fixture();
  P.setTransfer(p, YM, w, b, 3000);
  P.setTransfer(p, YM, a, b, 2000);
  P.setTransfer(p, YM, a, b, 0); // 0 で消す
  assert.deepEqual(P.planSummary(p, YM).items.filter((x) => x.fromId), [{ fromId: w, accountId: b, amount: 3000 }]);
  const back = P.normalize(JSON.parse(JSON.stringify(p)));
  assert.deepEqual(back.allocation.items.filter((x) => x.fromId), [{ fromId: w, accountId: b, amount: 3000 }]);
  // 出す側と入れる側が同じ行は読み込みで消す
  const raw = JSON.parse(JSON.stringify(p));
  raw.allocation.items.push({ fromId: a, accountId: a, amount: 1000 });
  assert.equal(P.normalize(raw).allocation.items.filter((x) => x.fromId === a).length, 0);
  // 出す側の口座を外すと消える
  P.unlinkAccount ? P.unlinkAccount(d, w) : (p.accounts = p.accounts.filter((x) => x.itemId !== w));
  P.finalize(d);
  assert.equal(p.allocation.items.filter((x) => x.fromId === w).length, 0);
});

test('v20 のデータを開ける(振り分けはそのまま)', () => {
  const { d, p, a } = fixture();
  P.saveIncome(p, { id: 'sal', name: '給与', amount: 30000, fixed: true });
  P.setAllocation(p, YM, 'sal', a, 5000);
  const v20 = JSON.parse(JSON.stringify(d));
  v20.schemaVersion = 20;
  const res = store.prepare(v20);
  assert.equal(res.ok, true);
  assert.equal(res.data.schemaVersion, store.SCHEMA_VERSION);
  assert.ok(store.SCHEMA_VERSION >= 21);
  assert.ok(res.data.payments.allocation.items.some((x) => x.incomeId === 'sal' && x.amount === 5000));
});

test('振り分けを手で直すと手動になり、提案に戻せる', () => {
  const { p, a, b } = fixture();
  P.saveBill(p, { name: 'x', amount: 60000, accountId: a, category: 'fixed' });
  P.saveIncome(p, { id: 'sal', name: '給与', amount: 30000, fixed: true });
  assert.equal(P.planSummary(p, YM).mode, 'auto');
  P.setAllocation(p, YM, 'sal', b, 5000);
  const s = P.planSummary(p, YM);
  assert.equal(s.mode, 'manual');
  assert.equal(s.byAccount.get(a), 10000); // 提案の分は残る
  assert.equal(s.byAccount.get(b), 5000);
  P.setAllocation(p, YM, 'sal', b, 50000);
  assert.equal(P.planSummary(p, YM).over.length, 1); // 入金額を超えた
  P.resetAllocation(p);
  assert.equal(P.planSummary(p, YM).mode, 'auto');
});

test('キャッシュフロー:確保している資金 − 残りの支払い = 差引予測残高', () => {
  const { p, a } = fixture();
  P.saveBill(p, { name: 'x', amount: 40000, accountId: a, category: 'fixed' });
  P.saveIncome(p, { name: '入金', amount: 30000, fixed: true });
  P.saveIncome(p, { name: '入金済み', amount: 99999, fixed: true, done: true });
  const cf = P.cashflow(p, YM);
  assert.equal(cf.balances, 65000);
  assert.equal(cf.pendingIncome, 30000);
  assert.equal(cf.secured, 95000);
  assert.equal(cf.remaining, 40000);
  assert.equal(cf.net, 55000);
});

test('特別支出:今月分は支払いに含め、今後の分は月あたりの積立額を出す', () => {
  const { p } = fixture();
  P.saveSpecial(p, { name: '今月', amount: 10000, month: YM });
  P.saveSpecial(p, { name: '5か月後', amount: 30000, month: '2027-04' });
  P.saveSpecial(p, { name: '済', amount: 50000, month: '2027-01', done: true });
  assert.equal(P.totals(p, YM).byCategory.special.total, 10000);
  const plan = P.savingPlan(p, YM);
  assert.equal(plan.rows.length, 1);
  assert.equal(plan.rows[0].months, 5);
  assert.equal(plan.rows[0].perMonth, 6000);
  assert.equal(plan.total, 6000);
});

test('月替わり:前月を履歴に保存し、済を外し、変動の金額を空にする(1回だけ)', () => {
  const { d, p, a } = fixture();
  P.saveBill(p, { id: 'card', name: 'カード', amount: 30000, accountId: a, category: 'variable', done: true, subItems: [{ name: '固定', amount: 1000, category: 'fixed' }, { name: '変動', amount: 2000, category: 'variable' }] });
  P.saveBill(p, { id: 'rent', name: '家賃', amount: 50000, accountId: a, category: 'fixed', done: true });
  P.saveBill(p, { id: 'end', name: '今月で終わり', amount: 3000, category: 'fixed', endMonth: YM });
  P.saveIncome(p, { id: 'sal', name: '給与', amount: 200000, fixed: true, done: true });
  P.saveIncome(p, { id: 'side', name: '副業', amount: 10000, fixed: false });
  P.setAllocation(p, YM, 'side', a, 1000);

  assert.equal(P.rollover(d, new Date(2026, 10, 30)), null); // 同じ月なら何もしない
  const res = P.rollover(d, new Date(2026, 11, 1));
  assert.deepEqual(res, { month: YM, to: '2026-12' });
  const h = p.history.find((x) => x.month === YM);
  assert.equal(h.payment, 30000 + 50000 + 3000);
  assert.equal(h.income, 210000);
  assert.equal(h.balance, 65000);
  assert.equal(Object.values(h.catTotals).reduce((s, v) => s + v, 0), h.payment);
  const card = p.bills.find((x) => x.id === 'card');
  assert.equal(card.done, false);
  assert.equal(card.amount, null);
  assert.deepEqual(card.subItems.map((x) => x.amount), [1000, null]);
  assert.equal(p.bills.find((x) => x.id === 'rent').amount, 50000);
  assert.equal(p.incomes.find((x) => x.id === 'side').amount, null);
  assert.equal(p.incomes.find((x) => x.id === 'sal').amount, 200000);
  assert.equal(p.allocation.mode, 'auto');
  assert.deepEqual(p.notice, { type: 'rollover', month: YM });
  assert.deepEqual(P.activeBills(p, '2026-12').map((x) => x.id), ['card', 'rent']); // 終了した支払いは非表示
  assert.equal(P.rollover(d, new Date(2026, 11, 2)), null);
});

test('口座の現在残高を月末記録に反映する(月が無ければ作り、入力済みにする)', () => {
  const { d, a, b } = fixture();
  const other = M.addItem(d.monthly, 'cat_invest', '架空証券');
  M.setValue(d.monthly, '2026-10', other.id, 777, '2026-10-31');
  const n = P.reflectToMonthly(d, YM, '2026-11-30');
  assert.equal(n, 3);
  assert.equal(M.getValue(d.monthly, YM, a), 50000);
  assert.equal(M.isConfirmed(d.monthly, YM, b), true);
  assert.equal(M.getValue(d.monthly, YM, other.id), 777); // ほかの項目は前月からコピー(未確認)
  assert.equal(M.isCarried(d.monthly, YM, other.id), true);
});

test('月末記録で項目を消すと、支払い管理の口座と参照も外れる', () => {
  const { d, a } = fixture();
  P.saveBill(d.payments, { id: 'x', name: 'x', amount: 1, accountId: a, category: 'fixed' });
  P.saveIncome(d.payments, { id: 'i', name: 'i', amount: 1, targetId: a });
  M.deleteItem(d.monthly, a);
  P.finalize(d);
  assert.equal(d.payments.accounts.some((x) => x.itemId === a), false);
  assert.equal(d.payments.bills[0].accountId, null);
  assert.equal(d.payments.incomes[0].targetId, null);
});

test('旧アプリのバックアップ(架空)を変換し、式を計算し、変換できない項目を報告する', () => {
  store.load();
  store.replaceAll(store.createEmpty(NOW), 'テスト');
  // 同じ名前の項目があれば、つなぐ
  store.update((d) => M.addItem(d.monthly, 'cat_cash', '架空銀行A'));
  const legacy = {
    accounts: [{ id: 1, name: '架空銀行A', amount: '100000+2500', incomingAmount: '', isIncomingDone: false, memo: '給与口座' }],
    wallets: [{ id: 'w1', name: '財布', amount: 12000, outgoAmount: '20000', isOutgoDone: false, isOutgoFixed: false, incomingAmount: '', memo: '' }],
    incomes: [
      { id: 'i1', name: '給与', amount: '250000', defaultTarget: 'account_1', isFixed: true, isDone: false, memo: '' },
      { id: 'i2', name: '臨時', amount: 'abc', defaultTarget: 'wallet_zz', isFixed: false, isDone: false },
    ],
    payments: [
      {
        id: 'p1',
        name: 'カードX',
        amount: '30000+1500*2',
        dueDate: '27',
        endDate: '',
        accountId: '1',
        category: 'variable',
        isDone: false,
        memo: '',
        subItems: [{ id: 's1', name: 'サブスク', amount: '980', category: 'fixed', endDate: '2030-01', memo: '' }],
      },
      { id: 'p2', name: '謎', amount: 5000, dueDate: '末', endDate: '2025/3', accountId: '9', category: 'other', isDone: true },
    ],
    specialPayments: [
      { id: 'sp1', name: '税金', amount: '40000', targetMonth: '2027-05', memo: '', isDone: false },
      { id: 'sp2', name: '不明', amount: '1', targetMonth: 'いつか' },
    ],
    history: [
      { id: '2026-09', label: '9月', income: '250000', payment: '180000', balance: '500000', catTotals: { loan: 50000, fixed: '30000', variable: '100000' }, details: [{ name: 'カードX', amount: '31000', category: 'variable' }], incomeDetails: [{ name: '給与', amount: 250000 }] },
    ],
    memos: 'メモ本文',
    allocations: { i1: { account_1: 30000 } },
  };
  const parsed = L.parse(JSON.stringify(legacy));
  assert.equal(parsed.ok, true);
  const { data, report } = L.convert(parsed.obj, store.get(), NOW);
  const p = data.payments;

  assert.equal(report.counts.linked, 1);
  assert.equal(report.counts.created, 1);
  const bankItem = data.monthly.items.find((x) => x.name === '架空銀行A');
  assert.equal(P.findAccount(p, bankItem.id).balance, 102500);
  const card = p.bills.find((x) => x.name === 'カードX');
  assert.equal(card.amount, 33000);
  assert.equal(card.dueDay, 27);
  assert.equal(card.accountId, bankItem.id);
  assert.equal(card.subItems[0].endMonth, '2030-01');
  const odd = p.bills.find((x) => x.name === '謎');
  assert.equal(odd.dueDay, 31);
  assert.equal(odd.category, 'variable');
  assert.equal(odd.accountId, null);
  assert.ok(p.bills.some((x) => x.name === '財布の支出' && x.amount === 20000));
  assert.equal(p.incomes.find((x) => x.name === '給与').targetId, bankItem.id);
  assert.equal(p.incomes.find((x) => x.name === '臨時').amount, null);
  assert.equal(p.specials.length, 1);
  assert.equal(p.history[0].catTotals.fixed, 30000);
  assert.deepEqual(p.allocation, { mode: 'manual', items: [{ incomeId: 'inc_i1', accountId: bankItem.id, amount: 30000 }] });
  assert.match(p.memo, /メモ本文/);
  assert.match(p.memo, /給与口座/);
  for (const word of ['abc', 'wallet_zz', '「9」', 'other', 'いつか']) {
    assert.ok(report.issues.some((t) => t.includes(word)), `報告に ${word} がない`);
  }
  assert.equal(store.prepare(data).ok, true);
  // 変換は元のデータを書き換えない
  assert.equal(store.get().payments.bills.length, 0);
});

test('旧形式ではないテキストは読み込まない', () => {
  assert.equal(L.parse('not json').ok, false);
  assert.equal(L.parse('[1,2]').ok, false);
  assert.equal(L.parse('{"foo":1}').ok, false);
  // 値が JSON の文字列になっている形にも対応
  assert.equal(L.parse(JSON.stringify({ accounts: JSON.stringify([{ id: 1, name: 'x' }]) })).obj.accounts.length, 1);
});

test('サンプル:読み込むと月替わりが動き、先月分が履歴に入る', () => {
  const d = store.prepare(sample.build(NOW)).data;
  assert.equal(d.payments.month, '2026-10');
  const res = P.rollover(d, NOW);
  assert.deepEqual(res, { month: '2026-10', to: YM });
  assert.equal(d.payments.history.length, 6);
  assert.equal(d.payments.history[5].month, '2026-10');
  const t = P.totals(d.payments, YM);
  assert.equal(sumCategories(t, 'total'), t.total);
  assert.equal(P.endedBills(d.payments, YM).length, 1); // ジムは先月で終了
});

test('未入力:請求額も内訳も空欄の支払いだけを「完全に未入力」とし、一部だけ入れた所は空欄を 0 として計算する', () => {
  const { d, p, a } = fixture();
  P.saveBill(p, { id: 'none', name: '架空カードN', amount: null, dueDay: 10, accountId: a, category: 'variable', subItems: [] });
  P.saveBill(p, { id: 'part', name: '架空カードP', amount: null, dueDay: 10, accountId: a, category: 'variable', subItems: [{ name: '入れた内訳', amount: 3000, category: 'fixed' }, { name: '空欄の内訳', amount: null, category: 'variable' }] });
  P.saveBill(p, { id: 'subs', name: '架空カードS', amount: null, dueDay: 10, accountId: a, category: 'variable', subItems: [{ name: '空欄', amount: null, category: 'fixed' }] });
  const bill = (id) => p.bills.find((b) => b.id === id);
  assert.equal(P.isUnentered(bill('none'), YM), true);
  assert.equal(P.isUnentered(bill('subs'), YM), true);
  assert.equal(P.isUnentered(bill('part'), YM), false);
  assert.equal(P.billTotal(bill('part'), YM), 3000); // 空欄の内訳は 0
  const w = P.warnings(d, YM);
  assert.deepEqual(w.missingAmount.map((b) => b.id).sort(), ['none', 'subs']);
  // 完全に未入力の支払いは、合計では 0 として扱う
  const t = P.totals(p, YM);
  assert.equal(t.byCategory.fixed.total >= 3000, true);
  P.toggleDone(p, 'bills', 'none');
  assert.deepEqual(P.warnings(d, YM).missingAmount.map((b) => b.id), ['subs']); // 済にしたものは出さない
});

test('引き落とし後の残りの状態:マイナスは不足、引き落としがあって 1 万円未満は残りわずか', () => {
  assert.equal(P.afterStatus(-1, 5000), 'short');
  assert.equal(P.afterStatus(0, 5000), 'tight');
  assert.equal(P.afterStatus(P.TIGHT_BALANCE - 1, 1), 'tight');
  assert.equal(P.afterStatus(P.TIGHT_BALANCE, 1), 'ok');
  // 引き落としが無い口座は、残りが少なくても「足りる」
  assert.equal(P.afterStatus(300, 0), 'ok');
  assert.equal(P.afterStatus(-300, 0), 'short');
  // 口座の行にも状態が入る
  const { d, p, a } = fixture();
  P.saveBill(p, { name: '支払いX', amount: 45000, dueDay: 27, accountId: a, category: 'fixed' }); // 残り 5,000 円
  const rows = P.accountRows(d, YM);
  for (const r of rows) assert.equal(r.status, P.afterStatus(r.after, r.withdraw));
  assert.equal(rows.find((r) => r.itemId === a).status, 'tight');
});

// ---- 入金済にしたら、優先振込先の現在残高に足す(架空の金額) ----

const bal = (p, id) => p.accounts.find((x) => x.itemId === id).balance;

test('入金済にすると優先振込先の現在残高に足し、外すと引き戻す。確保している資金は変わらない', () => {
  const { d, p, a } = fixture();
  P.saveIncome(p, { id: 'sal', name: '給与', amount: 200000, fixed: true, targetId: a });
  const secured = P.cashflow(p, YM).secured;
  const r = P.toggleIncome(p, 'sal', '2026-11-25');
  assert.equal(r.done, true);
  assert.deepEqual(r.added, { accountId: a, amount: 200000, before: 50000, after: 250000 });
  assert.equal(bal(p, a), 250000);
  assert.equal(p.accounts.find((x) => x.itemId === a).balanceDate, '2026-11-25');
  assert.deepEqual(p.incomes[0].credited, { accountId: a, amount: 200000, settled: false });
  assert.equal(P.cashflow(p, YM).secured, secured); // 入金予定から口座へ移っただけ
  assert.match(P.creditMessage(d, r), /架空銀行A」の現在残高に 200,000円を足しました\(50,000円 → 250,000円\)/);
  const back = P.toggleIncome(p, 'sal', '2026-11-25');
  assert.equal(back.done, false);
  assert.equal(back.removed.amount, 200000);
  assert.equal(bal(p, a), 50000);
  assert.equal('credited' in p.incomes[0], false);
});

test('入金済のあと口座の現在残高を手で直したら、外しても引き戻さない(手で入れた額を使う)', () => {
  const { d, p, a } = fixture();
  P.saveIncome(p, { id: 'sal', name: '給与', amount: 200000, fixed: true, targetId: a });
  P.toggleIncome(p, 'sal', '2026-11-25');
  P.setBalance(p, a, 248000, '2026-11-26'); // 通帳を見て直した
  assert.equal(p.incomes[0].credited.settled, true);
  const r = P.toggleIncome(p, 'sal', '2026-11-27');
  assert.equal(r.removed, null);
  assert.equal(r.kept.accountId, a);
  assert.equal(bal(p, a), 248000);
  assert.match(P.creditMessage(d, r), /手で直されているため、そのままにしました/);
  // もう一度入金済にすると、手で直した残高に足す(入金予定に戻っていた額を、また口座へ)
  P.toggleIncome(p, 'sal', '2026-11-27');
  assert.equal(bal(p, a), 448000);
});

test('同じ口座に 2 件足して 1 件外すと、その分だけ引き戻す', () => {
  const { p, a } = fixture();
  P.saveIncome(p, { id: 'i1', name: '入金1', amount: 30000, targetId: a });
  P.saveIncome(p, { id: 'i2', name: '入金2', amount: 20000, targetId: a });
  P.toggleIncome(p, 'i1', '2026-11-20');
  P.toggleIncome(p, 'i2', '2026-11-21');
  assert.equal(bal(p, a), 100000);
  P.toggleIncome(p, 'i1', '2026-11-22');
  assert.equal(bal(p, a), 70000);
});

test('優先振込先が無い・金額が未入力なら、入金済にしても残高は変えない', () => {
  const { d, p, a, b } = fixture();
  P.saveIncome(p, { id: 'free', name: '指定なし', amount: 10000, targetId: null });
  P.saveIncome(p, { id: 'blank', name: '未入力', amount: null, targetId: a });
  const r1 = P.toggleIncome(p, 'free', '2026-11-20');
  const r2 = P.toggleIncome(p, 'blank', '2026-11-20');
  assert.equal(r1.skipped, 'noTarget');
  assert.equal(r2.skipped, 'noAmount');
  assert.deepEqual([bal(p, a), bal(p, b)], [50000, 10000]);
  assert.match(P.creditMessage(d, r1), /優先振込先が無いため/);
  assert.equal(P.toggleIncome(p, 'none', '2026-11-20'), null);
});

test('入金済のまま金額・優先振込先を直すと、足した額も直す。編集の「済」でも足す', () => {
  const { p, a, b } = fixture();
  const rep = {};
  P.saveIncome(p, { id: 'sal', name: '給与', amount: 100000, targetId: a, done: true }, '2026-11-25', rep);
  assert.equal(rep.added.amount, 100000);
  assert.equal(bal(p, a), 150000);
  P.saveIncome(p, { id: 'sal', name: '給与', amount: 120000, targetId: a, done: true }, '2026-11-25');
  assert.equal(bal(p, a), 170000);
  P.saveIncome(p, { id: 'sal', name: '給与', amount: 120000, targetId: b, done: true }, '2026-11-25');
  assert.deepEqual([bal(p, a), bal(p, b)], [50000, 130000]);
  // 名前だけ直しても、残高は変わらない
  P.saveIncome(p, { id: 'sal', name: '給料', amount: 120000, targetId: b, done: true }, '2026-11-26');
  assert.equal(bal(p, b), 130000);
  // 編集で「済」を外すと引き戻す
  P.saveIncome(p, { id: 'sal', name: '給料', amount: 120000, targetId: b, done: false }, '2026-11-26');
  assert.equal(bal(p, b), 10000);
});

test('月替わりで入金済が外れても、口座の残高は引き戻さない。v12 のデータを開いても入金予定はそのまま', () => {
  const { d, p, a } = fixture();
  P.saveIncome(p, { id: 'sal', name: '給与', amount: 200000, fixed: true, targetId: a });
  P.toggleIncome(p, 'sal', '2026-11-25');
  P.rollover(d, new Date(2026, 11, 2));
  assert.equal(p.incomes[0].done, false);
  assert.equal('credited' in p.incomes[0], false);
  assert.equal(bal(p, a), 250000);

  const v12 = store.createEmpty(NOW);
  v12.schemaVersion = 12;
  v12.payments.incomes = [{ id: 'x', name: '入金', amount: 1000, fixed: true, targetId: null, done: true, memo: '' }];
  const res = store.prepare(JSON.parse(JSON.stringify(v12)));
  assert.equal(res.ok, true);
  assert.equal(res.data.schemaVersion, store.SCHEMA_VERSION);
  assert.deepEqual(res.data.payments.incomes, v12.payments.incomes);
});

test('給料日:より前の引き落とし日は来月の分。期日の注意を出さない', () => {
  const t = new Date(2026, 10, 20); // 2026-11-20
  const ym = '2026-11';
  const ds = (dueDay, today = t, payday = null, extra = {}, month = ym) => P.dueStatus({ dueDay, ...extra }, month, today, payday);
  // 給料日なし:いまと同じ
  assert.deepEqual(ds(10), { label: '10日・期日を過ぎています', state: 'past' });
  assert.deepEqual(ds(20), { label: '20日・今日', state: 'today' });
  assert.deepEqual(ds(22), { label: '22日・あと2日', state: 'soon' });
  assert.deepEqual(ds(27), { label: '27日', state: 'plain' });
  assert.deepEqual(ds(null), { label: '日付未定', state: 'unset' });
  assert.deepEqual(ds(10, t, null, { done: true }), { label: '10日', state: 'plain' });
  // 給料日 25 日:10 日は来月の分(済でも同じ)。25 日以降はいまと同じ
  assert.deepEqual(ds(10, t, 25), { label: '来月10日', state: 'next' });
  assert.deepEqual(ds(10, t, 25, { done: true }), { label: '来月10日', state: 'next' });
  assert.deepEqual(ds(27, t, 25), { label: '27日', state: 'plain' });
  assert.deepEqual(ds(27, new Date(2026, 10, 26), 25), { label: '27日・あと1日', state: 'soon' });
  assert.equal(ds(27, new Date(2026, 10, 28), 25).state, 'past');
  // 給料日が末日:31 日より前は全部来月の分
  assert.deepEqual(ds(30, t, 31), { label: '来月30日', state: 'next' });
  assert.deepEqual(ds(31, t, 31), { label: '末日', state: 'plain' });
  // 末日は、30 日までの月では 30 日のこと
  assert.deepEqual(ds(31, new Date(2026, 10, 30)), { label: '末日・今日', state: 'today' });
  // 管理している月が今月でない
  assert.deepEqual(ds(10, t, 25, {}, '2026-10'), { label: '来月10日', state: 'next' });
  assert.deepEqual(ds(27, t, 25, {}, '2026-10'), { label: '27日', state: 'plain' });
  // 給料日の設定
  const p = P.create(NOW);
  assert.equal(p.payday, null);
  assert.equal(P.setPayday(p, 25), true);
  assert.equal(p.payday, 25);
  for (const bad of [0, 32, '25', 2.5]) assert.equal(P.setPayday(p, bad), false);
  assert.equal(p.payday, 25);
  assert.equal(P.setPayday(p, null), true);
  assert.equal(p.payday, null);
  assert.equal(P.normalize({ ...P.create(NOW), payday: 25 }).payday, 25);
  assert.equal(P.normalize({ ...P.create(NOW), payday: 40 }).payday, null);
});

test('支払いの一覧:済は下、未済は上。それぞれの中は元の順', () => {
  const items = [{ id: 'a', done: true }, { id: 'b' }, { id: 'c', done: true }, { id: 'd' }];
  assert.deepEqual(P.doneLast(items).map((x) => x.id), ['b', 'd', 'a', 'c']);
  assert.deepEqual(items.map((x) => x.id), ['a', 'b', 'c', 'd']); // 元の配列は変えない
  items[1].done = true;
  assert.deepEqual(P.doneLast(items).map((x) => x.id), ['d', 'a', 'b', 'c']);
  items[0].done = false;
  assert.deepEqual(P.doneLast(items).map((x) => x.id), ['a', 'd', 'b', 'c']);
});

test('v17 のデータを開くと、給料日は空(いまと同じ)', () => {
  const v17 = store.createEmpty(NOW);
  v17.schemaVersion = 17;
  delete v17.payments.payday;
  const res = store.prepare(JSON.parse(JSON.stringify(v17)));
  assert.equal(res.ok, true);
  assert.ok(store.SCHEMA_VERSION >= 18);
  assert.equal(res.data.schemaVersion, store.SCHEMA_VERSION);
  assert.equal(res.data.payments.payday, null);
});
