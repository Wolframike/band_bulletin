# Band Bulletin

バンドサークルの部員プロフィール掲示板。部員が「演奏できる楽器と修練度」「やりたい／興味ありのアーティスト」を登録し、他の部員が閲覧・検索できる。

- 閲覧：URL を知っていれば誰でも（ログイン不要）
- 登録・編集：慶應の Google アカウント（@keio.jp）でログインした本人のみ
- 運用費：0円（Google Apps Script + Google スプレッドシート）

## 現在の状態

**Phase 1（データベース・バックエンド）**。いまの画面は検証用で、掲示板・プロフィール編集の画面はまだない。

- 2026-12-10：`docs/setup.md` の手順1〜9が完了し、検証用の画面を公開した。
- 2026-12-16：Phase 0（認証方式の技術検証）を終え、OAuth 方式で進めることにした。結果は [docs/phase0-checklist.md](docs/phase0-checklist.md) を参照。
- 2026-12-16：Phase 1 のサーバー側（プロフィールの保存・掲示板の取得）をバージョン5としてデプロイした。画面（Phase 2・3）はまだ無い。
- 2026-12-16：Phase 2 のプロフィール編集画面（Material Design 3）をバージョン6としてデプロイした。
- 2026-12-17：Phase 3 の掲示板（部員一覧・アーティスト別・1人の詳細）をバージョン7としてデプロイした。開くと部員一覧が出る。
- 2026-12-17：アーティスト名の入力候補から本人の登録分を除く修正を、バージョン8としてデプロイした。
- 2026-12-17：`Blacklist` シート（ADR-009）と、セキュリティ監査の指摘の修正（ADR-010）を、バージョン9としてデプロイした。
  - デプロイの直後、1分ほどは前のバージョンの画面が出ることがあった（観察した挙動）。確認は少し待ってから行う。
- URL などは下の「管理対象の所在」に記載している。

## 構成

```
ブラウザ ──(閲覧・API呼び出し: google.script.run)──▶ GAS Webアプリ（運営アカウントとして実行）
   │                                                    │
   └─(ログイン: Google OAuth/OIDC)─▶ Google ─(code)─▶  ├─ UrlFetchApp → Google トークンエンドポイント
                                                        ├─ CacheService（ログイン開始情報・セッション）
                                                        └─ Spreadsheet（データベース、非公開）
```

認証方式の詳細と根拠は [docs/decisions.md](docs/decisions.md) を参照。

## ディレクトリ構成

```
src/                 GAS に反映されるコード（clasp の rootDir）
  appsscript.json    マニフェスト（タイムゾーン・権限・Webアプリ設定）
  Main.js            doGet（画面の入口）
  Auth.js            ログイン・セッション（認証方式を差し替えるときはここ）
  Profile.js         本人のプロフィールの取得・保存、入力の検証
  Board.js           掲示板（公開してよい項目だけを返す）
  Settings.js        Settings シート（管理者が変える設定）
  Store.js           Spreadsheet の読み書き（見出し名で列を探す・数式として解釈させない）
  Config.js          設定値・入力の上限・Script Properties の読み出し
  Util.js            共通処理（エラー処理・ロック・レート制限など）
  Index.html         画面（デザインは Material Design 3。docs/decisions.md ADR-007）
  MaterialWeb.html   画面の部品（Material Web）をまとめた生成ファイル。手で編集しない
tools/               開発用（MaterialWeb.html の作り方。GAS には反映しない）
test/                ローカルテスト（Node.js 標準機能のみ）
docs/
  setup.md           初回構築・作り直しの手順
  decisions.md       設計判断の記録
  phase0-checklist.md
```

## Spreadsheet（データベース）

- `Profiles`・`Settings`・`Blacklist` シートは、最初にプロフィールが保存されたときに自動で作られる。手作業の初期化は要らない。
- 列は見出し名で探すので、並べ替えやメモ用の列の追加をしてもよい。**見出しの名前は変えないこと。**
  - 特に `UserId` と `Email` は非公開の列である。見出しを消したり、ほかの列の見出しを貼り付けたりすると、掲示板と保存が「見出しが足りません」「見出しが重複しています」のエラーで止まる（非公開の値を公開しないため）。見出しを元に戻せば直る。
- 各列の意味と、データの形を決めた理由は [docs/decisions.md](docs/decisions.md) の ADR-005 を参照。
- Phase 0 で使った `Phase0Test` シートは、今は使っていない。削除してよい。

### プロフィールの管理（管理者）

- **不適切なプロフィールを掲示板から外す**：`Profiles` シートの、その行の `HiddenByAdmin` を TRUE にする。本人は解除できない。
  - 掲示板に戻すときは FALSE にする。空欄にすると、非表示のままになる。
- **プロフィールを消す**：その行を削除する。本人が再びログインして保存すれば、新しい行が作られる。
  - 部員の保存と同時に行を削除すると、まれに他の人の行を上書きすることがある。掲示板から外すだけなら、削除ではなく `HiddenByAdmin` を使う。
- `Published` は本人の公開設定である。管理者が FALSE にしても、本人が公開に戻せる。
- **ある部員を、アドレスで掲示板に出さないようにする**：`Blacklist` シートの「メールアドレス」の列に、その部員の慶應のアドレスを書く。「メモ」は自由に使ってよい。
  - 本人の公開設定や `HiddenByAdmin` にかかわらず出なくなる。本人が保存し直しても、本人が登録し直しても出ない。
  - 本人の編集画面には「管理者の判断で掲示板に表示されていません」と出る。ログインと編集はできる。
  - アドレスの行を消せば戻る。大文字・小文字、全角・半角、前後の空白の違いは区別しない。
  - 照合するのは、その部員が最後に保存したときのアドレスである。アドレスが変わった部員は、新しいアドレスで保存すると再び出るので、新しいアドレスも書き足す。
  - 1行目の見出し（「メールアドレス」「メモ」）は消さないこと。見出しが壊れていると、掲示板と保存が止まる（出すべきでない人を出さないため）。

