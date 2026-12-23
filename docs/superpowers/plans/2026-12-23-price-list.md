# ポケカ在庫:価格リストの貼り付け 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 買取店の買取額一覧の文字を貼り付け、在庫の商品の相場の記録にまとめて入れる(名前が同じなら自動、似ているだけなら確認して覚える)。

**Architecture:** 読み取り・照らし合わせ・保存は `js/features/inventory/model.js`(`MT.inventoryModel`)。画面は `js/features/inventory/forms.js`(貼り付けのシート)と `views.js`(入口のボタン)。覚えた合わせ方は `inventory.settings.priceAliases` に持ち、データの版を 20 に上げる。

**Tech Stack:** ビルドなしの静的 PWA(素の JavaScript)。テストは `node --test`。

**Spec:** `docs/superpowers/specs/2026-12-23-price-list-design.md`

## Global Constraints

- 実際の金額・店名・個人の名前を、コード・テスト・README に入れない。テストは架空のデータだけ(「架空カードショップ」「架空ボックスA」など)
- データは localStorage のみ。金額は円の整数。データの形を変えるので schemaVersion を上げ、既存データを壊さない
- `APP_VERSION`・`index.html` の `?v=`・`sw.js` の `VERSION` をそろえる
- 子要素に null が入りうるときは `MT.ui.add` / `h` を使う
- 画面の言葉は、やさしい日本語

## Review Focus

1. 「ブラックボルト」と「ブラックボルト デラックス」のように、一覧の名前が在庫の名前を含むだけ:自動で入れず確認に回す(Task 1 のテスト)
2. 同じ一覧を 2 回保存:同じ日・同じ買取店の相場は置き換わり、記録が二重にならない(Task 1 のテスト)
3. 覚えた合わせ方の先の商品を消した:合わせ方も消え、次は確認に戻る(Task 1 のテスト)
4. 日付の行が無い一覧:今日の日付(Task 1 のテスト)
5. 価格の桁区切りが無い・全角の数字やコロン(「12800円」「１２，８００円」「名前:」):読める(Task 1 のテスト)

---

### Task 1: 読み取り・照らし合わせ・保存(在庫のモデル、v20)

**Files:**
- Modify: `js/features/inventory/model.js`(create・normalize・finalize・移行・export)
- Modify: `js/core/store.js`(`SCHEMA_VERSION` 20、移行の一覧のコメント)
- Test: `tests/inventory.test.js`

**Interfaces:**
- Produces:
  - `settings.priceAliases: { [priceKey(一覧の名前)]: 在庫の id | '' }`('' は「入れない」)
  - `I.priceKey(name: string) -> string`:NFKC・小文字・空白を除く
  - `I.parsePriceList(text: string, today: string) -> { store: string, date: string, rows: Array<{ name, price }>, unlisted: number }`
    - 行(NFKC のあと):`名前 [:] 価格 円`(価格は桁区切りあり・なし)。後ろの前回比は使わない
    - `名前 [:] 掲載なし` → `unlisted` に数える
    - 価格の行でない行:最初の `YYYY/M/D`(`/` `年` `.` `-`)を日付に、日付の無い「買取」を含む最初の行の「買取」より前を買取店に
    - 日付が無ければ `today`
  - `I.matchPriceList(inv, rows) -> Array<{ name, price, kind: 'auto'|'skip'|'check'|'none', itemId: string|null, why: 'same'|'alias'|null, cands: string[] }>`
    - 覚えた合わせ方があり、その商品がある → `auto`(why `alias`)。`''` → `skip`
    - 名前の `priceKey` が同じ商品 → `auto`(why `same`)
    - 似ている商品(どちらかがもう片方を含む・3 文字以上、または 2 文字ずつの重なりの度合い ≥ 0.6)があれば `check`、`cands` は似ている順
    - ほか `none`
  - `I.applyPriceList(inv, { store, date, rows: Array<{ name, price, itemId: string|null, remember?: string }> }) -> number`
    - `itemId` のある行の相場を `date`・`store` で入れる。同じ商品・同じ日・同じ買取店があれば置き換える。入れた数を返す
    - `remember` が文字列(商品 id か '')なら、その名前の合わせ方を覚える
  - `I.removePriceAlias(inv, key: string) -> boolean`
  - finalize:無い商品を指す合わせ方を消す
  - 移行:`addMigration(19, d => { inventory.settings.priceAliases = {}; schemaVersion = 20 })`

