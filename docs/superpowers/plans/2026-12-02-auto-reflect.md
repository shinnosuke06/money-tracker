# 開いたときに今月の列へ自動で反映・「未確定有」 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 開いたとき・戻ったとき・価格の更新のあとに、資産の評価額と含み損益を月末記録の今月の列へ自動で書き、価格の無い銘柄を含む行には赤字の「未確定有」を出す。

**Architecture:** 判定は `js/features/assets/model.js`(`reflectPlan` の行に `missing`、`autoReflectPlan`・`autoReflect`・`reflectMissingItems`)。呼び出しは `js/features/assets/auto.js`(端末ごとの設定)と、価格の更新のあと。表示は `js/features/monthly/view.js`。

**Tech Stack:** ビルドなしの静的 PWA(素の JavaScript)。テストは `node --test`。

**Spec:** `docs/superpowers/specs/2026-12-02-auto-reflect-design.md`

## Global Constraints

- 実際の金額・証券会社名・個人の名前を、コード・テスト・README に入れない。テストは架空のデータだけ
- データの形は変えない(schemaVersion は 19 のまま)。端末ごとの設定は `U.prefs`
- `APP_VERSION`・`index.html` の `?v=`・`sw.js` の `VERSION` をそろえる
- 画面の言葉は、やさしい日本語

## Review Focus

1. 月の初日に開いた:前の月の列は変えず、新しい月の列を作ってそこに書く(Task 1 のテスト)
2. 価格がまだ 1 つも取れていない(価格取得の URL が無いなど):何も書かず、反映先の行は全部「未確定有」(Task 1 のテスト)
3. 読み取り専用(新しい版のデータを開いた)のときは書かない(Task 2 の呼び出し側で `isReadOnly` を見る)
4. 手で今月の値を直した反映先の行は、次に開いたときに資産の値で書き直される(反映先にした行は自動の行、という決まり。README に書く)
5. 反映先が 1 つも無いとき:何もしない・列も作らない(Task 1 のテスト)

---

### Task 1: 自動の反映と「未確定有」の判定(資産のモデル)

**Files:**
- Modify: `js/features/assets/model.js`
- Test: `tests/assets.test.js`

**Interfaces:**
- Produces:
  - `reflectPlan(d, ym)` の各行に `missing`(その行のもとのまとまりの、価格の無い銘柄の数)
  - `A.autoReflectPlan(d, now: Date) -> { ym, changes: Array<plan row>, skipped: string[] }`:今月(`U.currentYM(now)`)の予定のうち、`missing === 0` で合計の行でなく、値が違うか確認済みでない行が `changes`。`missing > 0` の行の名前が `skipped`
  - `A.autoReflect(d, now: Date) -> { written: number, created: boolean, skipped: string[] }`:`changes` が無ければ何もしない。あれば、今月の列が無ければ `MM.addMonth(…, { copy: true })` で作り(`created: true`)、`MM.setValue(…, U.todayStr(now))` で書く
  - `A.reflectMissingItems(d) -> Set<itemId>`:今月の予定で `missing > 0` の行の項目

- [ ] **Step 1: 失敗するテストを書く**:`test('開いたときの自動の反映:今月の列だけ書く・無ければ作る・価格の無い行は書かない')`(fixture の 証券A・証券B、価格の無い銘柄が 1 つある)
  - 反映先が無い → `autoReflect` が `{ written: 0, created: false }`、今月の列も作られない
  - 反映先(評価額・含み損益)を足し、前の月(10 月)に値を入れておく。`now = 2026-11-05` → 11 月の列が作られ(`created: true`)、反映先の行に予定の値。10 月の値はそのまま
  - もう一度 → `written: 0`(変わらない)
  - 価格の無い銘柄を含むまとまりの行は書かれず、`skipped` にその名前。`reflectMissingItems` がその項目を含み、ほかは含まない
  - 価格を全部消す → 何も書かれず、反映先の行は全部 `reflectMissingItems` に入る
  - 合計の行を反映先にしていても書かない(`changes` に入らない)
- [ ] **Step 2: 失敗を確かめる**:`node --test tests/assets.test.js`
- [ ] **Step 3: 作る**
- [ ] **Step 4: 通るのを確かめる**:`node --test`
- [ ] **Step 5: コミット**

### Task 2: 呼び出し・設定・表の「未確定有」

**Files:**
- Modify: `js/features/assets/auto.js`(`maybeReflect`、開いたとき・戻ったとき)
- Modify: `js/features/assets/views.js`(価格の更新のあとに `maybeReflect`)
- Modify: `js/features/assets/forms.js`(反映先の設定に「開いたときに自動で反映する(この端末)」)
- Modify: `js/features/monthly/view.js`(行・たたんだ見出し・表の下の説明に「未確定有」)
- Modify: `css/style.css`(`.badge-unconfirmed`:赤字)

**Interfaces:**
- Consumes:`A.autoReflectPlan`・`A.autoReflect`・`A.reflectMissingItems`
- `MT.assetsAuto.maybeReflect() -> void`:端末の設定(`U.prefs` の `assetsAutoReflect`、はじめは true)がオフ・読み取り専用・`changes` が無いなら何もしない。あれば `store.update(d => A.autoReflect(d, new Date()))`。列を作ったときだけ `toast('<月>の列を作り、資産の金額を入れました')`
- `MT.assetsAuto.reflectEnabled()`・`setReflectEnabled(on)`

- [ ] **Step 1: 画面の確かめの手順を先に書く**(ローカル・架空のデータ):反映先を設定して開き直すと今月の列に値が入る。前の月は変わらない。価格の無い銘柄を含む行に赤字の「未確定有」(たたんだ見出しにも)。設定のチェックを外すと書かない。はみ出し・「null」・エラーなし
- [ ] **Step 2: 作る前は失敗するのを見る**
- [ ] **Step 3: 作る**
- [ ] **Step 4: 通るのを見る**(iPhone 13 ライト・ダーク、iPhone SE)
- [ ] **Step 5: コミット**

### Task 3: 仕上げとマージ

**Files:**
- Modify: `js/core/store.js`・`index.html`・`sw.js`(版を `2026.12.02-1` に)
- Modify: `README.md`(自動の反映・「未確定有」・テストの件数・確かめる一覧)
- Modify: `docs/wishlist.md`

- [ ] **Step 1: 版・README・リストを直す**
- [ ] **Step 2: `node --test` が全部成功**
- [ ] **Step 3: 全 30 画面 × iPhone 13/SE × ライト/ダーク、キーボードの確かめ**
- [ ] **Step 4: 差分に実際のデータが無いか確かめる**
- [ ] **Step 5: コミット・プッシュ・PR・マージ**
