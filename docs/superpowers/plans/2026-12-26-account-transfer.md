# 支払い:口座の余りを足りない口座へ回す振り分け 実装計画

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 自動振り分けで、足りている口座の余り(もともとある残高も含む)を足りない口座へ回す。「移動した」で両方の現在残高を動かす。

**Architecture:** 計算は `js/features/payments/model.js`(`MT.paymentsModel`)。振り分けの行に、入金からの行 `{ incomeId, accountId, amount }` と並べて、口座からの行 `{ fromId, accountId, amount }` を持つ。画面は `views.js`(振り分けのカード・口座の一覧)と `forms.js`(振り分けを直すシート・移動した)。

**Tech Stack:** ビルドなしの静的 PWA。テストは `node --test`。

**Spec:** `docs/superpowers/specs/2026-12-25-account-transfer-design.md`

## Global Constraints

- 実際の金額・口座名・銀行名をコード・テスト・README に入れない。テストは架空のデータだけ
- データは localStorage のみ。金額は円の整数。schemaVersion を 21 に上げ、既存データを壊さない
- `APP_VERSION`・`index.html` の `?v=`・`sw.js` の `VERSION` をそろえる

## Review Focus

1. 余りがちょうど 1,000 円の倍数:1,000 円は残す(30,000 → 29,000 を回す)。1,000 円以下は回さない(Task 1)
2. 優先振込先のある入金でその口座の不足が埋まる:その口座へ余りを回さない(Task 1)
3. 残高が未入力の口座:余りなし(Task 1)
4. 手動で直したあと、出す側・入れる側の口座が外された:その行は消える(Task 1)
5. 「移動した」のあと:両方の残高が動き、自動ならその行は計算し直しで消える。手動ならその行を消す(Task 1)

---

### Task 1: 計算(model.js)と v21

**Interfaces(Produces):**
- `P.spareOf(p, ym) -> Map<accountId, number>`:回せる額。余り s = 現在残高 − 引き落とし(未済)。s > 1,000 なら `ceil(s / 1000) * 1000 − 1000`、ほかは 0
- `P.autoPlan(p, ym)`:行は `{ incomeId, accountId, amount }` か `{ fromId, accountId, amount }`。順番:①優先振込先のある入金 → その口座の不足 ②口座の余り → 足りない口座(口座の並び順に埋める。出どころは回せる額の多い口座から)③入金(優先振込先のあるものが先)→ 足りない口座、優先振込先のある入金の残りはその口座へ
- `P.planSummary(p, ym)`:`outByAccount: Map<accountId, number>` を足す(口座から出す額)。`byAccount` は入る額(入金と口座から)
- `P.accountRows(d, ym)`:行に `outgoing` を足し、`after = 残高 + incoming − outgoing − 引き落とし`
- `P.setTransfer(p, ym, fromId, accountId, amount)`:手で直す(自動なら提案を写して手動に)。0 か null で消す
- `P.markTransferDone(p, ym, fromId, accountId, amount, today) -> { from: {before, after}, to: {before, after} } | null`:出す側から引き、入れる側に足す(未入力は 0 として)。手動ならその行を消す
- normalize・finalize:`fromId` の行も残す(口座が無い・出す側と入れる側が同じ行は消す)
- 移行:`addMigration(20, d => { d.schemaVersion = 21 })`

- [ ] テストを先に書く(`tests/payments.test.js`):回せる額の切り捨て、①〜③の順番、優先振込先で埋まる口座へは回さない、引落後予想(出す側は引く)、移動した(自動・手動)、手で直す、読み込みの点検、v20 から開ける
- [ ] 失敗を確かめる → 作る → `node --test` が全部成功 → コミット

### Task 2: 画面

- 振り分けのカード:説明の文、口座ごとに「◯◯の残高 から」(入る)・「◯◯ へ −」(出す)、口座からの行に「移動した」(確認してから `markTransferDone`)
- 口座の一覧(概要):「ほかの口座へ −◯」
- 振り分けを直すシート:出どころに入金と「◯◯の残高」を選べる。口座からの行は `setTransfer`
- 確かめ:架空のデータで、提案 → 移動した → 残高が動いて行が消える、手で直す。iPhone 13 ライト・ダーク、SE。全画面

### Task 3: 仕上げ

- 版 `2026.12.26-1`、README(機能の表・計算ルール・データ構造 v21・移行・テストの件数・確かめる項目)、追加したいことリスト
- `node --test`、全画面、差分に実データが無いか → コミット → PR → マージ