- [ ] **Step 1: 失敗するテストを書く**(`tests/inventory.test.js`)
  - `test('価格リスト:買取店・日付・行・掲載なしを読む')`:架空の一覧(「架空カードショップ 本店 買取額一覧」「2026/12/23 …」「架空ボックスA：16,000円（-3,000円）」「架空ボックスB:18000円」「架空ボックスＣ：１２，８００円（±0）」「架空ボックスE：掲載なし」)→ store `架空カードショップ 本店`、date `2026-12-23`、rows 3 件の値、unlisted 1。日付の無い一覧 → `today`
  - `test('価格リスト:同じ名前は自動、似ているだけは確認、無いものは在庫に無い')`:在庫「架空ボックスA」「架空ボックスBシュリンク付き」「架空ボックスC」→ 「架空ボックス A」(空白違い)は auto/same、「架空ボックスA デラックス」は check(cands 先頭 A)、「架空ボックスB」は check、「架空ボックスZ」は none
  - `test('価格リスト:保存すると相場に入り、同じ日・同じ買取店は置き換え、選んだことを覚える')`:A を 16000 で保存 → `latestPrice` が 16000・store つき。同じ日・同じ店で 15000 → 記録は 1 件で 15000。B を `remember` つきで保存 → 次の `matchPriceList` で auto/alias。デラックスを `remember: ''` → skip。`removePriceAlias` で消すと check に戻る。B の商品を消す → finalize で合わせ方が消える
  - `test('v19 のデータを開くと、覚えた合わせ方は空')`
- [ ] **Step 2: 失敗を確かめる**:`node --test tests/inventory.test.js`
- [ ] **Step 3: 作る**
- [ ] **Step 4: 通るのを確かめる**:`node --test`
- [ ] **Step 5: コミット**

### Task 2: 画面(貼り付けのシート・入口)

**Files:**
- Modify: `js/features/inventory/forms.js`(`openPriceListSheet`)
- Modify: `js/features/inventory/views.js`(在庫の画面に「価格リストを貼り付け」)
- Modify: `css/style.css`(`.pl-*`。サンプルと同じ)

**Interfaces:**
- Consumes:Task 1 のすべて
- シートの流れ(サンプル https://claude.ai/artifact/QniEK6Nquox3FhE3HcSZuW と同じ):文字の欄 →「読み取る」→ 買取店・日付(直せる)→「入れる」(在庫名・理由・前回の相場との差)→「確認してください」(選ぶ欄:「選んでください(今回は入れない)」・候補・ほかの在庫・「入れない(次からも)」)→「在庫に無い」(たたむ。選べる)→ 掲載なしの数 →「覚えた合わせ方」(たたむ。消せる)→「相場に入れる(◯件)」
- 保存:`store.update(d => I.applyPriceList(d.inventory, …))` → `toast('◯件の相場を入れました')`

- [ ] **Step 1: 画面の確かめの手順を先に書く**(ローカル・架空のデータ):貼り付けて読み取る → 自動の行・確認の行が出る → 確認の行を選んで保存 → 在庫の相場が変わる → もう一度開くと覚えた行は自動。はみ出し・「null」・エラーなし
- [ ] **Step 2: 作る前は失敗するのを見る**
- [ ] **Step 3: 作る**
- [ ] **Step 4: 通るのを見る**(iPhone 13 ライト・ダーク、iPhone SE)
- [ ] **Step 5: コミット**

### Task 3: 仕上げとマージ

**Files:**
- Modify: `js/core/store.js`・`index.html`・`sw.js`(版を `2026.12.23-1` に)
- Modify: `README.md`(価格リストの貼り付け・データ構造 v20・移行の一覧・テストの件数・確かめる一覧)
- Modify: `docs/wishlist.md`

- [ ] **Step 1: 版・README・リストを直す**
- [ ] **Step 2: `node --test` が全部成功**
- [ ] **Step 3: 全画面の確かめ・キーボードの確かめ(確かめの手順は前の機械に置いていたので、作り直す)**
- [ ] **Step 4: 差分に実際のデータが無いか確かめる**
- [ ] **Step 5: コミット・プッシュ・PR・マージ**
