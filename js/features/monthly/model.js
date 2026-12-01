/*
 * 月末記録:データの形と計算・操作(画面には触らない)
 *
 * monthly = {
 *   categories: [{ id, name }],                       // 区分。配列の順番がそのまま表示順
 *   items:      [{ id, categoryId, name, lastUpdated, reference, group }], // 項目。区分内の表示順は配列の順番
 *               // reference = true は「参考行」(含み益など)。記録はするが、小計・総資産には含めない
 *               // sumOf = [項目 id] が空でなければ「合計の行」(参考行だけ)。選んだ参考行の合計を、保存のたびに計算して values に入れる
 *               // group は「まとめ」の名前(証券会社など。'' はまとめなし)。同じ区分で同じまとめの項目は
 *               // 並びの中で続けて置き、表ではまとめの見出し(小計)の下に内訳として出す
 *   records: {
 *     "YYYY-MM": {
 *       values:    { [itemId]: 円の整数 },
 *       confirmed: { [itemId]: "YYYY-MM-DD" },  // 入力・確認した日。無い値は「前月からのコピー(未確認)」
 *       memo: ""
 *     }
 *   }
 * }
 */
(function (root) {
  'use strict';
  const MT = (root.MT = root.MT || {});
  const U = MT.util;

  const NAME_MAX = 40;
  const MEMO_MAX = 1000;

  const DEFAULT_CATEGORIES = [
    { id: 'cat_cash', name: '現金(銀行口座)' },
    { id: 'cat_invest', name: '投資(証券口座など)' },
    { id: 'cat_deposit', name: '預かり金' },
  ];

  function create() {
    return {
      categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
      items: [],
      records: {},
    };
  }

  function createRecord() {
    return { values: {}, confirmed: {}, memo: '' };
  }

  function cleanName(s) {
    return String(s == null ? '' : s)
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, NAME_MAX);
  }

  // ---- 読み出し・計算 ----

  /** 記録がある年月(古い順) */
  function months(m) {
    return Object.keys(m.records).filter(U.isYM).sort();
  }

  function latestMonth(m) {
    const list = months(m);
    return list.length ? list[list.length - 1] : null;
  }

  /** ym より前で、いちばん近い記録の年月 */
  function prevRecordKey(m, ym) {
    let prev = null;
    for (const k of months(m)) {
      if (k < ym) prev = k;
      else break;
    }
    return prev;
  }

  /** ym より後で、いちばん近い記録の年月 */
  function nextRecordKey(m, ym) {
    return months(m).find((k) => k > ym) || null;
  }

  function findItem(m, id) {
    return m.items.find((it) => it.id === id) || null;
  }

  function findCategory(m, id) {
    return m.categories.find((c) => c.id === id) || null;
  }

  /** 区分ごとにまとめた表示順 [{ category, items }] */
  function groups(m) {
    return m.categories.map((c) => ({ category: c, items: m.items.filter((it) => it.categoryId === c.id) }));
  }

  // ---- まとめ(証券会社など)----

  const groupOf = (it) => (it && typeof it.group === 'string' ? it.group : '');

  /**
   * 項目の並びを、まとめごとのかたまりにする。まとめは最初に出てくる位置に集める。
   * @returns {{group: string, items: object[]}[]} group が '' のかたまりは項目 1 つ
   */
  function blocks(items) {
    const out = [];
    const byName = new Map();
    for (const it of items) {
      const g = groupOf(it);
      if (!g) {
        out.push({ group: '', items: [it] });
        continue;
      }
      if (!byName.has(g)) {
        const b = { group: g, items: [] };
        byName.set(g, b);
        out.push(b);
      }
      byName.get(g).items.push(it);
    }
    return out;
  }

  /** 区分の中の並びを list の順に置き換える(ほかの区分の項目の位置は変えない) */
  function reorderCategory(m, categoryId, list) {
    let k = 0;
    m.items = m.items.map((it) => (it.categoryId === categoryId ? list[k++] : it));
  }

  /** 同じ区分で同じまとめの項目が続けて並ぶように整える(まとめは最初に出てくる位置へ) */
  function tidyOrder(m) {
    for (const c of m.categories) {
      const list = m.items.filter((it) => it.categoryId === c.id);
      reorderCategory(m, c.id, blocks(list).flatMap((b) => b.items));
    }
  }

  /** 区分の中にあるまとめの名前(並び順) */
  function groupNames(m, categoryId) {
    const names = [];
    for (const it of m.items) {
      const g = groupOf(it);
      if (g && (!categoryId || it.categoryId === categoryId) && !names.includes(g)) names.push(g);
    }
    return names;
  }

  /** まとめの小計(参考行は含めない) */
  function groupTotal(m, ym, categoryId, group) {
    return sumItems(
      m,
      ym,
      m.items.filter((it) => it.categoryId === categoryId && groupOf(it) === group && isCounted(it))
    );
  }

  /**
   * 表で内訳として出す短い名前。まとめ「証券A」の「証券A(国内株式)」→「国内株式」。
   * 括弧の前がまとめの名前の一部(「証券(預かり)」)でも括弧の中を出す。当てはまらなければ名前のまま。
   */
  function itemLabel(it) {
    const g = groupOf(it);
    const name = it.name;
    if (!g) return name;
    const paren = /^(.+?)\s*[(（](.+)[)）]\s*$/.exec(name);
    if (paren) {
      const base = paren[1].trim();
      if (g.startsWith(base) || base.startsWith(g)) return paren[2].trim() || name;
    }
    if (name.startsWith(g)) {
      const rest = name.slice(g.length).replace(/^[\s・:：/／\-ー]+/, '').trim();
      if (rest) return rest;
    }
    return name;
  }

  /** 表示順に並べた全項目 */
  function orderedItems(m) {
    return groups(m).flatMap((g) => g.items);
  }

  const isCounted = (it) => !it.reference;

  /** 小計・総資産に含める項目(参考行を除く) */
  function countedItems(m) {
    return orderedItems(m).filter(isCounted);
  }

  /** 参考行(小計・総資産に含めない項目) */
  function referenceItems(m) {
    return orderedItems(m).filter((it) => !isCounted(it));
  }

  /** 表と入力の順番:含める項目(区分順)→ 参考行 */
  function displayItems(m) {
    return [...countedItems(m), ...referenceItems(m)];
  }

  function nextItemId(m, itemId) {
    const list = displayItems(m);
    const i = list.findIndex((it) => it.id === itemId);
    if (i < 0) return null;
    // 合計の行は手で入れないので飛ばす
    const next = list.slice(i + 1).find((it) => !isSumItem(it));
    return next ? next.id : null;
  }

  function getValue(m, ym, itemId) {
    const r = m.records[ym];
    if (!r) return null;
    const v = r.values[itemId];
    return Number.isInteger(v) ? v : null;
  }

  function isConfirmed(m, ym, itemId) {
    const it = findItem(m, itemId);
    if (it && isSumItem(it)) return true; // 合計の行は、元の行から計算するので「未確認」にしない
    const r = m.records[ym];
    return !!(r && r.confirmed[itemId]);
  }

  /** 前月からコピーしたまま、まだ確認していない値か */
  function isCarried(m, ym, itemId) {
    return getValue(m, ym, itemId) !== null && !isConfirmed(m, ym, itemId);
  }

  function sumItems(m, ym, items) {
    let total = 0;
    for (const it of items) total += getValue(m, ym, it.id) || 0;
    return total;
  }

  /** 区分の小計(参考行は含めない) */
  function categoryTotal(m, ym, categoryId) {
    return sumItems(
      m,
      ym,
      m.items.filter((it) => it.categoryId === categoryId && isCounted(it))
    );
  }

  /** 総資産 = 区分に属する項目の合計(参考行は含めない) */
  function monthTotal(m, ym) {
    return sumItems(m, ym, countedItems(m));
  }

  /** 直前の記録との差。最初の月は null */
  function monthDiff(m, ym) {
    const prev = prevRecordKey(m, ym);
    if (!prev) return null;
    const prevTotal = monthTotal(m, prev);
    const total = monthTotal(m, ym);
    return { prev, prevTotal, total, diff: total - prevTotal };
  }

  /** その月の入力状況(参考行は数えない) */
  function monthStatus(m, ym) {
    const st = { confirmed: 0, carried: 0, empty: 0, total: 0 };
    for (const it of countedItems(m)) {
      st.total++;
      if (getValue(m, ym, it.id) === null) st.empty++;
      else if (isConfirmed(m, ym, it.id)) st.confirmed++;
      else st.carried++;
    }
    return st;
  }

  /** 最新の月で、まだ入力・確認していない項目の id */
  function staleItemIds(m) {
    const latest = latestMonth(m);
    const ids = new Set();
    for (const it of m.items) {
      if (!latest || !isConfirmed(m, latest, it.id) || getValue(m, latest, it.id) === null) ids.add(it.id);
    }
    return ids;
  }

  /** 新しく月を作るときの初期候補:先月 → 今月 → 途中の抜け → 今月 */
  function suggestNewMonth(m, now = new Date()) {
    const cur = U.currentYM(now);
    const prev = U.ymAdd(cur, -1);
    if (!m.records[prev]) return prev;
    if (!m.records[cur]) return cur;
    const first = months(m)[0];
    for (let ym = U.ymAdd(prev, -1); first && ym > first; ym = U.ymAdd(ym, -1)) {
      if (!m.records[ym]) return ym;
    }
    return cur;
  }

  /** グラフ用:区分ごとの系列 */
  function seriesByCategory(m, monthList) {
    return m.categories.map((c) => ({
      key: c.id,
      label: c.name,
      values: monthList.map((ym) => categoryTotal(m, ym, c.id)),
    }));
  }

  /** グラフ用:項目ごとの系列(表示順。参考行は積み上げに入れない) */
  function seriesByItem(m, monthList) {
    return countedItems(m).map((it) => ({
      key: it.id,
      label: it.name,
      values: monthList.map((ym) => getValue(m, ym, it.id) || 0),
    }));
  }

  // ---- 書き換え(store.update の中で呼ぶ) ----

  /**
   * 月を追加する。copy が true なら、近い記録(前の月、無ければ後の月)の値を
   * 「未確認」の状態で写す。
   */
  function addMonth(m, ym, { copy = true } = {}) {
    if (!U.isYM(ym)) throw new Error('年月の形式が正しくありません: ' + ym);
    if (m.records[ym]) return { created: false, copiedFrom: null };
    const rec = createRecord();
    let copiedFrom = null;
    if (copy) {
      copiedFrom = prevRecordKey(m, ym) || nextRecordKey(m, ym);
      if (copiedFrom) {
        for (const it of m.items) {
          const v = getValue(m, copiedFrom, it.id);
          if (v !== null) rec.values[it.id] = v;
        }
      }
    }
    m.records[ym] = rec;
    return { created: true, copiedFrom };
  }

  function deleteMonth(m, ym) {
    delete m.records[ym];
  }

  /**
   * 金額を入れる(null なら消す)。入れた日を確認日・項目の最終更新日として残す。
   * 同じ金額で保存しても「確認した」扱いになる。
   */
  function setValue(m, ym, itemId, value, today) {
    const item = findItem(m, itemId);
    if (!item || isSumItem(item)) return; // 合計の行には書かない(元の行から計算する)
    const r = m.records[ym] || (m.records[ym] = createRecord());
    if (value === null) {
      delete r.values[itemId];
      delete r.confirmed[itemId];
      return;
    }
    if (!U.isYenValue(value)) throw new Error('金額が正しくありません');
    r.values[itemId] = value;
    r.confirmed[itemId] = today;
    item.lastUpdated = today;
  }

  /** 未確認(コピーしたまま)の値を、すべてそのまま確定する */
  function confirmCarried(m, ym, today) {
    const r = m.records[ym];
    if (!r) return 0;
    let n = 0;
    for (const it of m.items) {
      if (isCarried(m, ym, it.id)) {
        r.confirmed[it.id] = today;
        it.lastUpdated = today;
        n++;
      }
    }
    return n;
  }

  function setMemo(m, ym, memo) {
    const r = m.records[ym] || (m.records[ym] = createRecord());
    r.memo = String(memo == null ? '' : memo).slice(0, MEMO_MAX);
  }

  function addCategory(m, name) {
    const c = { id: U.uid('cat'), name: cleanName(name) || '新しい区分' };
    m.categories.push(c);
    return c;
  }

  function renameCategory(m, id, name) {
    const c = findCategory(m, id);
    if (c && cleanName(name)) c.name = cleanName(name);
  }

  /** dir: -1 で上へ、+1 で下へ */
  function moveCategory(m, id, dir) {
    const i = m.categories.findIndex((c) => c.id === id);
    return i >= 0 && U.moveInArray(m.categories, i, i + dir);
  }

  /** 区分を削除する。中の項目と、その金額もすべて消える */
  function deleteCategory(m, id) {
    for (const it of m.items.filter((x) => x.categoryId === id)) deleteItem(m, it.id);
    m.categories = m.categories.filter((c) => c.id !== id);
  }

  /** 項目を足す。reference: true なら参考行(小計・総資産に含めない)。group はまとめの名前 */
  function addItem(m, categoryId, name, { reference = false, group = '' } = {}) {
    if (!findCategory(m, categoryId)) throw new Error('区分が見つかりません');
    const it = { id: U.uid('itm'), categoryId, name: cleanName(name) || '新しい項目', lastUpdated: null, reference: reference === true, group: cleanName(group), sumOf: [] };
    m.items.push(it);
    if (it.group) tidyOrder(m);
    return it;
  }

  /** 項目のまとめを変える('' でまとめから外す)。同じまとめの項目の後ろに並ぶ */
  function setGroup(m, id, group) {
    const it = findItem(m, id);
    if (!it) return false;
    const g = cleanName(group);
    if (groupOf(it) === g) return false;
    if (g) {
      // 先にまとめから外して最後へ回し、同じまとめのかたまりの最後に入るようにする
      m.items = m.items.filter((x) => x !== it);
      m.items.push(it);
    }
    it.group = g;
    tidyOrder(m);
    return true;
  }

  /** 区分の中のまとめの名前を変える。to が空ならまとめを解く。ほかのまとめと同じ名前なら 1 つになる */
  function renameGroup(m, categoryId, from, to) {
    const g = cleanName(to);
    let n = 0;
    for (const it of m.items) {
      if (it.categoryId === categoryId && groupOf(it) === from) {
        it.group = g;
        n++;
      }
    }
    if (n) tidyOrder(m);
    return n > 0;
  }

  /** まとめごと 1 つ上(-1)/下(+1)へ(区分の中で、となりの項目かまとめと入れ替える) */
  function moveGroup(m, categoryId, group, dir) {
    const list = m.items.filter((it) => it.categoryId === categoryId);
    const bl = blocks(list);
    const i = bl.findIndex((b) => b.group === group && group);
    if (i < 0 || !bl[i + dir]) return false;
    U.moveInArray(bl, i, i + dir);
    reorderCategory(m, categoryId, bl.flatMap((b) => b.items));
    return true;
  }

  // ---- 合計の行 ----

  /** 合計の行か(選んだ参考行の合計を出す行) */
  const isSumItem = (it) => !!it && Array.isArray(it.sumOf) && it.sumOf.length > 0;

  /** 合計の元にできる行か:参考行で、合計の行でない、自分以外の項目 */
  const sumSource = (m, selfId, id) => {
    const x = findItem(m, id);
    return !!x && x.id !== selfId && x.reference === true && !isSumItem(x);
  };

  /**
   * 参考行を合計の行にする(ids は合計する参考行)。参考行でなければ false。
   * 合計の元にできない行は外し、空になれば合計の行をやめる
   */
  function setSumOf(m, id, ids) {
    const it = findItem(m, id);
    if (!it || !it.reference) return false;
    it.sumOf = [...new Set(Array.isArray(ids) ? ids : [])].filter((x) => sumSource(m, id, x));
    return true;
  }

  /**
   * 合計の行の値を、全部の月について計算し直す(保存のたびに呼ぶ)。
   * 元の行が消えた・参考行でなくなった・合計の行になったものは外し、合計の行が参考行でなくなったら合計の行をやめる。
   * その月に元の行の値が 1 つでもあれば合計を入れ、無ければ空にする。最終更新日は、元の行のいちばん新しい日
   */
  function recomputeSums(m) {
    for (const it of m.items) if (!Array.isArray(it.sumOf)) it.sumOf = [];
    const sums = m.items.filter(isSumItem);
    for (const it of sums) it.sumOf = it.reference ? it.sumOf.filter((x) => sumSource(m, it.id, x)) : [];
    for (const it of sums) {
      if (!isSumItem(it)) continue;
      const src = it.sumOf.map((x) => findItem(m, x));
      for (const ym of Object.keys(m.records)) {
        const r = m.records[ym];
        const vals = it.sumOf.map((x) => r.values[x]).filter((v) => Number.isInteger(v));
        if (vals.length) r.values[it.id] = vals.reduce((t, v) => t + v, 0);
        else delete r.values[it.id];
        delete r.confirmed[it.id];
      }
      const dates = src.map((x) => x.lastUpdated).filter(Boolean).sort();
      if (dates.length) it.lastUpdated = dates[dates.length - 1];
    }
  }

  /** 参考行にする(true)/ 小計・総資産に含める(false) */
  function setReference(m, id, reference) {
    const it = findItem(m, id);
    if (it) it.reference = reference === true;
  }

  function renameItem(m, id, name) {
    const it = findItem(m, id);
    if (it && cleanName(name)) it.name = cleanName(name);
  }

  /**
   * 同じ区分の中で 1 つ上(-1)/下(+1)へ。
   * まとめに入っている項目は、そのまとめの中で動く。まとめに入っていない項目は、
   * となりがまとめなら、そのまとめ全体を飛び越える。
   */
  function moveItem(m, id, dir) {
    const it = findItem(m, id);
    if (!it) return false;
    const list = m.items.filter((x) => x.categoryId === it.categoryId);
    const bl = blocks(list);
    const g = groupOf(it);
    if (g) {
      const b = bl.find((x) => x.group === g);
      const pos = b.items.indexOf(it);
      if (!b.items[pos + dir]) return false;
      U.moveInArray(b.items, pos, pos + dir);
    } else {
      const i = bl.findIndex((x) => x.items[0] === it);
      if (i < 0 || !bl[i + dir]) return false;
      U.moveInArray(bl, i, i + dir);
    }
    reorderCategory(m, it.categoryId, bl.flatMap((x) => x.items));
    return true;
  }

  /** 別の区分へ移す(移動先の最後に並ぶ。移動先に同じまとめがあれば、その最後) */
  function changeItemCategory(m, id, categoryId) {
    const it = findItem(m, id);
    if (!it || !findCategory(m, categoryId) || it.categoryId === categoryId) return false;
    m.items = m.items.filter((x) => x !== it);
    it.categoryId = categoryId;
    m.items.push(it);
    if (groupOf(it)) tidyOrder(m);
    return true;
  }

  /** 項目を削除する。過去の月の金額も消える */
  function deleteItem(m, id) {
    m.items = m.items.filter((it) => it.id !== id);
    for (const ym of Object.keys(m.records)) {
      delete m.records[ym].values[id];
      delete m.records[ym].confirmed[id];
    }
  }

  // ---- 読み込み時の点検 ----

  function normalize(raw) {
    const out = { categories: [], items: [], records: {} };
    const seen = new Set();

    for (const c of Array.isArray(raw.categories) ? raw.categories : []) {
      if (!c || typeof c.id !== 'string' || !c.id || seen.has(c.id)) continue;
      seen.add(c.id);
      out.categories.push({ id: c.id, name: cleanName(c.name) || '名称未設定' });
    }

    const catIds = new Set(out.categories.map((c) => c.id));
    for (const it of Array.isArray(raw.items) ? raw.items : []) {
      if (!it || typeof it.id !== 'string' || !it.id || seen.has(it.id)) continue;
      let categoryId = it.categoryId;
      if (!catIds.has(categoryId)) {
        // 区分が見つからない項目は「未分類」に入れて残す
        let fallback = out.categories.find((c) => c.id === 'cat_uncategorized');
        if (!fallback) {
          fallback = { id: 'cat_uncategorized', name: '未分類' };
          out.categories.push(fallback);
          catIds.add(fallback.id);
        }
        categoryId = fallback.id;
      }
      seen.add(it.id);
      out.items.push({
        id: it.id,
        categoryId,
        name: cleanName(it.name) || '名称未設定',
        lastUpdated: U.isDateStr(it.lastUpdated) ? it.lastUpdated : null,
        reference: it.reference === true,
        group: typeof it.group === 'string' ? cleanName(it.group) : '',
        sumOf: Array.isArray(it.sumOf) ? it.sumOf.filter((x) => typeof x === 'string' && x) : [],
      });
    }
    tidyOrder(out);

    const itemIds = new Set(out.items.map((it) => it.id));
    const records = raw.records && typeof raw.records === 'object' ? raw.records : {};
    for (const ym of Object.keys(records)) {
      const r = records[ym];
      if (!U.isYM(ym) || !r || typeof r !== 'object') continue;
      const rec = createRecord();
      const values = r.values && typeof r.values === 'object' ? r.values : {};
      const confirmed = r.confirmed && typeof r.confirmed === 'object' ? r.confirmed : {};
      for (const id of Object.keys(values)) {
        if (itemIds.has(id) && U.isYenValue(values[id])) {
          rec.values[id] = values[id];
          if (U.isDateStr(confirmed[id])) rec.confirmed[id] = confirmed[id];
        }
      }
      rec.memo = typeof r.memo === 'string' ? r.memo.slice(0, MEMO_MAX) : '';
      out.records[ym] = rec;
    }
    return out;
  }

  function hasContent(m) {
    return !!m && (m.items.length > 0 || Object.keys(m.records).length > 0);
  }

  function summarize(m) {
    const list = months(m);
    const range = list.length ? `(${U.ymLabel(list[0])}〜${U.ymLabel(list[list.length - 1])})` : '';
    return [`月末記録:項目 ${m.items.length}件・記録 ${list.length}か月分${range}`];
  }

  if (MT.store) {
    MT.store.defineSection('monthly', { create, normalize, hasContent, summarize, finalize: (d) => d.monthly && recomputeSums(d.monthly) });
    // v4 → v5:月末記録の参考行(reference)と、取り込みの履歴(imports)を足す。
    // どちらも読み込み時の点検(normalize)で既定値が入るので、ここでは版だけ上げる。
    MT.store.addMigration(4, (d) => {
      d.schemaVersion = 5;
      return d;
    });
    // v13 → v14:月末記録の項目に「まとめ」(group。証券会社など)を足す。
    // 読み込み時の点検(normalize)で '' が入るので、ここでは版だけ上げる(古い版のアプリがまとめを消さないように)
    MT.store.addMigration(13, (d) => {
      d.schemaVersion = 14;
      return d;
    });
    // v18 → v19:月末記録の合計の行(項目の sumOf)と、資産の含み損益の反映先(settings.reflect.gainMap)を足す。いまの表示はそのまま
    MT.store.addMigration(18, (d) => {
      if (d.monthly && Array.isArray(d.monthly.items)) for (const it of d.monthly.items) if (it && typeof it === 'object') it.sumOf = [];
      const r = d.assets && d.assets.settings && d.assets.settings.reflect;
      if (r && typeof r === 'object') r.gainMap = {};
      d.schemaVersion = 19;
      return d;
    });
  }

  MT.monthlyModel = {
    NAME_MAX,
    MEMO_MAX,
    DEFAULT_CATEGORIES,
    create,
    normalize,
    months,
    latestMonth,
    prevRecordKey,
    nextRecordKey,
    findItem,
    findCategory,
    groups,
    groupOf,
    blocks,
    tidyOrder,
    groupNames,
    groupTotal,
    itemLabel,
    orderedItems,
    countedItems,
    referenceItems,
    displayItems,
    nextItemId,
    getValue,
    isConfirmed,
    isCarried,
    categoryTotal,
    monthTotal,
    monthDiff,
    monthStatus,
    staleItemIds,
    suggestNewMonth,
    seriesByCategory,
    seriesByItem,
    addMonth,
    deleteMonth,
    setValue,
    confirmCarried,
    setMemo,
    addCategory,
    renameCategory,
    moveCategory,
    deleteCategory,
    addItem,
    setGroup,
    renameGroup,
    moveGroup,
    setReference,
    isSumItem,
    setSumOf,
    recomputeSums,
    renameItem,
    moveItem,
    changeItemCategory,
    deleteItem,
  };
})(typeof window !== 'undefined' ? window : globalThis);
