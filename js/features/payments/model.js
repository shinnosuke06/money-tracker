/*
 * 支払い管理:データの形と計算・操作(画面には触らない)
 *
 * payments = {
 *   month: "YYYY-MM",        // いま管理している月。月が変わると締めて履歴に保存する
 *   accounts: [{ itemId, kind: "bank"|"cash", balance, balanceDate }],
 *       // 口座 = 月末記録の項目(monthly.items)。名前は項目のものを使う(二重入力しない)
 *       // balance は「現在残高」(円の整数 or null)。月末記録へは反映ボタンで写す
 *   bills: [{ id, name, amount, dueDay, accountId, category, endMonth, memo, done,
 *             subItems: [{ id, name, amount, category, endMonth, memo }] }],
 *       // 支払い・ローン。amount=請求額(null は未入力)、dueDay=引き落とし日(1〜31)
 *       // category: loan / fixed / variable / investment、endMonth を過ぎると非表示
 *   billOrder: "due"|"manual", // 支払いの並び。due=引き落とし日順(自動)、manual=bills の配列の順(並べ替えで決めた順)
 *   payday: 1〜31 | null,     // 給料日(31=末日)。これより前の引き落とし日の支払いは、来月の分として表示する
 *   incomes: [{ id, name, amount, fixed, targetId, done, memo, credited }],   // 入金予定。targetId=優先振込先。配列の順が表示順
 *       // credited:入金済にしたときに、優先振込先の現在残高へ足した記録 { accountId, amount, settled }(足していなければ無し)
 *       //   入金済を外すと、足した額を引き戻す。ただし、そのあと口座の現在残高を手で直していたら(settled)そのまま
 *   specials: [{ id, name, amount, month, accountId, done, memo }], // 特別支出(支払月 month)
 *   allocation: { mode: "auto"|"manual", items: [{ incomeId, accountId, amount } | { fromId, accountId, amount }] },
 *       // 振り分け。auto のときは毎回計算し直す。手で直すと manual になる
 *       // incomeId の行は入金予定から、fromId の行は口座(足りている口座の余り)から accountId の口座へ
 *   history: [{ month, income, payment, balance, catTotals, details, incomeDetails }],
 *       // income と balance は null(未入力)のことがある(Excel のカード推移から作った月など)
 *   cardCheck: { cardIds, defaultCardId, places, records, statements, known },
 *       // カードを使った記録と、カードの明細の確認(js/features/payments/cards-model.js)
 *   notice: { type: "rollover", month } | null,   // 月替わりの案内
 *   memo: ""
 * }
 *
 * 合計の整合:カテゴリ別・未済・口座ごとの引き落としは、すべて lines()(明細行の一覧)から計算する。
 */
