# 給料日より前の引き落とし日は来月の分・済を下に 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 給料日を設定でき、給料日より前の引き落とし日の支払いを「来月◯日」と出して期日の注意を出さない。支払いの一覧で済を下にする。

**Architecture:** 判定は `js/features/payments/model.js`(`MT.paymentsModel`)に置き、`node --test` で確かめる。画面(`views.js`・設定)はそれを使うだけ。給料日は `payments.payday` に持ち、データの版を 18 に上げる。

**Tech Stack:** ビルドなしの静的 PWA(素の JavaScript)。テストは `node --test`。

**Spec:** `docs/superpowers/specs/2026-11-30-payday-due-design.md`

## Global Constraints

- 実際の金額・口座名・カード名・銀行名・お店の名前・個人の名前を、コード・テスト・README に入れない。テストは架空のデータだけ
- データは localStorage のみ。データの形を変えるときは schemaVersion を上げ、既存データを壊さない
- `APP_VERSION`・`index.html` の `?v=`・`sw.js` の `VERSION` をそろえる
- 画面の言葉は、やさしい日本語

## Review Focus

1. 引き落とし日が末日(31)で、30 日までの月:末日の当日に「あと1日」と出さない(その月の最後の日として数える)(Task 1 のテスト)
2. 給料日が末日(31):31 日より前の日は全部「来月◯日」、末日は今月(Task 1 のテスト)
3. 管理している月が今月でないとき(締めの前など):給料日より前は「来月◯日」、それ以外は日付だけ(Task 1 のテスト)
4. 済の行を外す(未済に戻す)と、上に戻る(Task 1 の並びのテストで、done を切り替えて確かめる)
5. 給料日を「なし」に戻すと、いまと同じ表示(Task 1 のテスト)

---

### Task 1: 給料日・期日の判定・済を下にする並び(v18)

**Files:**
- Modify: `js/features/payments/model.js`(create・normalize・移行・export)
- Modify: `js/core/store.js`(`SCHEMA_VERSION` 18、移行の一覧のコメント)
- Test: `tests/payments.test.js`

**Interfaces:**
- Produces:
  - データ:`payments.payday`(1〜31 の整数、または null)。create は null、normalize は 1〜31 の整数以外を null
  - `P.setPayday(p, day: number|null) -> boolean`(1〜31 か null だけ受け付ける)
  - `P.dueStatus(b, ym: string, today: Date, payday: number|null) -> { label: string, state: 'unset'|'next'|'past'|'today'|'soon'|'plain' }`
    - 引き落とし日なし → `{ label: '日付未定', state: 'unset' }`
    - 表示の日:31 は「末日」、それ以外は「◯日」
    - `payday` があり、引き落とし日 < `payday` → `{ label: '来月' + 表示の日, state: 'next' }`(済でも、今月でなくても同じ)
    - 済、または `ym` が `today` の月でない → `{ label: 表示の日, state: 'plain' }`
    - 残りの日 = min(引き落とし日, その月の日数) − 今日の日:< 0 → `past`(「・期日を過ぎています」を足す)、0 → `today`(「・今日」)、≤ 3 → `soon`(「・あと◯日」)、それ以外 → `plain`
  - `P.doneLast(items: Array<{done}>) -> Array`:未済を先、済を後に。それぞれの中は元の順(新しい配列を返す)
  - 移行:`addMigration(17, d => { payments.payday = null; schemaVersion = 18 })`