### Settings シート

- 「項目」「値」「説明」の3列である。値だけを変える。
- 修練度の説明（Lv.1〜Lv.5）は、ここで変えると掲示板に反映される。
  - コード（`src/Settings.js`）の初期値は、シートに項目が無いときだけ書き足される。コードの初期値を変えても、すでにあるシートの値は変わらない。
- 年次リセット・追加リセット日時は Phase 4 で実装する。それまでは、値を変えても動作は変わらない。

## ローカルでのテスト

```sh
npm test
```

テストに外部パッケージは使っていない（`npm install` なしで動く）。`test/gas-harness.js` が GAS のサービスを模擬する。実機での確認の代わりにはならない。

画面（`src/Index.html`）の処理は、`<script id="bb-core">` の部分だけを `test/client.test.js` が取り出して確かめる。サーバーと同じ規則（上限・禁止文字・比較用のキー）であることもここで確かめる。画面の表示と操作そのものは、実機で確認する。

## 画面の部品（Material Web）を作り直す

`src/MaterialWeb.html` は生成ファイルである。部品を足すときや、版を上げるときだけ作り直す。

```sh
npm install                # 開発用の依存パッケージ（版は package.json で固定）
npm run build:material     # tools/material-web.entry.js に並べた部品を src/MaterialWeb.html にまとめる
npm test                   # 版が package.json と一致しているかも確かめる
```

画面の見た目は、サーバーなしのプレビューで確かめられる：`node test/preview.js <出力先.html>` で作ったファイルを、ローカルの HTTP サーバー経由でブラウザで開く。部員一覧から始まり、「プロフィール」で編集画面になる（状況は URL の `#new` `#conflict` `#empty` などで選ぶ。詳しくは test/preview.js の先頭）。

## 構築・デプロイ

[docs/setup.md](docs/setup.md) を参照。

## 管理対象の所在

すべてサークル運営用の一般Googleアカウントが所有する。どのアカウントかは `clasp -u circle show-authorized-user` で確認できる。
ID は構築後にここへ記入する（いずれも機密情報ではない。クライアントシークレットはここに書かない）。

| 対象 | ID | URL |
|---|---|---|
| Webアプリ（部員に配る URL） | デプロイID `AKfycbyPINIQgZC4GNYgz_X_SIlwwKcz3OqqFB5c4xzJeIbMcVc-8N2BmmW0eLroEsFYhXZG` | https://script.google.com/a/macros/keio.jp/s/AKfycbyPINIQgZC4GNYgz_X_SIlwwKcz3OqqFB5c4xzJeIbMcVc-8N2BmmW0eLroEsFYhXZG/exec （LINE で配るときは末尾に `?openExternalBrowser=1` を付ける。理由は docs/decisions.md ADR-001「複数の Google アカウント」） |
| Webアプリの標準の URL（リダイレクトURI・`WEBAPP_URL` に登録している形） | 同上 | https://script.google.com/macros/s/AKfycbyPINIQgZC4GNYgz_X_SIlwwKcz3OqqFB5c4xzJeIbMcVc-8N2BmmW0eLroEsFYhXZG/exec |
| GAS プロジェクト「Band Bulletin」（エディタ） | scriptId `1ESLOv7PY0X-TovdSgAOHwK3OePi7Nma1uivs3llNFN5sHeGOb6DRmk2j`（`.clasp.json` にも記載） | https://script.google.com/d/1ESLOv7PY0X-TovdSgAOHwK3OePi7Nma1uivs3llNFN5sHeGOb6DRmk2j/edit |
| GAS の実行ログ（エラー調査用） | — | https://script.google.com/home/projects/1ESLOv7PY0X-TovdSgAOHwK3OePi7Nma1uivs3llNFN5sHeGOb6DRmk2j/executions |
| Spreadsheet（データベース） | `1BcH4RI4Aqd36imeUtiaAXL01QyZdIN93fRMUdIRucOU` | https://docs.google.com/spreadsheets/d/1BcH4RI4Aqd36imeUtiaAXL01QyZdIN93fRMUdIRucOU/edit |
| Google Cloud プロジェクト（組織なし） | （作成済み・ID 未記入） | https://console.cloud.google.com |
| OAuth 同意画面・テストユーザー | — | https://console.cloud.google.com/auth/audience （上記プロジェクトを選んだ状態で開く） |
| OAuth クライアント（種類：ウェブ アプリケーション） | （作成済み・クライアントID 未記入） | https://console.cloud.google.com/auth/clients |
| 機密情報（クライアントシークレット等） | — | GAS エディタ →「プロジェクトの設定」→「スクリプト プロパティ」 |

- Webアプリの標準の URL は、OAuth クライアントの「承認済みのリダイレクト URI」と Script Property `WEBAPP_URL` にも、完全に同じ形で登録されている。部員に配る慶應ドメイン形式の URL は登録しない。コード更新時は `update-deployment` で同じデプロイIDを更新し、URL を変えない（`docs/setup.md`「デプロイ」）。
- Google Cloud コンソールの利用には、運営アカウントの2段階認証が必要である（`docs/setup.md` 手順5）。
