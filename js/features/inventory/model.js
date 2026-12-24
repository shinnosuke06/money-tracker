/*
 * ポケカ在庫:データの形と計算・操作(画面には触らない)
 *
 * inventory = {
 *   items: [{
 *     id, name,                       // 商品名(重複しない。同じ名前にすると統合する)
 *     quantity,                       // 在庫の個数(整数)
 *     unitCost,                       // 購入単価(円。加重平均なので小数 2 桁まで持つ)
 *     priority,                       // 売却優先度 first / ifNeeded / keep(既定は first)
 *     prices: [{ id, date, price, store }],                 // 相場の記録(買取相場・買取店は任意)
 *     sales:  [{ id, date, quantity, price, costAtSale }],  // 売却の記録(costAtSale = 売った時点の購入単価)
 *     memo
 *   }],
 *   settings: {
 *     reflectItemId,                  // 月末記録の反映先の項目
 *     priceAliases,                   // 価格リストの名前の合わせ方 { 一覧の名前(priceKey)→ 商品の id。'' は入れない }
 *   }
 * }
 *
 * 評価額 = 個数 × 最新の相場(相場が無ければ購入単価)。金額は円の整数に丸める。
 * 売却を足す・直す・消すと、在庫の個数もそれに合わせて動く(個数がマイナスになる変更は止める)。
 */