- [ ] **Step 1: 失敗するテストを書く**(`tests/payments.test.js`)
  - `test('給料日:より前の引き落とし日は来月の分。期日の注意を出さない')`
    - `const t = new Date(2026, 10, 20)`(11/20)、`ym = '2026-11'`
    - 給料日 null:`dueStatus({dueDay:10}, ym, t, null)` → `{label:'10日・期日を過ぎています', state:'past'}`、`dueDay 20` → `'20日・今日'`、`22` → `'22日・あと2日'`、`27` → `'27日'`/`plain`、dueDay null → `日付未定`
    - 給料日 25:`10` → `{label:'来月10日', state:'next'}`(済でも同じ)、`27` → `'27日'`/`plain`、`11/26` に `27` → `'27日・あと1日'`、`11/28` に `27` で未済 → `past`
    - 給料日 31(末日):`30` → `'来月30日'`、`31` → `'末日'`(11/20)
    - 末日:`today = 11/30` に `dueDay 31` → `'末日・今日'`(30 日までの月)
    - 今月でない `ym = '2026-10'`:`10`(給料日 25)→ `'来月10日'`、`27` → `'27日'`
    - `setPayday(p, 25)` → true・`p.payday === 25`。`setPayday(p, 0)`・`(p, 32)`・`(p, '25')` → false。`setPayday(p, null)` → true で null
  - `test('支払いの一覧:済は下、未済は上。それぞれの中は元の順')`:`doneLast([{id:'a',done:true},{id:'b'},{id:'c',done:true},{id:'d'}]).map(x=>x.id)` → `['b','d','a','c']`。`b` を done にすると `['d','a','b','c']`。元の配列は変えない
  - `test('v17 のデータを開くと、給料日は空(いまと同じ)')`:v17 の形から `store.prepare` → `schemaVersion === store.SCHEMA_VERSION`(>= 18)、`payments.payday === null`
- [ ] **Step 2: 失敗を確かめる**:`node --test tests/payments.test.js` → 新しい 3 件が失敗
- [ ] **Step 3: 作る**(上の Interfaces のとおり)
- [ ] **Step 4: 通るのを確かめる**:`node --test` → 全部成功
- [ ] **Step 5: コミット**

### Task 2: 画面(期日の表示・済を下に・給料日の設定)

**Files:**
- Modify: `js/features/payments/views.js`(`dueText` を `P.dueStatus` に、`renderBills` の並び、見出しの横の文)
- Modify: `js/features/settings/view.js`(「支払い」のカード)

**Interfaces:**
- Consumes:`P.dueStatus`・`P.doneLast`・`P.setPayday`
- 表示の色:`past` → `is-warn`、`today`・`soon` → `is-soon`、ほか → なし(いまと同じ)
- 一覧:`P.doneLast([...bills.map(b=>({row:'bill',x:b,done:b.done})), ...specials…])` の順で行を作る(未済の支払い → 未済の特別支出 → 済の支払い → 済の特別支出)
- 見出しの横:給料日があれば「引き落とし日順・給料日 25日より前は来月の分」(末日なら「給料日 末日より前…」)
- 設定:「支払い」のカードに「給料日」の選択(`なし`・`1日`〜`30日`・`末日`)と、説明「給料日より前に引き落とされる支払いは、来月の分として表示します(その月の分は前の月の給料で確保済みとして、期日の注意を出しません)」。変えると `store.update(d => P.setPayday(d.payments, v))`

- [ ] **Step 1: 画面の確かめの手順を先に書く**(ローカルで架空のデータ):給料日 25 を設定 → 支払いの一覧で 10 日の支払いが「来月10日」で `is-warn` なし、27 日はいまと同じ。済にした行が一番下へ、外すと上へ。設定に「支払い」のカード。はみ出しなし・「null」の文字なし・エラーなし
- [ ] **Step 2: その確かめが、作る前は失敗するのを見る**
- [ ] **Step 3: 作る**
- [ ] **Step 4: 確かめが通るのを見る**(iPhone 13 ライト・ダーク、iPhone SE)
- [ ] **Step 5: コミット**

### Task 3: 仕上げとマージ

**Files:**
- Modify: `js/core/store.js`・`index.html`・`sw.js`(版を `2026.11.30-1` に)
- Modify: `README.md`(支払い管理の計算ルール・データ構造 v18・移行の一覧・テストの件数・確かめる一覧)
- Modify: `docs/wishlist.md`(この作業を「済み」へ)

- [ ] **Step 1: 版・README・リストを直す**
- [ ] **Step 2: `node --test` が全部成功**
- [ ] **Step 3: 全 30 画面 × iPhone 13/SE × ライト/ダークで問題なし**
- [ ] **Step 4: 差分に実際のデータが無いか確かめる**
- [ ] **Step 5: コミット・プッシュ・PR・マージ**
