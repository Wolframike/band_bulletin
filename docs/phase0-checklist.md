# Phase 0 検証チェックリスト

`docs/setup.md` の手順1〜9が終わった状態で行う。
各項目について「結果」と、画面下部の「環境情報」欄の内容（スクリーンショットでも可）を記録する。
**クライアントシークレット・認可コードの値・セッショントークンは記録しない。**

## 使う URL

| 用途 | URL |
|---|---|
| Webアプリ（検証画面） | https://script.google.com/macros/s/AKfycbyPINIQgZC4GNYgz_X_SIlwwKcz3OqqFB5c4xzJeIbMcVc-8N2BmmW0eLroEsFYhXZG/exec |
| B4 用（LINE で外部ブラウザを開かせる） | https://script.google.com/a/macros/keio.jp/s/AKfycbyPINIQgZC4GNYgz_X_SIlwwKcz3OqqFB5c4xzJeIbMcVc-8N2BmmW0eLroEsFYhXZG/exec?openExternalBrowser=1 |
| 慶應ドメイン形式の URL（部員に配る URL。docs/decisions.md ADR-001「複数の Google アカウント」） | https://script.google.com/a/macros/keio.jp/s/AKfycbyPINIQgZC4GNYgz_X_SIlwwKcz3OqqFB5c4xzJeIbMcVc-8N2BmmW0eLroEsFYhXZG/exec |
| A6 で見る Spreadsheet | https://docs.google.com/spreadsheets/d/1BcH4RI4Aqd36imeUtiaAXL01QyZdIN93fRMUdIRucOU/edit |
| 失敗時の実行ログ（C） | https://script.google.com/home/projects/1ESLOv7PY0X-TovdSgAOHwK3OePi7Nma1uivs3llNFN5sHeGOb6DRmk2j/executions |
| テストユーザーの登録 | https://console.cloud.google.com/auth/audience （運営アカウント、対象の Cloud プロジェクトを選んだ状態） |

## 事前確認

- OAuth 同意画面の「テストユーザー」に、検証に使う次の2つが登録されているか確認する。
  - 慶應アカウント
  - A8 用の Gmail アカウント（運営アカウントでもよい）
- 公開ステータスが「テスト中」の間は、登録していないアカウントは Google の画面で止められ、アプリのサーバーまで届かない。
- A8 は、慶應以外のアカウントが Google の画面を通過した場合に、アプリのサーバーが IDトークンの `hd` クレームで拒否できるかを確かめる項目である。そのため Gmail アカウントもテストユーザーに入れる。
  - ボタンからそのまま Gmail でログインしようとすると、認可URLの `hd=keio.jp` の指定によって慶應のログインページに転送され、先に進めない（2026-12-10 確認）。これは画面上の補助による動作で、サーバーの判定は確かめられない。
  - 攻撃者はこの指定を外せるので、A8 では指定を外してサーバーが拒否することを確かめる。
  - 同じタブで開くのは、ログイン準備の情報がタブごとに保存されるためである。準備から10分以内に終える。

## A. PC ブラウザ（Chrome 推奨、運営アカウントでログインしていないプロファイル）