(function (root) {
  'use strict';
  const MT = (root.MT = root.MT || {});
  const U = MT.util;
  const MM = MT.monthlyModel;

  const CATEGORIES = [
    { id: 'loan', label: 'ローン' },
    { id: 'fixed', label: '固定費' },
    { id: 'variable', label: '変動費' },
    { id: 'investment', label: '投資' },
  ];
  const SPECIAL = { id: 'special', label: '特別支出' };
  const TOTAL_CATEGORIES = [...CATEGORIES, SPECIAL]; // 合計表の行
  const CAT_IDS = new Set(CATEGORIES.map((c) => c.id));
  const KINDS = [
    { id: 'bank', label: '銀行口座' },
    { id: 'cash', label: '手元現金' },
  ];

  const NAME_MAX = 40;
  const MEMO_MAX = 1000;
  const ALLOCATION_UNIT = 1000; // 不足額はこの単位で切り上げ
  const SAVING_UNIT = 100; // 月あたり積立額はこの単位で切り上げ
  const TIGHT_BALANCE = 10000; // 引き落とし後の残りがこれ未満なら「残りわずか」

  function categoryLabel(id) {
    const c = TOTAL_CATEGORIES.find((x) => x.id === id);
    return c ? c.label : id;
  }

  function create(now = new Date()) {
    return {
      month: U.currentYM(now),
      accounts: [],
      bills: [],
      billOrder: 'due',
      payday: null,
      incomes: [],
      specials: [],
      allocation: { mode: 'auto', items: [] },
      history: [],
      cardCheck: MT.cardCheck ? MT.cardCheck.create() : { cardIds: [], defaultCardId: null, places: [], records: [], statements: [], known: [] },
      notice: null,
      memo: '',
    };
  }

  // ---- 値の点検 ----

  const cleanText = (s, max = NAME_MAX) =>
    String(s == null ? '' : s)
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, max);
  const cleanMemo = (s) => String(s == null ? '' : s).slice(0, MEMO_MAX);
  const cleanAmount = (v) => (U.isYenValue(v) ? v : null);
  const cleanDay = (v) => (Number.isInteger(v) && v >= 1 && v <= 31 ? v : null);
  const cleanYM = (v) => (U.isYM(v) ? v : null);
  const cleanCategory = (c) => (CAT_IDS.has(c) ? c : 'variable');
  const cleanId = (v, prefix) => (typeof v === 'string' && v ? v.slice(0, 64) : U.uid(prefix));
  const sum = (arr, f) => arr.reduce((s, x) => s + (f(x) || 0), 0);

  function cleanSub(s) {
    return {
      id: cleanId(s && s.id, 'sub'),
      name: cleanText(s && s.name) || '内訳',
      amount: cleanAmount(s && s.amount),
      category: cleanCategory(s && s.category),
      endMonth: cleanYM(s && s.endMonth),
      memo: cleanMemo(s && s.memo),
    };
  }

  function cleanBill(b) {
    return {
      id: cleanId(b.id, 'bill'),
      name: cleanText(b.name) || '支払い',
      amount: cleanAmount(b.amount),
      dueDay: cleanDay(b.dueDay),
      accountId: typeof b.accountId === 'string' && b.accountId ? b.accountId : null,
      category: cleanCategory(b.category),
      endMonth: cleanYM(b.endMonth),
      memo: cleanMemo(b.memo),
      done: b.done === true,
      subItems: (Array.isArray(b.subItems) ? b.subItems : []).filter(Boolean).map(cleanSub),
    };
  }

  function cleanCredit(c) {
    if (!c || typeof c !== 'object' || typeof c.accountId !== 'string' || !c.accountId || !U.isYenValue(c.amount) || c.amount <= 0) return null;
    return { accountId: c.accountId, amount: c.amount, settled: c.settled === true };
  }

  function cleanIncome(i) {
    const done = i.done === true;
    const out = {
      id: cleanId(i.id, 'inc'),
      name: cleanText(i.name) || '入金',
      amount: cleanAmount(i.amount),
      fixed: i.fixed !== false,
      targetId: typeof i.targetId === 'string' && i.targetId ? i.targetId : null,
      done,
      memo: cleanMemo(i.memo),
    };
    const credited = done ? cleanCredit(i.credited) : null;
    if (credited) out.credited = credited; // 足した記録があるときだけ持つ
    return out;
  }

  function cleanSpecial(s) {
    return {
      id: cleanId(s.id, 'sp'),
      name: cleanText(s.name) || '特別支出',
      amount: cleanAmount(s.amount),
      month: cleanYM(s.month) || U.currentYM(),
      accountId: typeof s.accountId === 'string' && s.accountId ? s.accountId : null,
      done: s.done === true,
      memo: cleanMemo(s.memo),
    };
  }

  function cleanHistory(h) {
    const catTotals = {};
    const ct = h.catTotals && typeof h.catTotals === 'object' ? h.catTotals : {};
    for (const c of TOTAL_CATEGORIES) catTotals[c.id] = cleanAmount(ct[c.id]) || 0;
    const items = (arr, withCat) =>
      (Array.isArray(arr) ? arr : [])
        .filter((x) => x && typeof x === 'object')
        .map((x) => {
          const o = { name: cleanText(x.name) || '—', amount: cleanAmount(x.amount) || 0 };
          if (withCat) o.category = TOTAL_CATEGORIES.some((c) => c.id === x.category) ? x.category : 'variable';
          return o;
        });
    return {
      month: h.month,
      income: cleanAmount(h.income),
      payment: cleanAmount(h.payment) || 0,
      balance: cleanAmount(h.balance),
      catTotals,
      details: items(h.details, true),
      incomeDetails: items(h.incomeDetails, false),
    };
  }

  function uniqueById(list) {
    const seen = new Set();
    return list.filter((x) => (seen.has(x.id) ? false : (seen.add(x.id), true)));
  }

  function normalize(raw) {
    const p = create();
    if (U.isYM(raw.month)) p.month = raw.month;
    const seenAcc = new Set();
    for (const a of Array.isArray(raw.accounts) ? raw.accounts : []) {
      if (!a || typeof a.itemId !== 'string' || seenAcc.has(a.itemId)) continue;
      seenAcc.add(a.itemId);
      p.accounts.push({
        itemId: a.itemId,
        kind: a.kind === 'cash' ? 'cash' : 'bank',
        balance: cleanAmount(a.balance),
        balanceDate: U.isDateStr(a.balanceDate) ? a.balanceDate : null,
      });
    }
    const list = (arr) => (Array.isArray(arr) ? arr : []).filter((x) => x && typeof x === 'object');
    p.bills = uniqueById(list(raw.bills).map(cleanBill));
    p.billOrder = raw.billOrder === 'manual' ? 'manual' : 'due';
    p.payday = validPayday(raw.payday) ? raw.payday : null;
    p.incomes = uniqueById(list(raw.incomes).map(cleanIncome));
    p.specials = uniqueById(list(raw.specials).map(cleanSpecial));
    const alloc = raw.allocation && typeof raw.allocation === 'object' ? raw.allocation : {};
    p.allocation = {
      mode: alloc.mode === 'manual' ? 'manual' : 'auto',
      items: list(alloc.items)
        .filter((x) => typeof x.accountId === 'string' && U.isYenValue(x.amount) && x.amount > 0)
        .map((x) =>
          typeof x.fromId === 'string' && x.fromId
            ? { fromId: x.fromId, accountId: x.accountId, amount: x.amount }
            : typeof x.incomeId === 'string'
              ? { incomeId: x.incomeId, accountId: x.accountId, amount: x.amount }
              : null
        )
        .filter((x) => x && x.fromId !== x.accountId),
    };
    const hist = new Map();
    for (const h of list(raw.history)) if (U.isYM(h.month)) hist.set(h.month, cleanHistory(h));
    p.history = [...hist.values()].sort((a, b) => (a.month < b.month ? -1 : 1));
    p.notice = raw.notice && raw.notice.type === 'rollover' && U.isYM(raw.notice.month) ? { type: 'rollover', month: raw.notice.month } : null;
    p.memo = cleanMemo(raw.memo);
    if (MT.cardCheck) p.cardCheck = MT.cardCheck.normalize(raw.cardCheck);
    return p;
  }

  /** 月末記録の項目がなくなった口座や、外れた口座への参照を取り除く */
  function finalize(d) {
    const p = d.payments;
    if (!p || !d.monthly) return;
    const itemIds = new Set(d.monthly.items.map((it) => it.id));
    p.accounts = p.accounts.filter((a) => itemIds.has(a.itemId));
    const accIds = new Set(p.accounts.map((a) => a.itemId));
    for (const b of p.bills) if (b.accountId && !accIds.has(b.accountId)) b.accountId = null;
    for (const i of p.incomes) if (i.targetId && !accIds.has(i.targetId)) i.targetId = null;
    for (const s of p.specials) if (s.accountId && !accIds.has(s.accountId)) s.accountId = null;
    const incIds = new Set(p.incomes.map((i) => i.id));
    p.allocation.items = p.allocation.items.filter((x) => accIds.has(x.accountId) && (x.fromId ? accIds.has(x.fromId) && x.fromId !== x.accountId : incIds.has(x.incomeId)));
  }

  function hasContent(p) {
    return !!p && (p.bills.length > 0 || p.incomes.length > 0 || p.specials.length > 0 || p.history.length > 0);
  }

  function summarize(p) {
    return [`支払い管理:支払い ${p.bills.length}件・入金予定 ${p.incomes.length}件・特別支出 ${p.specials.length}件・履歴 ${p.history.length}か月分`];
  }

  // ---- 読み出し ----

  const isActive = (endMonth, ym) => !endMonth || endMonth >= ym;

  function findAccount(p, itemId) {
    return p.accounts.find((a) => a.itemId === itemId) || null;
  }

  /** 口座の名前(月末記録の項目名) */
  function accountName(d, itemId) {
    const it = d.monthly.items.find((x) => x.id === itemId);
    return it ? it.name : '(口座なし)';
  }

  /** 表示する支払い(終了月を過ぎたものは除く)。並びは billOrder に従う */
  function activeBills(p, ym) {
    const list = p.bills.filter((b) => isActive(b.endMonth, ym));
    return p.billOrder === 'manual' ? list : list.sort(byDueDay);
  }

  function endedBills(p, ym) {
    return p.bills.filter((b) => !isActive(b.endMonth, ym));
  }

  function byDueDay(a, b) {
    const x = a.dueDay == null ? 99 : a.dueDay;
    const y = b.dueDay == null ? 99 : b.dueDay;
    return x - y;
  }

  // ---- 給料日と引き落とし日 ----

  const validPayday = (v) => Number.isInteger(v) && v >= 1 && v <= 31;

  /** 給料日を決める(1〜31。31 は末日)。null で「なし」 */
  function setPayday(p, day) {
    if (day !== null && !validPayday(day)) return false;
    p.payday = day;
    return true;
  }

  /**
   * 引き落とし日の表示。給料日より前の日は、来月の分(その月の分は前の月の給料で確保済み)として、期日の注意を出さない。
   * 給料日以降の日は、管理している月が今月で未済なら、残りの日数で「今日」「あと◯日」「期日を過ぎています」を足す。
   * 末日(31)は、その月の最後の日として数える
   * @returns {{ label: string, state: 'unset'|'next'|'past'|'today'|'soon'|'plain' }}
   */
  function dueStatus(b, ym, today = new Date(), payday = null) {
    if (!b.dueDay) return { label: '日付未定', state: 'unset' };
    const day = b.dueDay === 31 ? '末日' : `${b.dueDay}日`;
    if (validPayday(payday) && b.dueDay < payday) return { label: `来月${day}`, state: 'next' };
    if (b.done || ym !== U.currentYM(today)) return { label: day, state: 'plain' };
    const diff = Math.min(b.dueDay, U.daysInMonth(ym)) - today.getDate();
    if (diff < 0) return { label: `${day}・期日を過ぎています`, state: 'past' };
    if (diff === 0) return { label: `${day}・今日`, state: 'today' };
    if (diff <= 3) return { label: `${day}・あと${diff}日`, state: 'soon' };
    return { label: day, state: 'plain' };
  }

  /** 未済を上、済を下に(それぞれの中は元の順)。新しい配列を返す */
  function doneLast(items) {
    return [...items.filter((x) => !x.done), ...items.filter((x) => x.done)];
  }

  function activeSubs(bill, ym) {
    return bill.subItems.filter((s) => isActive(s.endMonth, ym));
  }

  function subTotal(bill, ym) {
    return sum(activeSubs(bill, ym), (s) => s.amount);
  }

  /** 支払い 1 件の金額。請求額が未入力なら内訳の合計 */
  function billTotal(bill, ym) {
    return bill.amount !== null ? bill.amount : subTotal(bill, ym);
  }

  /**
   * 完全に未入力の支払いか:請求額が空欄で、内訳にも金額が 1 つも入っていない。
   * (一部だけ入れた支払いは、空欄を 0 として計算する)
   */
  function isUnentered(bill, ym) {
    return bill.amount === null && activeSubs(bill, ym).every((s) => s.amount === null);
  }

  /** 内訳の合計が請求額を超えているか */
  function isOverSub(bill, ym) {
    return bill.amount !== null && subTotal(bill, ym) > bill.amount;
  }

  function specialsFor(p, ym) {
    return p.specials.filter((s) => s.month === ym);
  }

  /**
   * その月のお金の明細行。合計はすべてここから計算する。
   * 内訳はそれぞれのカテゴリ、請求額の残り(請求額 − 内訳合計)は支払いのカテゴリに入る。
   * @returns {{source: 'bill'|'special', id, subId, name, category, amount, done, accountId}[]}
   */
  function lines(p, ym) {
    const out = [];
    for (const b of activeBills(p, ym)) {
      const subs = activeSubs(b, ym);
      let subSum = 0;
      for (const s of subs) {
        const amount = s.amount || 0;
        subSum += amount;
        out.push({ source: 'bill', id: b.id, subId: s.id, name: `${b.name}/${s.name}`, category: s.category, amount, done: b.done, accountId: b.accountId });
      }
      if (b.amount !== null && (b.amount - subSum !== 0 || !subs.length)) {
        out.push({ source: 'bill', id: b.id, subId: null, name: b.name, category: b.category, amount: b.amount - subSum, done: b.done, accountId: b.accountId });
      }
    }
    for (const s of specialsFor(p, ym)) {
      out.push({ source: 'special', id: s.id, subId: null, name: s.name, category: SPECIAL.id, amount: s.amount || 0, done: s.done, accountId: s.accountId });
    }
    return out;
  }

  /** カテゴリ別の合計と未済(すべて lines() から) */
  function totals(p, ym) {
    const byCategory = {};
    for (const c of TOTAL_CATEGORIES) byCategory[c.id] = { total: 0, unpaid: 0 };
    let total = 0;
    let unpaid = 0;
    for (const l of lines(p, ym)) {
      const cat = byCategory[l.category];
      cat.total += l.amount;
      total += l.amount;
      if (!l.done) {
        cat.unpaid += l.amount;
        unpaid += l.amount;
      }
    }
    return { byCategory, total, unpaid, paid: total - unpaid };
  }

  /** 口座ごとの引き落とし(未済・全部)。口座が未設定の分は unassigned */
  function withdrawals(p, ym) {
    const map = new Map(p.accounts.map((a) => [a.itemId, { unpaid: 0, all: 0 }]));
    const unassigned = { unpaid: 0, all: 0, count: 0 };
    for (const l of lines(p, ym)) {
      const w = map.get(l.accountId);
      const target = w || unassigned;
      target.all += l.amount;
      if (!l.done) target.unpaid += l.amount;
      if (!w && !l.done && l.amount !== 0) unassigned.count++;
    }
    return { map, unassigned };
  }

  function pendingIncomes(p) {
    return p.incomes.filter((i) => !i.done && i.amount !== null && i.amount > 0);
  }

  // ---- 自動振り分け ----

  /** 引き落としに対して足りない額(1,000 円単位で切り上げ) */
  function needs(p, ym) {
    const wd = withdrawals(p, ym).map;
    const need = new Map();
    for (const a of p.accounts) {
      const w = wd.get(a.itemId);
      need.set(a.itemId, U.roundUp(Math.max(0, w.unpaid - (a.balance || 0)), ALLOCATION_UNIT));
    }
    return need;
  }

  /**
   * 足りている口座から回せる額。余り = 現在残高 − 引き落とし(未済)。
   * 回すのは 1,000 円単位で、1,000 円以下の端数は元の口座に残す(30,500 → 30,000、30,000 → 29,000、1,000 以下 → 0)
   */
  function spareOf(p, ym) {
    const wd = withdrawals(p, ym).map;
    const spare = new Map();
    for (const a of p.accounts) {
      const rest = (a.balance || 0) - wd.get(a.itemId).unpaid;
      spare.set(a.itemId, rest > ALLOCATION_UNIT ? U.roundUp(rest, ALLOCATION_UNIT) - ALLOCATION_UNIT : 0);
    }
    return spare;
  }

  /**
   * 自動の提案。
   * ① 優先振込先のある入金 → その口座の不足(お金がそこに入るため)
   * ② 足りている口座の余り → 足りない口座(いまある残高なので先に使う。回せる額の多い口座から)
   * ③ 入金(優先振込先のあるものが先)→ 足りない口座。優先振込先のある入金の残りは、その口座に入る
   */
  function autoPlan(p, ym) {
    const need = needs(p, ym);
    const spare = spareOf(p, ym);
    const items = [];
    const add = (src, accountId, amount) => {
      if (amount <= 0) return;
      const ex = items.find((x) => x.accountId === accountId && (src.fromId ? x.fromId === src.fromId : x.incomeId === src.incomeId));
      if (ex) ex.amount += amount;
      else items.push({ ...src, accountId, amount });
    };
    const sources = pendingIncomes(p);
    const hasTarget = (i) => i.targetId && need.has(i.targetId);
    const ordered = [...sources.filter(hasTarget), ...sources.filter((i) => !hasTarget(i))];
    const rest = new Map(sources.map((i) => [i.id, i.amount]));
    const giveIncome = (inc, accountId, want) => {
      const amount = Math.min(rest.get(inc.id), want);
      if (amount <= 0) return;
      add({ incomeId: inc.id }, accountId, amount);
      rest.set(inc.id, rest.get(inc.id) - amount);
      need.set(accountId, Math.max(0, need.get(accountId) - amount));
    };
    // ①
    for (const inc of ordered) if (hasTarget(inc)) giveIncome(inc, inc.targetId, need.get(inc.targetId));
    // ②
    for (const a of p.accounts) {
      while (need.get(a.itemId) > 0) {
        let from = null;
        for (const s of p.accounts) if (s.itemId !== a.itemId && spare.get(s.itemId) > 0 && (!from || spare.get(s.itemId) > spare.get(from))) from = s.itemId;
        if (!from) break;
        const amount = Math.min(spare.get(from), need.get(a.itemId));
        add({ fromId: from }, a.itemId, amount);
        spare.set(from, spare.get(from) - amount);
        need.set(a.itemId, need.get(a.itemId) - amount);
      }
    }
    // ③
    for (const inc of ordered) {
      for (const a of p.accounts) if (need.get(a.itemId) > 0) giveIncome(inc, a.itemId, need.get(a.itemId));
      if (hasTarget(inc) && rest.get(inc.id) > 0) giveIncome(inc, inc.targetId, rest.get(inc.id));
    }
    return items;
  }

  /** いま使う振り分け(自動なら計算、手動なら保存した内容) */
  function currentPlan(p, ym) {
    if (p.allocation.mode !== 'manual') return autoPlan(p, ym);
    const pending = new Set(pendingIncomes(p).map((i) => i.id));
    const accIds = new Set(p.accounts.map((a) => a.itemId));
    return p.allocation.items.filter((x) => accIds.has(x.accountId) && x.amount > 0 && (x.fromId ? accIds.has(x.fromId) && x.fromId !== x.accountId : pending.has(x.incomeId)));
  }

  /** 振り分けの集計(口座ごと・入金ごと・余り・超過・振り分け後の不足) */
  function planSummary(p, ym) {
    const items = currentPlan(p, ym);
    const byAccount = new Map(p.accounts.map((a) => [a.itemId, 0])); // 入る額(入金と口座から)
    const outByAccount = new Map(p.accounts.map((a) => [a.itemId, 0])); // ほかの口座へ出す額
    const byIncome = new Map();
    for (const x of items) {
      byAccount.set(x.accountId, (byAccount.get(x.accountId) || 0) + x.amount);
      if (x.fromId) outByAccount.set(x.fromId, (outByAccount.get(x.fromId) || 0) + x.amount);
      else byIncome.set(x.incomeId, (byIncome.get(x.incomeId) || 0) + x.amount);
    }
    const unassigned = [];
    const over = [];
    for (const inc of pendingIncomes(p)) {
      const used = byIncome.get(inc.id) || 0;
      if (used < inc.amount) unassigned.push({ income: inc, rest: inc.amount - used });
      if (used > inc.amount) over.push({ income: inc, over: used - inc.amount });
    }
    return { mode: p.allocation.mode, items, byAccount, outByAccount, byIncome, unassigned, over, need: needs(p, ym) };
  }

  // ---- 口座・キャッシュフロー ----

  /** 口座ごとの表示行:現在残高、入金予定、引き落とし(未済)、引落後予想 */
  /**
   * 引き落とし後の残りの状態(画面の色分けに使う)
   *  short:マイナス(不足)/ tight:引き落としがあり、残りが TIGHT_BALANCE 未満 / ok:足りる
   */
  function afterStatus(after, withdraw) {
    if (after < 0) return 'short';
    if (withdraw > 0 && after < TIGHT_BALANCE) return 'tight';
    return 'ok';
  }

  function accountRows(d, ym) {
    const p = d.payments;
    const wd = withdrawals(p, ym).map;
    const plan = planSummary(p, ym);
    return p.accounts.map((a) => {
      const w = wd.get(a.itemId);
      const incoming = plan.byAccount.get(a.itemId) || 0;
      const outgoing = plan.outByAccount.get(a.itemId) || 0;
      const balance = a.balance || 0;
      return {
        itemId: a.itemId,
        name: accountName(d, a.itemId),
        kind: a.kind,
        balance: a.balance,
        balanceDate: a.balanceDate,
        incoming,
        outgoing,
        withdraw: w.unpaid,
        withdrawAll: w.all,
        after: balance + incoming - outgoing - w.unpaid,
        status: afterStatus(balance + incoming - outgoing - w.unpaid, w.unpaid),
        need: plan.need.get(a.itemId) || 0,
      };
    });
  }

  /** 今月のキャッシュフロー */
  function cashflow(p, ym) {
    const balances = sum(p.accounts, (a) => a.balance);
    const pendingIncome = sum(pendingIncomes(p), (i) => i.amount);
    const t = totals(p, ym);
    const secured = balances + pendingIncome;
    return { balances, pendingIncome, secured, remaining: t.unpaid, net: secured - t.unpaid, totals: t };
  }

  // ---- 特別支出 ----

  function specialGroups(p, ym) {
    const sorted = [...p.specials].sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
    return {
      current: sorted.filter((s) => s.month === ym),
      upcoming: sorted.filter((s) => s.month > ym),
      past: sorted.filter((s) => s.month < ym).reverse(),
    };
  }

  /** 月あたりの必要積立額:今後の(未済の)特別支出 ÷ 支払月までの月数(100 円単位で切り上げ) */
  function savingPlan(p, ym) {
    const rows = specialGroups(p, ym)
      .upcoming.filter((s) => !s.done && s.amount)
      .map((s) => {
        const months = U.ymDiff(s.month, ym);
        return { special: s, months, perMonth: U.roundUp(Math.ceil(s.amount / months), SAVING_UNIT) };
      });
    return { rows, total: sum(rows, (r) => r.perMonth) };
  }

  // ---- 注意すること ----

  function warnings(d, ym) {
    const p = d.payments;
    const bills = activeBills(p, ym);
    const rows = accountRows(d, ym);
    const plan = planSummary(p, ym);
    return {
      missingAmount: bills.filter((b) => isUnentered(b, ym) && !b.done),
      missingSpecial: specialsFor(p, ym).filter((s) => s.amount === null && !s.done),
      missingBalance: rows.filter((r) => r.balance === null),
      overSub: bills.filter((b) => isOverSub(b, ym)),
      noAccount: bills.filter((b) => !b.done && !b.accountId && billTotal(b, ym) !== 0),
      shortAccounts: rows.filter((r) => r.after < 0),
      missingIncome: p.incomes.filter((i) => !i.done && i.amount === null),
      overAllocated: plan.over,
      pastSpecials: specialGroups(p, ym).past.filter((s) => !s.done),
    };
  }

  // ---- 書き換え(store.update の中で呼ぶ) ----

  /** 口座として使う(月末記録の最新の値を、現在残高の初期値にする) */
  function linkAccount(d, itemId, kind = 'bank') {
    const p = d.payments;
    if (findAccount(p, itemId) || !MM.findItem(d.monthly, itemId)) return false;
    let balance = null;
    for (const ym of MM.months(d.monthly).reverse()) {
      const v = MM.getValue(d.monthly, ym, itemId);
      if (v !== null) {
        balance = v;
        break;
      }
    }
    p.accounts.push({ itemId, kind: kind === 'cash' ? 'cash' : 'bank', balance, balanceDate: null });
    return true;
  }

  /** 口座から外す(月末記録の項目は残る)。この口座を指していた支払い・入金は「口座なし」になる */
  function unlinkAccount(d, itemId) {
    d.payments.accounts = d.payments.accounts.filter((a) => a.itemId !== itemId);
    finalize(d);
  }

  /** 新しい口座を作る:月末記録に項目を足してから、口座としてつなぐ */
  function createAccount(d, categoryId, name, kind) {
    const it = MM.addItem(d.monthly, categoryId, name);
    linkAccount(d, it.id, kind);
    return it;
  }

  function moveAccount(p, itemId, dir) {
    const i = p.accounts.findIndex((a) => a.itemId === itemId);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= p.accounts.length) return false;
    [p.accounts[i], p.accounts[j]] = [p.accounts[j], p.accounts[i]];
    return true;
  }

  function setAccountKind(p, itemId, kind) {
    const a = findAccount(p, itemId);
    if (a) a.kind = kind === 'cash' ? 'cash' : 'bank';
  }

  /**
   * 現在残高を手で直す。この口座に入金済で足した額は「手で直したあと」(settled)にする
   * (あとで入金済を外しても、手で入れた残高から引き戻さない)
   */
  function setBalance(p, itemId, value, today) {
    const a = findAccount(p, itemId);
    if (!a) return;
    a.balance = cleanAmount(value);
    a.balanceDate = today;
    for (const i of p.incomes) if (i.credited && i.credited.accountId === itemId) i.credited.settled = true;
  }

  /**
   * 入金済にしたら、優先振込先の現在残高に入金額を足す。入金済を外したら、足した額を引き戻す。
   * 入金済のまま金額や優先振込先を直したら、足した額も直す。
   * ただし、足したあとに口座の現在残高を手で直していたら(settled)、残高はそのまま(手で入れた額を正とする)。
   * @param prev 変更前の入金(新しく作るときは null) / next 変更後(cleanIncome 済み。credited をここで決める)
   * @returns {{added, removed, kept, skipped}} 画面のお知らせ用
   *   added / removed:{ accountId, amount, before, after } / kept:引き戻さなかった記録 / skipped:'noTarget'|'noAccount'|'noAmount'|'tooLarge'
   */
  function creditIncome(p, prev, next, today) {
    const old = prev && prev.done && prev.credited ? prev.credited : null;
    const res = { added: null, removed: null, kept: null, skipped: null };
    delete next.credited;
    if (next.done && old && (old.settled || (old.accountId === next.targetId && old.amount === next.amount))) {
      next.credited = { ...old }; // 変わらない(または手で直したあと)
      return res;
    }
    if (old) {
      const a = findAccount(p, old.accountId);
      if (old.settled || !a || a.balance === null) res.kept = { ...old };
      else {
        const before = a.balance;
        a.balance = cleanAmount(before - old.amount) ?? before;
        a.balanceDate = today;
        res.removed = { accountId: a.itemId, amount: old.amount, before, after: a.balance };
      }
    }
    if (next.done) {
      const a = next.targetId ? findAccount(p, next.targetId) : null;
      if (!next.targetId) res.skipped = 'noTarget';
      else if (!a) res.skipped = 'noAccount';
      else if (!(next.amount > 0)) res.skipped = 'noAmount';
      else {
        const before = a.balance || 0;
        const after = cleanAmount(before + next.amount);
        if (after === null) res.skipped = 'tooLarge';
        else {
          a.balance = after;
          a.balanceDate = today;
          next.credited = { accountId: a.itemId, amount: next.amount, settled: false };
          res.added = { accountId: a.itemId, amount: next.amount, before: a.balance - next.amount, after };
        }
      }
    }
    return res;
  }

  function upsert(list, item) {
    const i = list.findIndex((x) => x.id === item.id);
    if (i >= 0) list[i] = item;
    else list.push(item);
    return item.id;
  }

  function saveBill(p, draft) {
    const bill = cleanBill(draft);
    // 自分で並べた順のときは、新しい支払いを引き落とし日の位置に入れる(日付順のときは表示で並ぶ)
    if (p.billOrder === 'manual' && !p.bills.some((x) => x.id === bill.id)) {
      const day = (b) => (b.dueDay == null ? 99 : b.dueDay);
      const at = p.bills.findIndex((x) => day(x) > day(bill));
      if (at >= 0) {
        p.bills.splice(at, 0, bill);
        return bill.id;
      }
    }
    return upsert(p.bills, bill);
  }

  /**
   * 支払いの並べ替え。ids は表示している支払いの新しい順番(終了した支払いの位置は変えない)。
   * preset が "due" なら引き落とし日順(自動)に戻す
   */
  function reorderBills(p, ids, preset = null) {
    if (preset === 'due') {
      p.billOrder = 'due';
      p.bills = [...p.bills].sort(byDueDay);
      return;
    }
    p.bills = U.reorderSubset(p.bills, ids);
    p.billOrder = 'manual';
  }

  /** 入金予定の並べ替え(振り分けの自動の提案は、この順に入金を使う) */
  function reorderIncomes(p, ids) {
    p.incomes = U.reorderSubset(p.incomes, ids);
  }
  /** 入金済の切り替えで、口座の現在残高にしたことの説明(画面のお知らせ用。何もしていなければ '') */
  function creditMessage(d, r) {
    if (!r) return '';
    const yen = (v) => `${U.yen(v)}円`;
    const name = (id) => accountName(d, id);
    const parts = [];
    if (r.removed) parts.push(`「${name(r.removed.accountId)}」の現在残高から ${yen(r.removed.amount)}を引き戻しました(${yen(r.removed.before)} → ${yen(r.removed.after)})`);
    if (r.kept) parts.push(`「${name(r.kept.accountId)}」の現在残高は手で直されているため、そのままにしました`);
    if (r.added) parts.push(`「${name(r.added.accountId)}」の現在残高に ${yen(r.added.amount)}を足しました(${yen(r.added.before)} → ${yen(r.added.after)})`);
    const skip = { noTarget: '優先振込先が無いため、口座の残高は変えていません', noAccount: '優先振込先の口座が見つからないため、残高は変えていません', noAmount: '金額が未入力のため、口座の残高は変えていません', tooLarge: '金額が大きすぎるため、口座の残高は変えていません' };
    if (r.skipped) parts.push(skip[r.skipped]);
    return parts.join('。');
  }

  /** 入金予定を保存する(入金済の切り替え・金額の変更は、優先振込先の現在残高にも反映。report に結果を入れる) */
  function saveIncome(p, draft, today = U.todayStr(), report = null) {
    const next = cleanIncome(draft);
    const prev = p.incomes.find((x) => x.id === next.id) || null;
    const res = creditIncome(p, prev, next, today);
    if (report) Object.assign(report, res);
    return upsert(p.incomes, next);
  }

  /** 入金のチェック(入金済にする・外す)。優先振込先の現在残高にも反映する */
  function toggleIncome(p, id, today = U.todayStr()) {
    const prev = p.incomes.find((x) => x.id === id);
    if (!prev) return null;
    const next = { ...prev, done: !prev.done };
    const res = creditIncome(p, prev, next, today);
    delete prev.credited;
    Object.assign(prev, next);
    return { done: prev.done, ...res };
  }
  function saveSpecial(p, draft) {
    return upsert(p.specials, cleanSpecial(draft));
  }

  function removeById(p, key, id) {
    p[key] = p[key].filter((x) => x.id !== id);
    if (key === 'incomes') p.allocation.items = p.allocation.items.filter((x) => x.incomeId !== id);
  }

  function toggleDone(p, key, id) {
    const x = p[key].find((v) => v.id === id);
    if (x) x.done = !x.done;
    return x ? x.done : false;
  }

  /** 振り分けを手で直す(自動のときは、いまの提案を写してから手動にする)。0 か null で削除 */
  function setAllocation(p, ym, incomeId, accountId, amount) {
    if (p.allocation.mode !== 'manual') {
      p.allocation = { mode: 'manual', items: autoPlan(p, ym).map((x) => ({ ...x })) };
    }
    const items = p.allocation.items.filter((x) => !(x.incomeId === incomeId && x.accountId === accountId));
    if (U.isYenValue(amount) && amount > 0) items.push({ incomeId, accountId, amount });
    p.allocation.items = items;
  }

  /** 口座から口座への振り分けを手で直す(自動のときは、いまの提案を写してから手動にする)。0 か null で削除 */
  function setTransfer(p, ym, fromId, accountId, amount) {
    if (!findAccount(p, fromId) || !findAccount(p, accountId) || fromId === accountId) return false;
    if (p.allocation.mode !== 'manual') {
      p.allocation = { mode: 'manual', items: autoPlan(p, ym).map((x) => ({ ...x })) };
    }
    const items = p.allocation.items.filter((x) => !(x.fromId === fromId && x.accountId === accountId));
    if (U.isYenValue(amount) && amount > 0) items.push({ fromId, accountId, amount });
    p.allocation.items = items;
    return true;
  }

  /**
   * 口座から口座へ「移動した」:出す側の現在残高から引き、入れる側に足す(未入力は 0 として)。
   * 手動のときは、その振り分けの行を消す(自動のときは計算し直しで消える)
   */
  function markTransferDone(p, ym, fromId, accountId, amount, today) {
    const from = findAccount(p, fromId);
    const to = findAccount(p, accountId);
    if (!from || !to || fromId === accountId || !U.isYenValue(amount) || amount <= 0) return null;
    const res = { from: { before: from.balance || 0 }, to: { before: to.balance || 0 } };
    setBalance(p, fromId, res.from.before - amount, today);
    setBalance(p, accountId, res.to.before + amount, today);
    res.from.after = from.balance;
    res.to.after = to.balance;
    if (p.allocation.mode === 'manual') p.allocation.items = p.allocation.items.filter((x) => !(x.fromId === fromId && x.accountId === accountId));
    return res;
  }

  function resetAllocation(p) {
    p.allocation = { mode: 'auto', items: [] };
  }

  /** 月末記録の該当月に、口座の現在残高を写す(月が無ければ作る) */
  function reflectPreview(d, ym) {
    return d.payments.accounts
      .filter((a) => a.balance !== null && MM.findItem(d.monthly, a.itemId))
      .map((a) => ({ itemId: a.itemId, name: accountName(d, a.itemId), from: MM.getValue(d.monthly, ym, a.itemId), to: a.balance }));
  }

  function reflectToMonthly(d, ym, today) {
    const rows = reflectPreview(d, ym);
    if (!d.monthly.records[ym]) MM.addMonth(d.monthly, ym, { copy: true });
    for (const r of rows) MM.setValue(d.monthly, ym, r.itemId, r.to, today);
    if (d.payments.notice && d.payments.notice.month === ym) d.payments.notice = null;
    return rows.length;
  }

  // ---- 月替わり ----

  /** その月の状態を履歴の形にする */
  function snapshot(p, ym) {
    const t = totals(p, ym);
    const catTotals = {};
    for (const c of TOTAL_CATEGORIES) catTotals[c.id] = t.byCategory[c.id].total;
    const details = activeBills(p, ym)
      .map((b) => ({ name: b.name, amount: billTotal(b, ym), category: b.category }))
      .concat(specialsFor(p, ym).map((s) => ({ name: s.name, amount: s.amount || 0, category: SPECIAL.id })));
    const incomeDetails = p.incomes.map((i) => ({ name: i.name, amount: i.amount || 0 }));
    return {
      month: ym,
      income: sum(incomeDetails, (x) => x.amount),
      payment: t.total,
      balance: sum(p.accounts, (a) => a.balance),
      catTotals,
      details,
      incomeDetails,
    };
  }

  /**
   * 月が変わっていたら締める:前月の状態を履歴に保存し、「済」を外し、変動の金額を空にする。
   * @returns {{month: string, to: string} | null} 締めた月(締めなかったら null)
   */
  function rollover(d, now = new Date()) {
    const p = d.payments;
    const cur = U.currentYM(now);
    if (!U.isYM(p.month)) {
      p.month = cur;
      return null;
    }
    if (p.month >= cur) return null;
    const ym = p.month;
    const entry = snapshot(p, ym);
    p.history = p.history.filter((h) => h.month !== ym).concat(entry).sort((a, b) => (a.month < b.month ? -1 : 1));
    for (const b of p.bills) {
      b.done = false;
      if (b.category === 'variable') b.amount = null;
      for (const s of b.subItems) if (s.category === 'variable') s.amount = null;
    }
    for (const i of p.incomes) {
      i.done = false;
      delete i.credited; // 先月に足した額は口座に入ったまま(残高は変えない)
      if (!i.fixed) i.amount = null;
    }
    p.allocation = { mode: 'auto', items: [] };
    p.notice = { type: 'rollover', month: ym };
    p.month = cur;
    return { month: ym, to: cur };
  }

  function deleteHistory(p, month) {
    p.history = p.history.filter((h) => h.month !== month);
  }

  // ---- v1 → v2:段階1のデータに支払い管理を足す ----

  /** 段階1の「現金(銀行口座)」区分の項目を、口座として最初からつないでおく */
  function initialFromMonthly(monthly, now = new Date()) {
    const p = create(now);
    if (!monthly || !Array.isArray(monthly.items)) return p;
    const records = monthly.records && typeof monthly.records === 'object' ? monthly.records : {};
    const months = Object.keys(records).filter(U.isYM).sort().reverse();
    for (const it of monthly.items) {
      if (!it || typeof it.id !== 'string' || it.categoryId !== 'cat_cash') continue;
      let balance = null;
      for (const ym of months) {
        const v = records[ym] && records[ym].values ? records[ym].values[it.id] : undefined;
        if (U.isYenValue(v)) {
          balance = v;
          break;
        }
      }
      const kind = /現金|財布|手元/.test(String(it.name || '')) ? 'cash' : 'bank';
      p.accounts.push({ itemId: it.id, kind, balance, balanceDate: null });
    }
    return p;
  }

  if (MT.store) {
    MT.store.defineSection('payments', { create, normalize, finalize, hasContent, summarize });
    MT.store.addMigration(1, (d) => {
      d.payments = initialFromMonthly(d.monthly);
      d.schemaVersion = 2;
      return d;
    });
    // v6 → v7:支払いの並び(billOrder)を追加。これまでどおり引き落とし日順で始める
    MT.store.addMigration(6, (d) => {
      if (d.payments && typeof d.payments === 'object') d.payments.billOrder = 'due';
      d.schemaVersion = 7;
      return d;
    });
    // v12 → v13:入金済にしたとき、優先振込先の現在残高へ足した記録(incomes[].credited)を持てるようにした。
    // 足すものは無い(古い版のアプリが記録を消さないよう、版だけ上げる)
    MT.store.addMigration(12, (d) => {
      d.schemaVersion = 13;
      return d;
    });
    // v15 → v16:カードを使った記録と、カードの明細の確認(payments.cardCheck)。足すものは読み込み時に空で入る
    MT.store.addMigration(15, (d) => {
      d.schemaVersion = 16;
      return d;
    });
    // v16 → v17:毎月の支払いの覚えに、使う月の範囲(from・until)を足す。いまある覚えは空(全部の月に使う)
    MT.store.addMigration(16, (d) => {
      const c = d.payments && d.payments.cardCheck;
      if (c && Array.isArray(c.known)) for (const k of c.known) if (k && typeof k === 'object') Object.assign(k, { from: null, until: null });
      d.schemaVersion = 17;
      return d;
    });
    // v17 → v18:支払いに給料日(payday)を足す。空なら、いまと同じ表示
    MT.store.addMigration(17, (d) => {
      if (d.payments && typeof d.payments === 'object') d.payments.payday = null;
      d.schemaVersion = 18;
      return d;
    });
    // v20 → v21:振り分けに、口座から口座への行({ fromId, accountId, amount })が入るようになる。いまある行はそのまま
    MT.store.addMigration(20, (d) => {
      d.schemaVersion = 21;
      return d;
    });
  }

  MT.paymentsModel = {
    setPayday,
    dueStatus,
    doneLast,
    CATEGORIES,
    SPECIAL,
    TOTAL_CATEGORIES,
    KINDS,
    NAME_MAX,
    MEMO_MAX,
    ALLOCATION_UNIT,
    SAVING_UNIT,
    TIGHT_BALANCE,
    afterStatus,
    categoryLabel,
    create,
    normalize,
    finalize,
    cleanBill,
    cleanIncome,
    cleanSpecial,
    cleanHistory,
    findAccount,
    accountName,
    activeBills,
    endedBills,
    activeSubs,
    subTotal,
    billTotal,
    isUnentered,
    isOverSub,
    specialsFor,
    lines,
    totals,
    withdrawals,
    pendingIncomes,
    needs,
    spareOf,
    autoPlan,
    currentPlan,
    planSummary,
    accountRows,
    cashflow,
    specialGroups,
    savingPlan,
    warnings,
    linkAccount,
    unlinkAccount,
    createAccount,
    moveAccount,
    setAccountKind,
    setBalance,
    saveBill,
    reorderBills,
    reorderIncomes,
    saveIncome,
    saveSpecial,
    removeById,
    toggleDone,
    toggleIncome,
    creditMessage,
    setAllocation,
    setTransfer,
    markTransferDone,
    resetAllocation,
    reflectPreview,
    reflectToMonthly,
    snapshot,
    rollover,
    deleteHistory,
    initialFromMonthly,
  };
})(typeof window !== 'undefined' ? window : globalThis);