(function (root) {
  'use strict';
  const MT = (root.MT = root.MT || {});
  const U = MT.util;
  const MM = MT.monthlyModel;

  const PRIORITIES = [
    { id: 'first', label: '最初に売る' },
    { id: 'ifNeeded', label: '足りなければ売る' },
    { id: 'keep', label: '売りたくない' },
  ];
  const NAME_MAX = 60;
  const ALIAS_MAX = 500;
  const MEMO_MAX = 1000;

  const label = (id) => (PRIORITIES.find((p) => p.id === id) || { label: id }).label;

  function create() {
    return { items: [], settings: { reflectItemId: null, priceAliases: {} } };
  }

  // ---- 値の点検 ----

  const text = (s, max = NAME_MAX) =>
    String(s == null ? '' : s)
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, max);
  const round2 = (v) => Math.round(v * 100) / 100;
  const intOr = (v, min, fallback) => (Number.isInteger(v) && v >= min && v < 1e9 ? v : fallback);
  const cost = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e12 ? round2(v) : 0);
  const id = (v, prefix) => (typeof v === 'string' && v ? v.slice(0, 64) : U.uid(prefix));
  const list = (arr) => (Array.isArray(arr) ? arr : []).filter((x) => x && typeof x === 'object');
  const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

  function cleanPrice(p) {
    return { id: id(p.id, 'prc'), date: p.date, price: p.price, store: text(p.store, 40) };
  }
  function cleanSale(s) {
    return { id: id(s.id, 'sale'), date: s.date, quantity: s.quantity, price: s.price, costAtSale: cost(s.costAtSale) };
  }

  function cleanItem(x) {
    return {
      id: id(x.id, 'inv'),
      name: text(x.name) || '商品',
      quantity: intOr(x.quantity, 0, 0),
      unitCost: cost(x.unitCost),
      priority: PRIORITIES.some((p) => p.id === x.priority) ? x.priority : 'first',
      prices: list(x.prices)
        .filter((p) => U.isDateStr(p.date) && Number.isInteger(p.price) && p.price >= 0 && U.isYenValue(p.price))
        .map(cleanPrice)
        .sort(byDate),
      sales: list(x.sales)
        .filter((s) => U.isDateStr(s.date) && Number.isInteger(s.quantity) && s.quantity > 0 && Number.isInteger(s.price) && s.price >= 0)
        .map(cleanSale)
        .sort(byDate),
      memo: String(x.memo == null ? '' : x.memo).slice(0, MEMO_MAX),
    };
  }

  /** 同じ名前の商品は 1 つにまとめる(読み込み時の点検) */
  function normalize(raw) {
    const inv = create();
    for (const x of list(raw.items).map(cleanItem)) {
      const same = inv.items.find((y) => y.name === x.name);
      if (same) mergeItems(same, x);
      else if (!inv.items.some((y) => y.id === x.id)) inv.items.push(x);
    }
    const s = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
    inv.settings.reflectItemId = typeof s.reflectItemId === 'string' && s.reflectItemId ? s.reflectItemId : null;
    const al = s.priceAliases && typeof s.priceAliases === 'object' && !Array.isArray(s.priceAliases) ? s.priceAliases : {};
    for (const [k, v] of Object.entries(al).slice(0, ALIAS_MAX)) {
      const key = priceKey(k);
      if (key && typeof v === 'string') inv.settings.priceAliases[key] = v.slice(0, 64);
    }
    return inv;
  }

  function finalize(d) {
    const inv = d.inventory;
    if (!inv) return;
    const al = inv.settings.priceAliases || (inv.settings.priceAliases = {});
    for (const [k, v] of Object.entries(al)) if (v && !find(inv, v)) delete al[k]; // 消した商品を指す合わせ方
    if (!d.monthly) return;
    if (inv.settings.reflectItemId && !MM.findItem(d.monthly, inv.settings.reflectItemId)) inv.settings.reflectItemId = null;
  }

  function hasContent(inv) {
    return !!inv && inv.items.length > 0;
  }

  function summarize(inv) {
    return [`ポケカ在庫:商品 ${inv.items.length}件`];
  }

  // ---- 計算 ----

  const find = (inv, iid) => inv.items.find((x) => x.id === iid) || null;
  const findByName = (inv, name) => inv.items.find((x) => x.name === text(name)) || null;

  /** 最新の相場(日付がいちばん新しいもの。同じ日なら後から記録したもの) */
  function latestPrice(item) {
    let best = null;
    for (const p of item.prices) if (!best || p.date >= best.date) best = p;
    return best;
  }

  /** 商品 1 件の評価 */
  function valuation(item) {
    const latest = latestPrice(item);
    const unit = latest ? latest.price : item.unitCost;
    const held = Math.round(item.quantity * item.unitCost); // 在庫の購入額
    const soldCost = item.sales.reduce((t, s) => t + Math.round(s.quantity * s.costAtSale), 0);
    const realized = item.sales.reduce((t, s) => t + Math.round(s.quantity * (s.price - s.costAtSale)), 0);
    return {
      latest,
      value: Math.round(item.quantity * unit),
      held,
      spent: held + soldCost, // この商品にかけたお金(在庫分 + 売った分)
      expected: latest ? Math.round((latest.price - item.unitCost) * item.quantity) : 0, // 予定利益
      realized, // 確定利益
      soldCount: item.sales.reduce((t, s) => t + s.quantity, 0),
    };
  }

  /** 集計:評価額・総支出・総予定利益・確定利益と、売却優先度別の評価額 */
  function summary(inv) {
    const rows = inv.items.map((item) => ({ item, ...valuation(item) }));
    const byPriority = new Map(PRIORITIES.map((p) => [p.id, { value: 0, count: 0, quantity: 0 }]));
    const t = { value: 0, held: 0, spent: 0, expected: 0, realized: 0, quantity: 0 };
    for (const r of rows) {
      for (const k of ['value', 'held', 'spent', 'expected', 'realized']) t[k] += r[k];
      t.quantity += r.item.quantity;
      const g = byPriority.get(r.item.priority);
      g.value += r.value;
      g.count++;
      g.quantity += r.item.quantity;
    }
    return { rows, ...t, byPriority };
  }

  // ---- 書き換え ----

  /** 仕入れを足す。同じ商品名があれば、加重平均で購入単価を出し直す */
  function addPurchase(inv, name, quantity, unitPrice) {
    const n = text(name);
    if (!n || !Number.isInteger(quantity) || quantity <= 0 || !(unitPrice >= 0)) return null;
    const item = findByName(inv, n);
    if (item) {
      const q = item.quantity + quantity;
      item.unitCost = round2((item.quantity * item.unitCost + quantity * unitPrice) / q);
      item.quantity = q;
      return { item, merged: true };
    }
    const created = cleanItem({ name: n, quantity, unitCost: unitPrice, priority: 'first' });
    inv.items.push(created);
    return { item: created, merged: false };
  }

  /** 加重平均のプレビュー */
  function previewPurchase(inv, name, quantity, unitPrice) {
    const item = findByName(inv, name);
    if (!item || !(quantity > 0)) return null;
    const q = item.quantity + quantity;
    return { before: { quantity: item.quantity, unitCost: item.unitCost }, after: { quantity: q, unitCost: round2((item.quantity * item.unitCost + quantity * unitPrice) / q) } };
  }

  /** +/− ボタン(個数の手直し。購入単価は変えない) */
  function adjustQuantity(inv, iid, delta) {
    const item = find(inv, iid);
    if (!item) return false;
    const q = item.quantity + delta;
    if (q < 0) return false;
    item.quantity = q;
    return true;
  }

  function updateItem(inv, iid, { quantity, unitCost, priority, memo }) {
    const item = find(inv, iid);
    if (!item) return;
    if (Number.isInteger(quantity) && quantity >= 0) item.quantity = quantity;
    if (unitCost >= 0) item.unitCost = round2(unitCost);
    if (PRIORITIES.some((p) => p.id === priority)) item.priority = priority;
    if (memo != null) item.memo = String(memo).slice(0, MEMO_MAX);
  }

  /** b を a にまとめる(個数・相場履歴・売却履歴・メモ。購入単価は個数で加重平均) */
  function mergeItems(a, b) {
    const q = a.quantity + b.quantity;
    if (q > 0) a.unitCost = round2((a.quantity * a.unitCost + b.quantity * b.unitCost) / q);
    else if (!a.unitCost) a.unitCost = b.unitCost;
    a.quantity = q;
    a.prices = a.prices.concat(b.prices).sort(byDate);
    a.sales = a.sales.concat(b.sales).sort(byDate);
    if (b.memo) a.memo = [a.memo, b.memo].filter(Boolean).join('\n').slice(0, MEMO_MAX);
    return a;
  }

  /** 同じ名前の商品が別にあるか(名前を変えると統合になるか) */
  function renameTarget(inv, iid, newName) {
    const n = text(newName);
    return inv.items.find((x) => x.id !== iid && x.name === n) || null;
  }

  /** 名前を変える。既にある名前なら、その商品に統合する */
  function rename(inv, iid, newName) {
    const item = find(inv, iid);
    const n = text(newName);
    if (!item || !n) return { ok: false };
    const target = renameTarget(inv, iid, n);
    if (!target) {
      item.name = n;
      return { ok: true, merged: false, id: item.id };
    }
    mergeItems(target, item);
    inv.items = inv.items.filter((x) => x !== item);
    return { ok: true, merged: true, id: target.id };
  }

  /** 商品の並べ替え */
  function reorderItems(inv, ids) {
    inv.items = U.reorderSubset(inv.items, ids);
  }

  function removeItem(inv, iid) {
    inv.items = inv.items.filter((x) => x.id !== iid);
  }

  function savePrice(inv, iid, { id: pid, date, price, store }) {
    const item = find(inv, iid);
    if (!item || !U.isDateStr(date) || !Number.isInteger(price) || price < 0) return false;
    const p = cleanPrice({ id: pid, date, price, store });
    const i = item.prices.findIndex((x) => x.id === p.id);
    if (i >= 0) item.prices[i] = p;
    else item.prices.push(p);
    item.prices.sort(byDate);
    return true;
  }

  function removePrice(inv, iid, pid) {
    const item = find(inv, iid);
    if (item) item.prices = item.prices.filter((p) => p.id !== pid);
  }

  /**
   * 売却を記録する(新規・修正)。在庫が足りなければ止める。
   * 新規は今の購入単価を costAtSale として残し、修正では元の costAtSale を引き継ぐ。
   * @returns {{ok: true} | {ok: false, error: string}}
   */
  function saveSale(inv, iid, { id: sid, date, quantity, price }) {
    const item = find(inv, iid);
    if (!item) return { ok: false, error: '商品が見つかりません' };
    if (!U.isDateStr(date)) return { ok: false, error: '日付を入れてください' };
    if (!Number.isInteger(quantity) || quantity <= 0) return { ok: false, error: '個数は 1 以上の整数で入れてください' };
    if (!Number.isInteger(price) || price < 0) return { ok: false, error: '売却単価を入れてください' };
    const old = sid ? item.sales.find((s) => s.id === sid) : null;
    const stock = item.quantity + (old ? old.quantity : 0);
    if (quantity > stock) return { ok: false, error: `在庫が足りません(売れるのは ${stock}個まで)` };
    item.quantity = stock - quantity;
    const sale = cleanSale({ id: sid, date, quantity, price, costAtSale: old ? old.costAtSale : item.unitCost });
    if (old) item.sales[item.sales.indexOf(old)] = sale;
    else item.sales.push(sale);
    item.sales.sort(byDate);
    return { ok: true };
  }

  /** 売却を消す(個数は戻る) */
  function removeSale(inv, iid, sid) {
    const item = find(inv, iid);
    const s = item && item.sales.find((x) => x.id === sid);
    if (!s) return false;
    item.quantity += s.quantity;
    item.sales = item.sales.filter((x) => x !== s);
    return true;
  }

  // ---- 月末記録への反映 ----

  function reflectPlan(d, ym) {
    const inv = d.inventory;
    const itemId = inv.settings.reflectItemId;
    const it = itemId ? MM.findItem(d.monthly, itemId) : null;
    const s = summary(inv);
    return { itemId: it ? it.id : null, name: it ? it.name : null, from: it ? MM.getValue(d.monthly, ym, it.id) : null, to: s.value };
  }

  function reflectToMonthly(d, ym, today) {
    const plan = reflectPlan(d, ym);
    if (!plan.itemId) return false;
    if (!d.monthly.records[ym]) MM.addMonth(d.monthly, ym, { copy: true });
    MM.setValue(d.monthly, ym, plan.itemId, plan.to, today);
    return true;
  }

  // ---- 価格リストの貼り付け(買取店の買取額一覧の文字) ----

  /** 名前をそろえる:全角半角・大文字小文字・空白の違いを無くす */
  function priceKey(name) {
    return String(name == null ? '' : name)
      .normalize('NFKC')
      .toLowerCase()
      .replace(/\s+/g, '')
      .slice(0, NAME_MAX);
  }

  // 行の形(全角は NFKC で半角にしてから読む)
  //   「商品名:1,234円」「商品名 1,234円(+50円)」「商品名 ¥1,234」「商品名1,234円」
  const NUM = '(\\d{1,3}(?:,\\d{3})+|\\d+)';
  const PRICE = `(?:¥\\s*${NUM}(?:\\s*円)?|${NUM}\\s*円)`;
  const PRICE_ROWS = [
    new RegExp(`^(.+?)(?:\\s*[:=]\\s*|\\s+)${PRICE}`), // 名前と価格のあいだに「:」か空白
    new RegExp(`^(.*[^\\d\\s,])${PRICE}`), // あいだに何も無い(名前の終わりが数字でないとき)
  ];
  const UNLISTED_ROW = /^(.+?)\s*[:=]?\s*掲載なし/;
  const NAME_HEAD = /^[・*■□●○◆◇▶>\-]+\s*/; // 行の頭の印
  const NAME_TAIL = /[\s:=.…・\-→>|/]+$/; // 名前の後ろの記号
  const LIST_DATE = /(\d{4})\s*[/年.-]\s*(\d{1,2})\s*[/月.-]\s*(\d{1,2})/;

  /**
   * 一覧の文字を読む。前回比(かっこの中)は使わない。日付が無ければ today。
   * @returns {{store: string, date: string, rows: Array<{name: string, price: number}>, unlisted: number}}
   */
  function parsePriceList(textIn, today) {
    const lines = String(textIn == null ? '' : textIn)
      .normalize('NFKC')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    let store = '';
    let date = '';
    let unlisted = 0;
    const rows = [];
    for (const l of lines) {
      if (UNLISTED_ROW.test(l)) {
        unlisted++;
        continue;
      }
      const m = PRICE_ROWS.map((re) => l.match(re)).find(Boolean);
      if (m) {
        const price = Number((m[2] || m[3]).replace(/,/g, ''));
        const name = text(m[1]).replace(NAME_HEAD, '').replace(NAME_TAIL, '');
        if (name && U.isYenValue(price)) rows.push({ name, price });
        continue;
      }
      const d = l.match(LIST_DATE);
      if (d) {
        const ds = `${d[1]}-${d[2].padStart(2, '0')}-${d[3].padStart(2, '0')}`;
        if (!date && U.isDateStr(ds)) date = ds;
      } else if (!store && /買取/.test(l)) store = storeName(l);
    }
    return { store, date: date || today, rows, unlisted };
  }

  /** 2 文字ずつの重なりの度合い(0〜1) */
  function pairDice(x, y) {
    const pairs = (t) => {
      const set = new Set();
      for (let i = 0; i < t.length - 1; i++) set.add(t.slice(i, i + 2));
      return set;
    };
    const px = pairs(x);
    const py = pairs(y);
    if (!px.size || !py.size) return 0;
    let hit = 0;
    for (const p of px) if (py.has(p)) hit++;
    return (2 * hit) / (px.size + py.size);
  }

  /** 見出しの行から買取店の名前:「買取」より前の「◯◯店」まで。「店」が無ければ後ろの「カードBOX」などを除く */
  function storeName(line) {
    let st = line.replace(/\s*買取.*$/, '');
    const shop = st.match(/^(.*?店)(?=\s|$)/);
    if (shop) st = shop[1];
    else st = st.replace(/(?:\s+\S*(?:カード|ポケカ|box|ボックス)\S*)+$/i, '');
    return text(st, 40);
  }

  /**
   * 名前の似ている度合い(0〜1)。
   * - どちらかがもう片方を含む(3 文字以上)→ 0.9(「◯◯」と「◯◯ デラックス」など。別の商品かもしれないので確認)
   * - 片方に文字が足されているだけ(同じ始まりと終わりが 3 文字以上)→ 0.8
   * - ほかは、同じ始まりと終わりを除いた「違うところ」どうしの 2 文字ずつの重なり
   *   (「◯◯A」と「◯◯Z」のように違うところが別の文字なら、別の商品として 0)
   */
  function similarity(a, b) {
    const x = priceKey(a);
    const y = priceKey(b);
    if (!x || !y) return 0;
    if (x === y) return 1;
    if (x.length >= 3 && y.length >= 3 && (x.includes(y) || y.includes(x))) return 0.9;
    let i = 0;
    while (i < x.length && i < y.length && x[i] === y[i]) i++;
    let j = 0;
    while (j < x.length - i && j < y.length - i && x[x.length - 1 - j] === y[y.length - 1 - j]) j++;
    const rx = x.slice(i, x.length - j);
    const ry = y.slice(i, y.length - j);
    if (!rx || !ry) return i + j >= 3 ? 0.8 : 0;
    return pairDice(rx, ry);
  }
  const SIMILAR = 0.5;

  /**
   * 一覧の行と在庫の商品を照らし合わせる。
   * auto = 入れる(名前が同じ / 覚えた合わせ方)、skip = 入れないと覚えた、check = 似ているだけ(確認)、none = 在庫に無い
   */
  function matchPriceList(inv, rows) {
    const al = inv.settings.priceAliases || {};
    return rows.map((r) => {
      const k = priceKey(r.name);
      const base = { name: r.name, price: r.price, itemId: null, why: null, cands: [] };
      if (Object.prototype.hasOwnProperty.call(al, k)) {
        if (al[k] === '') return { ...base, kind: 'skip', why: 'alias' };
        if (find(inv, al[k])) return { ...base, kind: 'auto', itemId: al[k], why: 'alias' };
      }
      const same = inv.items.find((x) => priceKey(x.name) === k);
      if (same) return { ...base, kind: 'auto', itemId: same.id, why: 'same' };
      const cands = inv.items
        .map((x) => ({ id: x.id, s: similarity(x.name, r.name) }))
        .filter((c) => c.s >= SIMILAR)
        .sort((a, b) => b.s - a.s)
        .map((c) => c.id);
      return { ...base, kind: cands.length ? 'check' : 'none', cands };
    });
  }

  /**
   * 相場をまとめて入れる。同じ商品・同じ日・同じ買取店の相場は置き換える。
   * 行の remember が文字列なら、その名前の合わせ方を覚える(商品の id、'' は入れない)。
   * @returns {number} 入れた数
   */
  function applyPriceList(inv, { store, date, rows }) {
    if (!U.isDateStr(date)) return 0;
    const st = text(store, 40);
    const al = inv.settings.priceAliases || (inv.settings.priceAliases = {});
    let n = 0;
    for (const r of rows) {
      const k = priceKey(r.name);
      if (k && typeof r.remember === 'string' && (r.remember === '' || find(inv, r.remember))) {
        if (Object.keys(al).length < ALIAS_MAX || k in al) al[k] = r.remember;
      }
      const item = r.itemId ? find(inv, r.itemId) : null;
      if (!item || !Number.isInteger(r.price) || r.price < 0 || !U.isYenValue(r.price)) continue;
      const old = item.prices.find((p) => p.date === date && p.store === st);
      if (savePrice(inv, item.id, { id: old ? old.id : undefined, date, price: r.price, store: st })) n++;
    }
    return n;
  }

  function removePriceAlias(inv, key) {
    const al = inv.settings.priceAliases || {};
    if (!Object.prototype.hasOwnProperty.call(al, key)) return false;
    delete al[key];
    return true;
  }

  // ---- v3 → v4 ----
  // 在庫(inventory)と副業(sidejob)の区画は、読み込み時の点検(normalize)で空の状態から作られる。

  if (MT.store) {
    MT.store.defineSection('inventory', { create, normalize, finalize, hasContent, summarize });
    MT.store.addMigration(3, (d) => {
      d.schemaVersion = 4;
      return d;
    });
    // v19 → v20:価格リストの名前の合わせ方(settings.priceAliases)を追加
    MT.store.addMigration(19, (d) => {
      if (d.inventory && typeof d.inventory === 'object') {
        d.inventory.settings = d.inventory.settings && typeof d.inventory.settings === 'object' ? d.inventory.settings : {};
        d.inventory.settings.priceAliases = {};
      }
      d.schemaVersion = 20;
      return d;
    });
  }

  MT.inventoryModel = {
    reorderItems,
    PRIORITIES,
    NAME_MAX,
    label,
    create,
    normalize,
    finalize,
    cleanItem,
    find,
    findByName,
    latestPrice,
    valuation,
    summary,
    addPurchase,
    previewPurchase,
    adjustQuantity,
    updateItem,
    renameTarget,
    rename,
    removeItem,
    savePrice,
    removePrice,
    saveSale,
    removeSale,
    reflectPlan,
    reflectToMonthly,
    priceKey,
    parsePriceList,
    similarity,
    matchPriceList,
    applyPriceList,
    removePriceAlias,
  };
})(typeof window !== 'undefined' ? window : globalThis);