| # | 操作 | 期待される結果 | 結果 |
|---|---|---|---|
| A1 | Webアプリ URL を開く | ボタンは「Googleでログイン（慶應アカウント）」の1つだけ | |
| A2 | そのボタンを1回押し、慶應アカウントでログイン | Google の画面へ自動で移動し、戻ると「ログイン成功」と出る。**hd の値を記録する**。自動で移動せず「Googleのログイン画面へ進む」が出た場合は、そのことを記録してから押す | |
| A3 | A2 の直後のアドレスバー | `code=` / `state=` が消えているか記録する | |
| A4 | 「シート書き込みテスト」を押す | 「新規作成」「sub が文字列で往復: true」 | |
| A5 | もう一度押す | 「更新」「実行回数: 2」「データ行数: 1」（行が増えない） | |
| A6 | Spreadsheet の `Phase0Test` シートを見る | 1行だけあり、UserId 列が桁落ちせず全桁表示されている | |
| A7 | ページを再読み込み | ログイン状態が続くか記録する（環境情報の「再読み込み後のログイン維持」も） | |
| A8 | 1. ログアウトし、環境情報の「iframe origin」を記録する<br>2. 開発者ツール（F12）の「Network」タブを開き、「Preserve log」にチェックを入れる<br>3. 「Googleでログイン」を押す（慶應のログインページに転送される）<br>4. Network のフィルタ欄に `oauth2/v2/auth` と入力し、出てきた行を右クリック →「Copy」→「Copy URL」<br>5. 同じタブのアドレスバーに貼り、`&hd=keio.jp` の部分を消してから開く<br>6. 一般 Gmail アカウントでログインする | 「このアカウントではログインできません（ACCOUNT_REJECTED）」と拒否理由 `no_hd` が出る。<br>「ログインを完了できませんでした」が出た場合は、その画面から 2〜6 をやり直す（A10 と同じ理由） | 2026-12-10 Playwright（Chromium）：合格。ACCOUNT_REJECTED、拒否理由 `no_hd`、メールのドメイン `gmail.com` |
| A9 | Google の画面で「キャンセル」する | 「Google側でログインが完了しませんでした（access_denied）」 | |
| A10 | 慶應アカウントと別アカウントの両方にログインしたブラウザで A1〜A2 | 1回目に「ログインを完了できませんでした…」が出ることがある。その画面からもう一度押し、同じアカウントを選ぶと成功する（docs/decisions.md ADR-001「複数の Google アカウント」） | 2026-12-10 Playwright（Chromium）：1回目は失敗し、再試行で成功。同じタブの再読み込みでログインが保たれた |

## B. スマートフォン

| # | 環境 | 操作 | 結果（成功/失敗、Google の画面へ自動で移動したか、エラー文言、環境情報） |
|---|---|---|---|
| B1 | iPhone Safari | A1〜A5 | Safari 自体では未実施（2026-12-16 運営判断で省略）。iPhone の Brave（UA は WebKit 系）で、A1〜A2 と再読み込み後のログイン維持を確認した（2026-12-13） |
| B2 | Android Chrome | A1〜A5 | 無期限保留（2026-12-10、検証用の Android 端末がないため） |
| B3 | LINE のトークに URL を貼り、LINE アプリ内で開く | A1〜A2 | 省略（2026-12-13 運営判断）。LINE 内のブラウザで慶應アカウントにログインするには2段階認証が煩雑で、部員は使わないと見込むため。LINE からは B4 の形で外部ブラウザに開かせる |
| B4 | 「B4 用」の URL（慶應ドメイン形式の URL に `?openExternalBrowser=1` を付けたもの）を LINE のトークに貼って開く（iPhone で行う。Android は保留） | 外部ブラウザで開くか、ログインが1回目で通るか | 合格（2026-12-16 運営報告「問題なかった」） |

## B5. Google に未ログインのブラウザで慶應ドメイン形式の URL を開く

| 操作 | 期待される結果 | 結果 |
|---|---|---|
| iPhone の Brave のプライベートタブで「慶應ドメイン形式の URL」を開き、ログインまで進める | アプリより先に慶應アカウントへのログインを求められない（ログインなしで閲覧できる）。ログインもできる | 合格（2026-12-16 運営報告「問題なかった」） |

## C. 失敗した場合に記録すること

- Google の画面に出たエラー（例：`Error 400: redirect_uri_mismatch`、`Error 403: org_internal`、`admin_policy_enforced`、`disallowed_useragent`、「アクセスをブロック：…管理者が確認する必要があります」）の**文言とエラーコード**
- アプリの画面に出たメッセージと括弧内のコード（`TOKEN_EXCHANGE_FAILED` 等）
- 「環境情報」欄の内容
- Apps Script エディタの「実行数」に出たログ（`Token endpoint error: status=… error=…` 等）

## 判定

- A2・A4・A5・A8・B1 が期待どおりなら、OAuth 方式で Phase 1 に進む。
- **結果（2026-12-16）：OAuth 方式で Phase 1 に進む。** A2・A4・A5・A8・B4・B5 は合格。B1 は Safari 自体では行わず、iPhone の Brave での確認で代えた（運営判断）。
- Android（B2 と、Android での B3・B4）は無期限保留とし、未確認のまま進む（2026-12-10 運営判断。検証用の端末がないため）。端末が用意できたら確認する。
- 慶應側のポリシーで拒否される（`admin_policy_enforced` 等）場合は、原因を特定してから Email OTP 方式（要件 7）への切り替えを判断する。
