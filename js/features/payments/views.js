/*
 * 支払い管理:画面
 *   #/payments           概要(キャッシュフロー・口座・カテゴリ別合計・注意)
 *   #/payments/bills     支払い・ローン、特別支出
 *   #/payments/income    入金予定、自動振り分け
 *   #/payments/history   月別の履歴
 *   #/payments/accounts  口座の設定(月末記録の項目とつなぐ・並べ替え)
 */
(function (root) {
  'use strict';
  const MT = root.MT;
  const U = MT.util;
  const P = MT.paymentsModel;
  const MM = MT.monthlyModel;
  const store = MT.store;
  const F = MT.paymentsUI;
  const { h, add, icon, btn, actionSheet, promptDialog, confirmDialog, openSheet, toast } = MT.ui;

  const SUBNAV = [
    { path: 'payments', label: '概要' },
    { path: 'payments/bills', label: '支払い' },
    { path: 'payments/income', label: '入金・振り分け' },
    { path: 'payments/cards', label: 'カードの明細' },
    { path: 'payments/history', label: '履歴' },
  ];

  const yen = (v) => `${U.yen(v)}円`;
  const negCls = (v) => (v < 0 ? ' is-neg' : '');
  // 色分け:入る・足りる=緑、出る・不足=赤、残りわずか=黄。色だけでなく符号や言葉も一緒に出す
  const plusYen = (v) => (v > 0 ? `+${yen(v)}` : yen(v));
  const minusYen = (v) => (v > 0 ? `${U.yenSigned(-v)}円` : yen(v));
  const STATUS = {
    short: { cls: 'is-neg', label: '不足' },
    tight: { cls: 'is-warn-num', label: '残りわずか' },
    ok: { cls: 'is-pos', label: '足りる' },
  };
  /** 引き落とし後の残りの状態の小さな札(足りる場合は出さない) */
  const statusPill = (st, labels = {}) => (st === 'ok' ? null : h('span', { class: `status-pill is-${st}`, text: labels[st] || STATUS[st].label }));

  function head(container, active) {
    const p = store.get().payments;
    container.append(
      h(
        'header',
        { class: 'page-head' },
        h('h1', { class: 'page-title', text: '支払い' }),
        h('span', { class: 'page-sub', text: `${U.ymLabel(p.month)}の支払い` })
      ),
      h(
        'nav',
        { class: 'subnav', 'aria-label': '支払いのメニュー' },
        SUBNAV.map((s) => {
          // カードの明細:まだ確かめていないものがあれば赤
          const alert = s.path === 'payments/cards' && MT.cardUI && MT.cardUI.pendingCount() > 0;
          return h('a', { class: `subnav-item${alert ? ' is-alert is-red' : ''}`, href: `#/${s.path}`, 'aria-current': s.path === active ? 'page' : null, text: s.label });
        })
      )
    );
  }

  function toggle(key, id) {
    if (key === 'incomes') return toggleIncome(id);
    store.update((d) => P.toggleDone(d.payments, key, id));
  }

  /** 入金のチェック:優先振込先の現在残高にも足す・外したら引き戻す(何をしたかを短く出す) */
  function toggleIncome(id) {
    let r = null;
    if (!store.update((d) => (r = P.toggleIncome(d.payments, id, U.todayStr()))) || !r) return;
    const msg = P.creditMessage(store.get(), r);
    if (msg) toast(msg, { duration: 4200 });
  }

  function checkBtn(checked, label, onToggle) {
    return h(
      'button',
      { type: 'button', class: `check-btn${checked ? ' is-on' : ''}`, role: 'checkbox', 'aria-checked': String(checked), 'aria-label': label, onClick: onToggle },
      icon('check')
    );
  }

  function stat(label, value, cls = '') {
    return h(
      'div',
      { class: `stat ${cls}`.trim() },
      h('span', { class: 'stat-label', text: label }),
      h('span', { class: `stat-value${negCls(value)}` }, U.yen(value), h('small', { text: '円' }))
    );
  }

  function warnBadge(text) {
    return h('span', { class: 'badge-warn', text });
  }

  function notice(type, title, lines, actions) {
    return h(
      'section',
      { class: `notice notice-${type}`, role: 'status' },
      icon(type === 'warn' ? 'alert' : 'info', 'notice-icon'),
      h(
        'div',
        { class: 'notice-main' },
        h('p', { class: 'notice-title', text: title }),
        lines.map((t) => h('p', { class: 'notice-text', text: t })),
        actions && actions.length ? h('div', { class: 'notice-actions' }, actions) : null
      )
    );
  }

  /** 引き落とし日の表示(今月なら「あと◯日」も。給料日より前の日は「来月◯日」) */
  function dueText(b, ym) {
    const st = P.dueStatus(b, ym, new Date(), store.get().payments.payday);
    return { text: st.label, cls: st.state === 'past' ? 'is-warn' : st.state === 'today' || st.state === 'soon' ? 'is-soon' : '' };
  }

  /** 給料日があれば、来月の分の決まりを 1 行で(支払いの一覧の見出しの下) */
  function paydayNote(p) {
    if (!p.payday) return null;
    return h('p', { class: 'card-text hint', text: `給料日(${p.payday === 31 ? '末日' : `${p.payday}日`})より前の引き落とし日は、来月の分です(「来月◯日」と表示)。` });
  }

  // ---------------------------------------------------------------
  // 概要
  // ---------------------------------------------------------------

  function renderOverview(container) {
    const d = store.get();
    const p = d.payments;
    const ym = p.month;
    head(container, 'payments');

    if (p.notice) container.append(rolloverNotice(p.notice));
    const cardNotice = MT.cardUI ? MT.cardUI.overviewNotice() : null;
    if (cardNotice) container.append(cardNotice);
    if (!p.bills.length && !p.incomes.length) container.append(welcomeCard(p));
    if (!p.accounts.length) {
      container.append(
        notice('info', '支払いで使う口座がまだありません', ['口座は月末記録の項目と同じものを使います。「口座の設定」でつないでください。'], [
          btn('口座の設定', { variant: 'primary', size: 'small', onClick: () => MT.app.navigate('payments/accounts') }),
        ])
      );
    }

    const cf = P.cashflow(p, ym);
    container.append(cashflowCard(cf));
    const next = sidejobNextCard(d, { compact: true });
    if (next) container.append(next);
    const w = warningsCard(d, P.warnings(d, ym));
    if (w) container.append(w);
    if (p.accounts.length) container.append(accountsCard(d, ym));
    container.append(categoryCard(cf.totals), memoCard(p));
  }

  function rolloverNotice(n) {
    return notice('info', `${U.ymLabel(n.month)}分を締めて、履歴に保存しました`, [
      '「済」を外し、変動費と変動の入金を空欄に戻しました。',
      `${U.monthLabel(n.month)}末の口座残高を、月末記録に反映できます。`,
    ], [
      btn(`${U.monthLabel(n.month)}末の記録に反映`, { variant: 'primary', size: 'small', onClick: () => F.openReflectSheet(n.month) }),
      btn('閉じる', { size: 'small', onClick: () => store.update((d) => (d.payments.notice = null)) }),
    ]);
  }

  function welcomeCard() {
    return h(
      'section',
      { class: 'card welcome' },
      h('h2', { class: 'card-title', text: '支払い管理をはじめる' }),
      h('p', { text: 'カードやローンの支払い、入金予定を登録すると、口座ごとに足りるかどうかと、どこにいくら入れればよいかが分かります。' }),
      h(
        'div',
        { class: 'button-row' },
        btn('支払いを追加', { variant: 'primary', icon: 'plus', onClick: () => F.openBillSheet(null) }),
        btn('入金予定を追加', { icon: 'plus', onClick: () => F.openIncomeSheet(null) })
      ),
      h('p', { class: 'hint', text: '旧・支払い管理アプリのデータは、設定から読み込めます。' })
    );
  }

  function cashflowCard(cf) {
    return h(
      'section',
      { class: 'card cashflow' },
      h('h2', { class: 'card-title', text: '今月のキャッシュフロー' }),
      h(
        'div',
        { class: 'stat-grid' },
        stat('確保している資金', cf.secured, 'tone-pos'),
        stat('残りの支払い(未済)', cf.remaining, cf.remaining > 0 ? 'tone-neg' : 'tone-pos')
      ),
      h('p', { class: 'hint cf-breakdown', text: `確保している資金 = 口座残高 ${yen(cf.balances)} + 入金予定(未済)${yen(cf.pendingIncome)}` }),
      cfNet(cf)
    );
  }

  /** 差引予測残高:足りる=緑、残りわずか=黄、不足=赤(札でも出す) */
  function cfNet(cf) {
    const st = P.afterStatus(cf.net, cf.remaining);
    const labels = { ok: '足りる見込み', tight: '残りわずか', short: '不足の見込み' };
    return h(
      'div',
      { class: `cf-net is-${st}` },
      h('div', { class: 'cf-net-head' }, h('p', { class: 'summary-label', text: '差引予測残高' }), h('span', { class: `status-pill is-${st}`, text: labels[st] })),
      h('p', { class: `summary-value ${STATUS[st].cls}` }, U.yen(cf.net), h('span', { class: 'summary-unit', text: '円' }))
    );
  }

  function warningsCard(d, w) {
    const items = [];
    const names = (list, f = (x) => x.name) => list.map(f).join('、');
    const go = (path) => () => MT.app.navigate(path);
    if (w.shortAccounts.length) items.push({ text: `引落後予想がマイナスの口座:${names(w.shortAccounts, (r) => `${r.name}(${U.yen(r.after)}円)`)}`, path: 'payments/income', label: '振り分けを見る' });
    if (w.missingAmount.length) items.push({ text: `請求額が未入力:${names(w.missingAmount)}`, path: 'payments/bills', label: '入力する', missing: true });
    if (w.missingSpecial.length) items.push({ text: `金額が未入力の特別支出:${names(w.missingSpecial)}`, path: 'payments/bills', label: '入力する', missing: true });
    if (w.missingBalance.length) items.push({ text: `現在残高が未入力の口座:${names(w.missingBalance)}`, path: 'payments', label: '下の口座をタップ', missing: true });
    if (w.overSub.length) items.push({ text: `内訳の合計が請求額を超えています:${names(w.overSub)}`, path: 'payments/bills', label: '確認する' });
    if (w.noAccount.length) items.push({ text: `引き落とし口座が未設定:${names(w.noAccount)}`, path: 'payments/bills', label: '設定する' });
    if (w.missingIncome.length) items.push({ text: `金額が未入力の入金予定:${names(w.missingIncome)}`, path: 'payments/income', label: '入力する', missing: true });
    if (w.overAllocated.length) items.push({ text: `入金額より多く振り分けています:${names(w.overAllocated, (x) => x.income.name)}`, path: 'payments/income', label: '直す' });
    if (w.pastSpecials.length) items.push({ text: `支払月を過ぎた未済の特別支出:${names(w.pastSpecials)}`, path: 'payments/bills', label: '確認する' });
    if (!items.length) return null;
    return h(
      'section',
      { class: 'card warn-card' },
      h('h2', { class: 'card-title' }, icon('alert', 'title-icon'), '確認してください'),
      h(
        'ul',
        { class: 'warn-list' },
        items.map((x) => h('li', null, h('span', { class: x.missing ? 'is-warn-text' : null, text: x.text }), btn(x.label, { size: 'small', variant: 'ghost', onClick: go(x.path) })))
      ),
      h('p', { class: 'hint', text: '金額を何も入れていない所は赤で「未入力」と出します。内訳の一部だけ入れた所は、空欄を 0 として計算します。' })
    );
  }

  function accountsCard(d, ym) {
    const p = d.payments;
    const rows = P.accountRows(d, ym);
    const un = P.withdrawals(p, ym).unassigned;
    return h(
      'section',
      { class: 'card card-flush' },
      h(
        'div',
        { class: 'card-head' },
        h('h2', { class: 'card-title', text: '口座と手元現金' }),
        btn('口座の設定', { variant: 'ghost', size: 'small', onClick: () => MT.app.navigate('payments/accounts') })
      ),
      h(
        'ul',
        { class: 'acct-list' },
        rows.map((r) =>
          h(
            'li',
            null,
            h(
              'button',
              {
                type: 'button',
                class: `acct-row is-${r.status}`,
                'aria-label': `${r.name} 現在残高 ${r.balance === null ? '未入力' : yen(r.balance)}、引落後予想 ${yen(r.after)}(${STATUS[r.status].label})。タップして残高を更新`,
                onClick: () => F.openBalanceSheet(r.itemId),
              },
              h(
                'span',
                { class: 'acct-top' },
                icon(r.kind === 'cash' ? 'wallet' : 'bank', 'acct-icon'),
                h('span', { class: 'acct-name' }, r.name, h('small', { text: r.balanceDate ? `残高 ${U.shortDate(r.balanceDate)} 更新` : r.kind === 'cash' ? '手元現金' : '銀行口座' })),
                h('span', { class: `acct-balance${r.balance === null ? ' is-missing' : negCls(r.balance)}`, text: r.balance === null ? '残高 未入力' : yen(r.balance) })
              ),
              h(
                'span',
                { class: 'acct-flow' },
                h('span', null, '入金予定 ', h('span', { class: r.incoming > 0 ? 'is-pos' : null, text: `+${U.yen(r.incoming)}` })),
                r.outgoing ? h('span', null, 'ほかの口座へ ', h('span', { class: 'is-neg', text: `−${U.yen(r.outgoing)}` })) : null,
                h('span', null, '引き落とし ', h('span', { class: r.withdraw > 0 ? 'is-neg' : null, text: `−${U.yen(r.withdraw)}` }))
              ),
              h(
                'span',
                { class: 'acct-after' },
                h('span', { class: 'acct-after-label' }, '引落後予想', statusPill(r.status)),
                h('span', { class: `num ${STATUS[r.status].cls}`, text: yen(r.after) })
              )
            )
          )
        )
      ),
      un.unpaid
        ? h('p', { class: 'acct-unassigned' }, `口座が未設定の支払い(未済):${yen(un.unpaid)}`)
        : null,
      h(
        'div',
        { class: 'card-foot' },
        h('p', { class: 'hint', text: '口座をタップすると現在残高を更新できます。「済」の支払い・入金は、残高に反映済みとして計算します。' }),
        btn('月末記録に反映', { icon: 'sync', onClick: () => F.openReflectSheet((p.notice && p.notice.month) || null) })
      )
    );
  }

  function categoryCard(t) {
    return h(
      'section',
      { class: 'card' },
      h('h2', { class: 'card-title', text: 'カテゴリ別の合計' }),
      h(
        'table',
        { class: 'cat-table' },
        h('thead', null, h('tr', null, h('th', { scope: 'col', text: 'カテゴリ' }), h('th', { scope: 'col', text: '合計' }), h('th', { scope: 'col', text: '未済' }))),
        h(
          'tbody',
          null,
          P.TOTAL_CATEGORIES.map((c) =>
            h(
              'tr',
              null,
              h('th', { scope: 'row' }, F.catDot(c.id), c.label),
              h('td', { class: negCls(t.byCategory[c.id].total).trim(), text: U.yen(t.byCategory[c.id].total) }),
              h('td', { class: negCls(t.byCategory[c.id].unpaid).trim(), text: U.yen(t.byCategory[c.id].unpaid) })
            )
          )
        ),
        h(
          'tfoot',
          null,
          h('tr', null, h('th', { scope: 'row', text: '合計' }), h('td', { text: U.yen(t.total) }), h('td', { text: U.yen(t.unpaid) }))
        )
      ),
      h('p', { class: 'hint', text: `済:${yen(t.paid)}。内訳は内訳のカテゴリに、請求額の残りは支払いのカテゴリに入ります(合計と未済は同じ明細から計算)。` })
    );
  }

  function memoCard(p) {
    return h(
      'section',
      { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: 'メモ' }), btn('編集', { variant: 'ghost', size: 'small', icon: 'edit', onClick: F.openMemoSheet })),
      p.memo ? h('p', { class: 'memo-text', text: p.memo }) : h('p', { class: 'hint', text: 'メモはありません。' })
    );
  }

  // ---------------------------------------------------------------
  // 支払い・ローン、特別支出
  // ---------------------------------------------------------------

  function renderBills(container) {
    const d = store.get();
    const p = d.payments;
    const ym = p.month;
    head(container, 'payments/bills');
    const t = P.totals(p, ym);
    const bills = P.activeBills(p, ym);
    const specials = P.specialsFor(p, ym);

    container.append(
      h(
        'section',
        { class: 'card' },
        h(
          'div',
          { class: 'card-head' },
          h('h2', { class: 'card-title', text: '今月の支払い' }),
          btn('追加', { icon: 'plus', variant: 'primary', size: 'small', onClick: () => F.openBillSheet(null) })
        ),
        h(
          'div',
          { class: 'stat-grid stat-grid-3' },
          stat('合計', t.total),
          stat('済', t.paid, t.paid > 0 ? 'tone-pos' : ''),
          stat('未済', t.unpaid, t.unpaid > 0 ? 'tone-neg' : 'tone-pos')
        )
      )
    );

    const list = h('ul', { class: 'pay-list' });
    // 未済を上、済を下に(未済の支払い → 未済の特別支出 → 済の支払い → 済の特別支出)
    const rows = P.doneLast([...bills.map((b) => ({ done: b.done, row: () => billRow(d, b, ym) })), ...specials.map((s) => ({ done: s.done, row: () => specialRow(d, s, ym, true) }))]);
    for (const r of rows) list.append(r.row());
    if (!bills.length && !specials.length) list.append(h('li', { class: 'pay-empty', text: '今月の支払いはありません。「追加」から登録してください。' }));
    container.append(
      h(
        'section',
        { class: 'card card-flush' },
        h(
          'div',
          { class: 'card-head' },
          h('h2', { class: 'card-title', text: '支払い・ローン' }),
          h(
            'div',
            { class: 'card-head-side' },
            h('span', { class: 'hint', text: p.billOrder === 'manual' ? '並べた順' : '引き落とし日順' }),
            bills.length > 1 ? btn('並べ替え', { size: 'small', onClick: reorderBillsFlow }) : null
          )
        ),
        paydayNote(p),
        list,
        endedSection(d, ym)
      ),
      specialsCard(d, ym)
    );
  }

  /** 支払いの並べ替え(引き落とし日順に戻すこともできる) */
  function reorderBillsFlow() {
    const d = store.get();
    const p = d.payments;
    const day = (x) => (x.dueDay == null ? 99 : x.dueDay);
    MT.forms.openReorderSheet({
      title: '支払いの並べ替え',
      description: '並べた順は、概要や口座ごとの引き落としにも使います。「引き落とし日順に並べる」で保存すると、追加や日付の変更のたびに自動で日付順になります。',
      items: P.activeBills(p, p.month).map((b) => ({
        id: b.id,
        label: b.name,
        dueDay: b.dueDay,
        sub: [b.dueDay ? `${b.dueDay}日` : '引き落とし日なし', P.categoryLabel(b.category), b.accountId ? P.accountName(d, b.accountId) : '口座なし'].join('・'),
      })),
      presets: [{ id: 'due', label: '引き落とし日順に並べる', sort: (items) => [...items].sort((a, b) => day(a) - day(b)) }],
      onSave: (ids, preset) => {
        if (store.update((dd) => P.reorderBills(dd.payments, ids, preset))) toast(preset === 'due' ? '引き落とし日順にしました' : '並べ替えました');
      },
    });
  }

  function billRow(d, b, ym) {
    const subs = P.activeSubs(b, ym);
    const total = P.billTotal(b, ym);
    const due = dueText(b, ym);
    const missing = b.amount === null;
    const unentered = P.isUnentered(b, ym); // 請求額も内訳も空欄 → 赤で「未入力」
    return h(
      'li',
      { class: `pay-row${b.done ? ' is-done' : ''}${unentered && !b.done ? ' is-unentered' : ''}` },
      checkBtn(b.done, `「${b.name}」を済にする`, () => toggle('bills', b.id)),
      h(
        'button',
        { type: 'button', class: 'pay-main', onClick: () => F.openBillSheet(b.id) },
        h(
          'span',
          { class: 'pay-name' },
          b.name,
          P.isOverSub(b, ym) ? warnBadge('内訳が超過') : null,
          b.memo ? h('span', { class: 'memo-mark', title: b.memo, 'aria-label': 'メモあり', text: '✎' }) : null
        ),
        h(
          'span',
          { class: 'pay-meta' },
          F.catChip(b.category),
          h('span', { class: `meta-due ${due.cls}`.trim(), text: due.text }),
          h('span', { text: b.accountId ? P.accountName(d, b.accountId) : '口座なし' }),
          subs.length ? h('span', { text: `内訳 ${subs.length}件` }) : null,
          b.endMonth ? h('span', { text: `${U.ymLabel(b.endMonth)}まで` }) : null
        ),
        h(
          'span',
          { class: `pay-amount${unentered ? ' is-missing' : ''}` },
          unentered ? '未入力' : yen(total),
          missing && !unentered ? h('small', { text: '請求額未入力(内訳の合計)' }) : null
        )
      )
    );
  }

  function specialRow(d, s, ym, inList) {
    const months = U.ymDiff(s.month, ym);
    const when = s.month === ym ? '今月' : months > 0 ? `${U.ymLabel(s.month)}(あと${months}か月)` : U.ymLabel(s.month);
    const showCheck = s.month <= ym;
    return h(
      'li',
      { class: `pay-row${s.done ? ' is-done' : ''}${showCheck ? '' : ' no-check'}${s.amount === null && !s.done && s.month <= ym ? ' is-unentered' : ''}` },
      showCheck ? checkBtn(s.done, `「${s.name}」を済にする`, () => toggle('specials', s.id)) : null,
      h(
        'button',
        { type: 'button', class: 'pay-main', onClick: () => F.openSpecialSheet(s.id) },
        h('span', { class: 'pay-name' }, s.name),
        h(
          'span',
          { class: 'pay-meta' },
          inList ? F.catChip('special') : null,
          h('span', { text: when }),
          s.accountId ? h('span', { text: P.accountName(d, s.accountId) }) : null
        ),
        h('span', { class: `pay-amount${s.amount === null ? ' is-missing' : ''}`, text: s.amount === null ? '未入力' : yen(s.amount) })
      )
    );
  }

  function endedSection(d, ym) {
    const ended = P.endedBills(d.payments, ym);
    if (!ended.length) return null;
    return h(
      'details',
      { class: 'ended' },
      h('summary', { text: `終了した支払い(${ended.length}件・非表示)` }),
      h(
        'ul',
        { class: 'pay-list' },
        ended.map((b) =>
          h(
            'li',
            { class: 'pay-row no-check is-done' },
            h(
              'button',
              { type: 'button', class: 'pay-main', onClick: () => F.openBillSheet(b.id) },
              h('span', { class: 'pay-name', text: b.name }),
              h('span', { class: 'pay-meta' }, h('span', { text: `${U.ymLabel(b.endMonth)}で終了` })),
              h('span', { class: 'pay-amount', text: b.amount === null ? '—' : yen(b.amount) })
            )
          )
        )
      )
    );
  }

  function specialsCard(d, ym) {
    const p = d.payments;
    const g = P.specialGroups(p, ym);
    const plan = P.savingPlan(p, ym);
    const perMonth = new Map(plan.rows.map((r) => [r.special.id, r.perMonth]));
    const section = (title, list, extra) =>
      list.length
        ? h(
            'div',
            { class: 'sp-section' },
            h('h3', { class: 'sp-title', text: title }),
            h(
              'ul',
              { class: 'pay-list' },
              list.map((s) => {
                const row = specialRow(d, s, ym, false);
                if (perMonth.has(s.id)) row.querySelector('.pay-meta').append(h('span', { class: 'meta-saving', text: `積立 月${U.yen(perMonth.get(s.id))}円` }));
                return row;
              })
            ),
            extra || null
          )
        : null;
    return h(
      'section',
      { class: 'card card-flush' },
      h(
        'div',
        { class: 'card-head' },
        h('h2', { class: 'card-title', text: '特別支出' }),
        btn('追加', { icon: 'plus', size: 'small', onClick: () => F.openSpecialSheet(null) })
      ),
      h('p', { class: 'card-text hint', text: '固定資産税や車検など、毎月ではない支出です。支払月になると、その月の支払いに含めます。' }),
      section('今月(上の支払いにも含めています)', g.current),
      section('今後の予定', g.upcoming),
      g.past.length
        ? h(
            'details',
            { class: 'ended' },
            h('summary', { text: `過去の特別支出(${g.past.length}件)` }),
            h('ul', { class: 'pay-list' }, g.past.map((s) => specialRow(d, s, ym, false)))
          )
        : null,
      !p.specials.length ? h('p', { class: 'card-text hint', text: 'まだ登録がありません。' }) : null,
      h(
        'div',
        { class: 'saving' },
        h('span', { class: 'saving-label', text: '月あたりの必要積立額' }),
        h('span', { class: 'saving-value', text: yen(plan.total) })
      ),
      h('p', { class: 'card-text hint', text: '今後の未済の特別支出を、支払月までの月数で割った額の合計です(100円単位で切り上げ)。' })
    );
  }

  // ---------------------------------------------------------------
  // 入金予定・自動振り分け
  // ---------------------------------------------------------------

  function renderIncome(container) {
    const d = store.get();
    const p = d.payments;
    head(container, 'payments/income');
    const total = p.incomes.reduce((t, i) => t + (i.amount || 0), 0);
    const pending = P.pendingIncomes(p).reduce((t, i) => t + i.amount, 0);

    const list = h('ul', { class: 'pay-list' });
    for (const i of p.incomes) list.append(incomeRow(d, i));
    if (!p.incomes.length) list.append(h('li', { class: 'pay-empty', text: '入金予定はまだありません。「追加」から登録してください。' }));

    add(
      container,
      h(
        'section',
        { class: 'card card-flush' },
        h(
          'div',
          { class: 'card-head' },
          h('h2', { class: 'card-title', text: '入金予定' }),
          h(
            'div',
            { class: 'card-head-side' },
            p.incomes.length > 1 ? btn('並べ替え', { size: 'small', onClick: reorderIncomesFlow }) : null,
            btn('追加', { icon: 'plus', variant: 'primary', size: 'small', onClick: () => F.openIncomeSheet(null) })
          )
        ),
        h('div', { class: 'stat-grid card-text' }, stat('合計', total), stat('未済(これから入る)', pending, pending > 0 ? 'tone-pos' : '')),
        h('p', { class: 'card-text hint', text: 'チェック(入金済)を入れると、優先振込先の口座の現在残高に入金額を足します。外すと引き戻します。足したあとに口座の現在残高を手で直したときは、手で入れた額をそのまま使います(二重には足しません)。' }),
        list
      ),
      sidejobNextCard(d, { compact: false }),
      allocationCard(d)
    );
  }

  /**
   * 来月の副業の入金(予想):副業の予定(追加で出る日を含む)と記録から。月が替わると入金予定に自動で入る。
   * 入金予定と対応していない依頼元には、対応させるボタンを出す(compact のときは出さない)。
   */
  function sidejobNextCard(d, { compact }) {
    const S = MT.sidejobModel;
    if (!S || !d.sidejob || !d.sidejob.clients.length) return null;
    const pv = S.nextPaymentPreview(d, U.todayStr());
    const unlinked = S.unlinkedClients(d);
    if (compact && !pv.rows.length) return null;
    const link = (u) => () => {
      if (store.update((dd) => S.linkClientToIncome(dd, u.client.id, u.sameName ? u.sameName.id : null))) toast(`${u.client.name}を入金予定と対応させました(予想額が自動で入ります)`);
    };
    return h(
      'section',
      { class: 'card' },
      h(
        'div',
        { class: 'card-head' },
        h('h2', { class: 'card-title', text: `来月(${U.ymLabel(pv.target)})の副業の入金(予想)` }),
        h('span', { class: `group-sum${pv.total > 0 ? ' is-pos' : ''}`, text: plusYen(pv.total) })
      ),
      pv.rows.length
        ? h(
            'ul',
            { class: 'need-list' },
            pv.rows.map((r) =>
              h(
                'li',
                null,
                h('span', { text: `${r.incomeName}(${r.sources.map((x) => `${x.clientName}:${U.monthLabel(x.workMonth)}に働いた分`).join('・')})` }),
                h('span', { class: r.to > 0 ? 'is-pos' : null, text: plusYen(r.to) })
              )
            )
          )
        : h('p', { class: 'hint', text: '入金予定と対応している依頼元がありません。' }),
      h('p', { class: 'hint', text: '副業の予定(追加で出る日を含む)と記録から計算しています。月が替わると、この額が入金予定に自動で入ります(今月分の入金予定にも、先月に働いた分が自動で入っています)。' }),
      !compact && unlinked.length
        ? [
            h('h3', { class: 'sp-title', text: '入金予定と対応していない依頼元' }),
            h(
              'div',
              { class: 'button-col' },
              unlinked.map((u) => btn(u.sameName ? `${u.client.name}:入金予定「${u.sameName.name}」と対応させる` : `${u.client.name}:入金予定を作って対応させる`, { size: 'small', onClick: link(u) }))
            ),
          ]
        : null
    );
  }

  /** 入金予定の並べ替え(振り分けの自動の提案は、この順に入金を使う) */
  function reorderIncomesFlow() {
    const p = store.get().payments;
    MT.forms.openReorderSheet({
      title: '入金予定の並べ替え',
      description: '振り分けの自動の提案は、上にある入金から順に使います(優先振込先のある入金が先)。',
      items: p.incomes.map((i) => ({ id: i.id, label: i.name, sub: i.amount === null ? '金額未入力' : `${U.yen(i.amount)}円` })),
      onSave: (ids) => {
        if (store.update((dd) => P.reorderIncomes(dd.payments, ids))) toast('並べ替えました');
      },
    });
  }

  function incomeRow(d, i) {
    const auto = MT.sidejobModel ? MT.sidejobModel.clientsForIncome(d.sidejob, i.id) : [];
    const cr = i.done && i.credited ? i.credited : null;
    return h(
      'li',
      { class: `pay-row${i.done ? ' is-done' : ''}${i.amount === null && !i.done ? ' is-unentered' : ''}` },
      checkBtn(i.done, `「${i.name}」を入金済にする`, () => toggle('incomes', i.id)),
      h(
        'button',
        { type: 'button', class: 'pay-main', onClick: () => F.openIncomeSheet(i.id) },
        h('span', { class: 'pay-name' }, i.name, i.memo ? h('span', { class: 'memo-mark', 'aria-label': 'メモあり', text: '✎' }) : null),
        h(
          'span',
          { class: 'pay-meta' },
          h('span', { class: 'chip', text: i.fixed ? '毎月固定' : '変動' }),
          auto.length ? h('span', { class: 'chip chip-soft', text: `副業(${auto.map((c) => c.name).join('・')})から自動` }) : null,
          h('span', { text: i.targetId ? `優先:${P.accountName(d, i.targetId)}` : '振込先の指定なし' }),
          cr ? h('span', { class: 'chip chip-in', text: cr.settled ? `${P.accountName(d, cr.accountId)}に足し済み(残高は手で確定)` : `${P.accountName(d, cr.accountId)}の残高に足し済み` }) : null
        ),
        h('span', { class: `pay-amount${i.amount === null ? ' is-missing' : i.amount > 0 ? ' is-in' : ''}`, text: i.amount === null ? '未入力' : plusYen(i.amount) })
      )
    );
  }

  function allocationCard(d) {
    const p = d.payments;
    const ym = p.month;
    const plan = P.planSummary(p, ym);
    const rows = P.accountRows(d, ym);
    const incomeName = (id) => (p.incomes.find((i) => i.id === id) || {}).name || '—';
    const card = h(
      'section',
      { class: 'card card-flush alloc-card' },
      h(
        'div',
        { class: 'card-head' },
        h('h2', { class: 'card-title', text: '自動振り分け' }),
        h('span', { class: `mode-badge${plan.mode === 'manual' ? ' is-manual' : ''}`, text: plan.mode === 'manual' ? '手動で調整中' : '自動の提案' })
      ),
      h('p', {
        class: 'card-text hint',
        text: '引き落としで足りない口座に入れる額の提案です。優先振込先のある入金はその口座の不足を先に埋め、ほかの不足は、足りている口座の余り(現在残高 − 引き落とし)から先に回し、残りを入金から入れます。不足額は1,000円単位で切り上げ、余りは1,000円単位で回して1,000円以下は残します。金額をタップすると手で直せます。',
      })
    );

    if (!p.accounts.length) {
      card.append(h('p', { class: 'card-text', text: '口座がありません。概要の「口座の設定」からつないでください。' }));
      return card;
    }

    // 不足する口座
    const short = rows.filter((r) => r.need > 0);
    card.append(
      h(
        'div',
        { class: 'card-text' },
        h('h3', { class: 'sp-title', text: '引き落としで不足する額' }),
        short.length
          ? h('ul', { class: 'need-list' }, short.map((r) => h('li', null, h('span', { text: r.name }), h('span', { class: 'is-neg', text: `${yen(r.need)}` }))))
          : h('p', { class: 'hint', text: '不足する口座はありません。' })
      )
    );

    // 口座ごとの「どこにいくら」(入る行と、ほかの口座へ出す行)
    const srcName = (x) => (x.fromId ? `${P.accountName(d, x.fromId)}の残高` : incomeName(x.incomeId));
    const editBtn = (x, label, amountText, cls) =>
      h(
        'button',
        {
          type: 'button',
          class: 'alloc-item',
          'aria-label': `${srcName(x)}から${P.accountName(d, x.accountId)}へ ${yen(x.amount)}。タップして直す`,
          onClick: () => F.openAllocationSheet(x.fromId ? { fromId: x.fromId } : { incomeId: x.incomeId }, x.accountId, x.amount),
        },
        h('span', { text: label }),
        h('span', { class: `num${cls ? ` ${cls}` : ''}`, text: amountText }),
        icon('edit', 'alloc-edit')
      );
    const blocks = rows.filter((r) => r.incoming > 0 || r.outgoing > 0 || r.need > 0);
    const byAcc = h('div', { class: 'alloc-list' });
    for (const r of blocks) {
      const ins = plan.items.filter((x) => x.accountId === r.itemId);
      const outs = plan.items.filter((x) => x.fromId === r.itemId);
      byAcc.append(
        h(
          'div',
          { class: 'alloc-block' },
          h(
            'div',
            { class: 'alloc-head' },
            h('span', { class: 'alloc-acc', text: r.name }),
            h(
              'span',
              { class: 'alloc-total' },
              r.incoming || !r.outgoing ? h('span', { class: 'is-pos', text: `+${yen(r.incoming)}` }) : null,
              r.outgoing ? h('span', { class: 'is-neg', text: ` −${yen(r.outgoing)}` }) : null
            )
          ),
          ins.length || outs.length
            ? h(
                'ul',
                { class: 'alloc-items' },
                ins.map((x) =>
                  x.fromId
                    ? h('li', { class: 'alloc-transfer' }, editBtn(x, `${srcName(x)} から`, yen(x.amount)), btn('移動した', { size: 'small', onClick: () => F.transferDoneFlow(x) }))
                    : h('li', null, editBtn(x, `${srcName(x)} から`, yen(x.amount)))
                ),
                outs.map((x) => h('li', null, editBtn(x, `${P.accountName(d, x.accountId)} へ`, `−${yen(x.amount)}`, 'is-neg')))
              )
            : h('p', { class: 'hint alloc-none', text: '振り分けなし' }),
          h('p', { class: 'alloc-after' }, '振り分け後の引落後予想 ', statusPill(r.status), h('span', { class: `num ${STATUS[r.status].cls}`, text: yen(r.after) }))
        )
      );
    }
    if (blocks.length) card.append(h('h3', { class: 'sp-title card-text', text: 'どの口座にいくら入れるか' }), byAcc);

    // 余り・超過
    const extra = h('div', { class: 'card-text' });
    if (plan.unassigned.length) {
      extra.append(
        h('h3', { class: 'sp-title', text: 'どこにも振り分けていない入金' }),
        h('ul', { class: 'need-list' }, plan.unassigned.map((u) => h('li', null, h('span', { text: u.income.name }), h('span', { class: 'is-pos', text: plusYen(u.rest) }))))
      );
    }
    for (const o of plan.over) extra.append(h('p', { class: 'field-error', text: `「${o.income.name}」の振り分けが入金額を ${yen(o.over)} 超えています。` }));
    for (const r of rows.filter((x) => x.after < 0)) extra.append(h('p', { class: 'field-error', text: `「${r.name}」は振り分け後も ${yen(-r.after)} 足りません。` }));
    if (extra.childNodes.length) card.append(extra);

    card.append(
      h(
        'div',
        { class: 'card-foot button-row' },
        btn('振り分けを追加', { icon: 'plus', size: 'small', onClick: () => F.openAllocationSheet(null, null, null) }),
        plan.mode === 'manual'
          ? btn('自動の提案に戻す', {
              size: 'small',
              onClick: async () => {
                const ok = await confirmDialog({ title: '自動の提案に戻しますか?', message: ['手で直した振り分けは消え、自動の提案に戻ります。'], okLabel: '戻す' });
                if (ok && store.update((dd) => P.resetAllocation(dd.payments))) toast('自動の提案に戻しました');
              },
            })
          : null
      )
    );
    return card;
  }

  // ---------------------------------------------------------------
  // 履歴
  // ---------------------------------------------------------------

  const HISTORY_MODES = [
    { value: 'flow', label: '収入と支払' },
    { value: 'category', label: '支払の内訳' },
    { value: 'balance', label: '月末残高' },
  ];

  function renderHistory(container) {
    const p = store.get().payments;
    head(container, 'payments/history');
    if (!p.history.length) {
      container.append(
        h(
          'section',
          { class: 'card' },
          h('h2', { class: 'card-title', text: '履歴はまだありません' }),
          h('p', { class: 'hint', text: '月が変わると、前月の収入・支払・月末残高がここに保存されます。' })
        )
      );
      return;
    }
    let mode = U.prefs.get('paymentsHistoryMode', 'flow');
    if (!HISTORY_MODES.some((m) => m.value === mode)) mode = 'flow';
    const canvas = h('canvas', { role: 'img', 'aria-label': `月別の履歴グラフ(${HISTORY_MODES.find((m) => m.value === mode).label})。数値は下の一覧を参照。` });
    const fallback = h('p', { class: 'chart-fallback', hidden: true, text: 'グラフを読み込めませんでした。インターネットに接続して、もう一度開いてください。' });
    container.append(
      h(
        'section',
        { class: 'card chart-card' },
        h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: '月別の推移' })),
        h(
          'div',
          { class: 'seg seg-wide', role: 'group', 'aria-label': 'グラフの種類' },
          HISTORY_MODES.map((m) =>
            h('button', {
              type: 'button',
              'aria-pressed': String(m.value === mode),
              text: m.label,
              onClick: () => {
                U.prefs.set('paymentsHistoryMode', m.value);
                MT.app.rerender();
              },
            })
          )
        ),
        h('div', { class: 'chart-box' }, canvas, fallback)
      ),
      h(
        'section',
        { class: 'card card-flush' },
        h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: '月ごとの記録' })),
        h(
          'ul',
          { class: 'hist-list' },
          [...p.history].reverse().map((x) =>
            h(
              'li',
              null,
              h(
                'button',
                { type: 'button', class: 'hist-row', onClick: () => openHistorySheet(x.month) },
                h(
                  'span',
                  { class: 'hist-head' },
                  h('span', { class: 'hist-month', text: U.ymLabel(x.month) }),
                  x.income == null
                    ? null
                    : h('span', { class: `hist-net${x.income - x.payment < 0 ? ' is-neg' : ' is-pos'}` }, h('small', { text: '収支 ' }), `${U.yenSigned(x.income - x.payment)}`)
                ),
                h(
                  'span',
                  { class: 'hist-nums' },
                  h('span', null, h('small', { text: '収入' }), x.income == null ? '—' : h('span', { class: x.income > 0 ? 'is-pos' : null, text: x.income > 0 ? `+${U.yen(x.income)}` : U.yen(x.income) })),
                  h('span', null, h('small', { text: '支払' }), h('span', { class: x.payment > 0 ? 'is-neg' : null, text: x.payment > 0 ? U.yenSigned(-x.payment) : U.yen(x.payment) })),
                  h('span', null, h('small', { text: '月末残高' }), x.balance == null ? '—' : U.yen(x.balance))
                )
              )
            )
          )
        )
      )
    );
    MT.paymentsChart.render(canvas, fallback, p.history, mode);
  }

  function openHistorySheet(month) {
    const p = store.get().payments;
    const x = p.history.find((e) => e.month === month);
    if (!x) return;
    const s = openSheet({ title: `${U.ymLabel(month)}の記録`, className: 'sheet-form' });
    const row = (label, value, cls = '') => [h('dt', { text: label }), h('dd', { class: cls, text: value })];
    add(
      s.body,
      h(
        'dl',
        { class: 'info-list' },
        row('収入', x.income == null ? '未入力' : plusYen(x.income), x.income > 0 ? 'is-pos' : ''),
        row('支払', minusYen(x.payment), x.payment > 0 ? 'is-neg' : ''),
        x.income == null ? row('差', '—') : row('差', `${U.yenSigned(x.income - x.payment)}円`, x.income - x.payment < 0 ? 'is-neg' : x.income - x.payment > 0 ? 'is-pos' : ''),
        row('月末残高', x.balance == null ? '—' : yen(x.balance))
      ),
      h('h3', { class: 'form-section-title', text: 'カテゴリ別' }),
      h(
        'table',
        { class: 'cat-table' },
        h('tbody', null, P.TOTAL_CATEGORIES.map((c) => h('tr', null, h('th', { scope: 'row' }, F.catDot(c.id), c.label), h('td', { text: U.yen(x.catTotals[c.id] || 0) }))))
      ),
      x.details.length
        ? [
            h('h3', { class: 'form-section-title', text: '支払いの明細' }),
            h('ul', { class: 'detail-list' }, x.details.map((e) => h('li', null, h('span', null, F.catDot(e.category), e.name), h('span', { text: yen(e.amount) })))),
          ]
        : null,
      x.incomeDetails.length
        ? [
            h('h3', { class: 'form-section-title', text: '入金の明細' }),
            h('ul', { class: 'detail-list' }, x.incomeDetails.map((e) => h('li', null, h('span', { text: e.name }), h('span', { class: e.amount > 0 ? 'is-pos' : null, text: plusYen(e.amount) })))),
          ]
        : null
    );
    s.foot.append(
      btn('削除', {
        variant: 'ghost',
        className: 'btn-ghost-danger',
        onClick: async () => {
          const ok = await confirmDialog({
            title: `${U.ymLabel(month)}の記録を削除しますか?`,
            message: ['間違えた場合は、設定の「直前のデータに戻す」で元に戻せます。'],
            okLabel: '削除する',
            danger: true,
          });
          if (ok && store.update((d) => P.deleteHistory(d.payments, month), { backup: `${U.ymLabel(month)}の支払い履歴の削除` })) {
            s.close();
            toast('削除しました');
          }
        },
      }),
      btn('閉じる', { onClick: () => s.close() })
    );
  }

  // ---------------------------------------------------------------
  // 口座の設定
  // ---------------------------------------------------------------

  function renderAccounts(container) {
    const d = store.get();
    const p = d.payments;
    const linked = new Set(p.accounts.map((a) => a.itemId));
    container.append(
      h(
        'header',
        { class: 'page-head' },
        h('a', { class: 'back-link', href: '#/payments' }, icon('back'), h('span', { text: '支払い' })),
        h('h1', { class: 'page-title page-title-sub', text: '口座の設定' })
      ),
      h('p', { class: 'hint page-hint', text: '口座は月末記録の項目と同じものを使います(名前の変更・削除は、月末記録の「項目を編集」から)。' })
    );

    const list = h('ul', { class: 'edit-list' });
    p.accounts.forEach((a, i) => {
      const it = MM.findItem(d.monthly, a.itemId);
      const cat = it ? MM.findCategory(d.monthly, it.categoryId) : null;
      const kindSel = F.selectEl(
        P.KINDS.map((k) => ({ value: k.id, label: k.label })),
        a.kind,
        { class: 'field-select field-sm kind-select', 'aria-label': `${it ? it.name : ''}の種類` }
      );
      kindSel.addEventListener('change', () => store.update((dd) => P.setAccountKind(dd.payments, a.itemId, kindSel.value)));
      list.append(
        h(
          'li',
          { class: 'edit-row acct-edit' },
          h('span', { class: 'edit-name' }, it ? it.name : '—', h('small', { class: 'edit-sub', text: cat ? cat.name : '' })),
          kindSel,
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': '上へ', disabled: i === 0, onClick: () => store.update((dd) => P.moveAccount(dd.payments, a.itemId, -1)) }, icon('up')),
          h(
            'button',
            { type: 'button', class: 'icon-btn', 'aria-label': '下へ', disabled: i === p.accounts.length - 1, onClick: () => store.update((dd) => P.moveAccount(dd.payments, a.itemId, 1)) },
            icon('down')
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'icon-btn',
              'aria-label': `${it ? it.name : ''}を支払いで使わない`,
              onClick: async () => {
                const ok = await confirmDialog({
                  title: `「${it ? it.name : ''}」を支払いで使わないようにしますか?`,
                  message: ['月末記録の項目と金額はそのまま残ります。', 'この口座を指していた支払い・入金は「口座なし」になります。'],
                  okLabel: '外す',
                });
                if (ok) store.update((dd) => P.unlinkAccount(dd, a.itemId), { backup: '口座を外す' });
              },
            },
            icon('close')
          )
        )
      );
    });
    if (!p.accounts.length) list.append(h('li', { class: 'edit-row edit-empty', text: 'まだありません。下の一覧から追加してください。' }));

    const candidates = h('div');
    for (const g of MM.groups(d.monthly)) {
      const items = g.items.filter((it) => !linked.has(it.id));
      if (!items.length) continue;
      candidates.append(
        h('h3', { class: 'sp-title', text: g.category.name }),
        h(
          'ul',
          { class: 'edit-list' },
          items.map((it) =>
            h(
              'li',
              { class: 'edit-row' },
              h('span', { class: 'edit-name', text: it.name }),
              btn('追加', {
                size: 'small',
                icon: 'plus',
                onClick: () => {
                  const kind = /現金|財布|手元/.test(it.name) ? 'cash' : 'bank';
                  if (store.update((dd) => P.linkAccount(dd, it.id, kind))) toast(`「${it.name}」を口座に追加しました`);
                },
              })
            )
          )
        )
      );
    }
    if (!candidates.childNodes.length) candidates.append(h('p', { class: 'hint', text: '追加できる項目はありません。' }));

    container.append(
      h('section', { class: 'card edit-card' }, h('h2', { class: 'card-title card-title-pad', text: '支払いで使う口座' }), list),
      h('section', { class: 'card' }, h('h2', { class: 'card-title', text: '月末記録の項目から追加' }), candidates),
      h('div', { class: 'button-row' }, btn('新しい口座を作る', { icon: 'plus', onClick: createAccountFlow }))
    );
  }

  async function createAccountFlow() {
    const d = store.get();
    if (!d.monthly.categories.length) {
      toast('先に月末記録で区分を作ってください', { type: 'error' });
      return;
    }
    const name = await promptDialog({ title: '新しい口座', label: '口座の名前(月末記録にも項目として追加されます)', placeholder: '例:〇〇銀行 普通', okLabel: '次へ', maxLength: P.NAME_MAX });
    if (!name) return;
    const cash = d.monthly.categories.find((c) => c.id === 'cat_cash') || d.monthly.categories[0];
    actionSheet({
      title: `「${name}」の種類`,
      description: `月末記録の「${cash.name}」に項目を追加します。`,
      actions: P.KINDS.map((k) => ({
        label: k.label,
        onSelect: () => {
          if (store.update((dd) => P.createAccount(dd, cash.id, name, k.id))) toast(`「${name}」を作りました`);
        },
      })),
    });
  }

  // ---------------------------------------------------------------
  // 登録
  // ---------------------------------------------------------------

  function needsAttention() {
    const d = store.get();
    if (!d || !d.payments) return false;
    if (d.payments.notice) return true;
    const w = P.warnings(d, d.payments.month);
    // 引落後予想がマイナスの口座と、完全に未入力の支払い・入金予定
    return w.shortAccounts.length > 0 || w.missingAmount.length > 0 || w.missingIncome.length > 0;
  }

  MT.views = MT.views || {};
  MT.views.payments = { render: renderOverview, needsAttention, tabBadge: () => (MT.cardUI ? MT.cardUI.tabBadge() : null) };
  MT.paymentsView = { head };
  MT.views['payments/bills'] = { render: renderBills, tab: 'payments' };
  MT.views['payments/income'] = { render: renderIncome, tab: 'payments' };
  MT.views['payments/history'] = { render: renderHistory, tab: 'payments', unmount: () => MT.paymentsChart.destroy() };
  MT.views['payments/accounts'] = { render: renderAccounts, tab: 'payments' };

  // 月替わり:起動時・画面に戻ったとき・データが変わったときに確認する
  MT.maintenance = MT.maintenance || [];
  MT.maintenance.push(() => {
    const d = store.get();
    if (!d.payments || !(d.payments.month < U.currentYM())) return null;
    let res = null;
    store.update((dd) => {
      res = P.rollover(dd);
    });
    return res ? `${U.ymLabel(res.month)}分の支払いを締めて、履歴に保存しました` : null;
  });
})(window);
