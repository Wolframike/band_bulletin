# 運営用 Google アカウントの操作ルール

対象は、clasp の名前付きユーザー `circle`（`clasp login --user circle`）でログインする運営用 Google アカウントと、そのアカウントが所有するもの全てである。具体的には次を含む。

- Apps Script プロジェクト、デプロイ、バージョン
- Spreadsheet
- Google Cloud プロジェクトと OAuth クライアント
- Script Properties

clasp 以外の手段による操作も対象に含む（Apps Script API、ブラウザ操作、デプロイ済み Web アプリの API 呼び出しなど）。

コマンド名は clasp 3.3.0 の `clasp --help` に基づく。

## 1. 承認なしで行ってよい操作

読み取りのみで、かつ可逆・非破壊的・安全な操作に限る。現時点で該当すると判断しているのは次だけである。

- `clasp -u circle show-authorized-user`
- `clasp -u circle list-scripts`
- `clasp -u circle list-deployments [scriptId]`
- `clasp -u circle list-versions [scriptId]`
- `clasp -u circle show-file-status`
- `clasp --help`、`clasp help <command>`
- デプロイ済み Web アプリの `/exec` URL をパラメータなしで GET すること（`doGet` は画面を返すだけで、何も書き込まない）
- **ログインに関する実験**（2026-12-10 ユーザー承認）。条件は、Playwright のブラウザに、慶應アカウントと検証用 Gmail アカウントのログイン状態が残っていること。その間は次を確認なしで行ってよい。
  - デプロイ済み Web アプリを開くこと。`authuser` などのパラメータ付きの URL も含む。
  - 「Googleでログイン」を押すこと（`api_beginLogin`）。
  - Google のアカウント選択画面・同意画面で、この2アカウントのどちらかを選んで進めること。
  - 戻り画面でのログイン完了（`api_completeLogin`）、ログアウト（`api_logout`）、再読み込み。
  - 次の2つは対象外とする。
    - ログイン状態が切れていた・残っていなかった場合や、パスワードや追加認証を求められた場合。入力せずに止め、ユーザーにログインを依頼する。ユーザーが「ログインした」と言ったら再開する。
    - ログイン以外のデータを書き込む操作（例：`api_phase0WriteTest`）。

この一覧にない操作は、読み取りに見えても 2. として扱う。

## 2. ユーザーの承認が必要な操作

書き込みを伴う操作と、可逆・非破壊的・安全であると保証できない操作の全てが対象である。例を挙げる。

- **書き込み**：
  - clasp のコマンド：`create-script`、`clone-script`、`push`、`pull`、`create-deployment`、`update-deployment`、`delete-deployment`、`delete-script`、`create-version`、`run-function`、`enable-api`、`disable-api`、`setup-logs`、`logout`
  - `clone-script` と `pull` は手元のファイルも上書きする。
- **安全と保証できないもの**：
  - `tail-logs`、`list-apis`：設定ファイルへの書き込みや対話的な質問が起きないことを確認していない。
  - `open-*`：利用者のブラウザで動作する。
  - `start-mcp-server`：書き込み可能なツールを公開する。
- **Web アプリの API**：データを書き込むものの呼び出し（例：`api_phase0WriteTest`）。
- **画面上の変更**：Spreadsheet・Google Cloud Console・Script Properties・アカウント設定の変更。

認証情報と機密情報は、読み取りであっても扱わない。対象は `~/.clasprc.json` 等の認証ファイル、Script Properties の値、クライアントシークレット、トークンである。必要に見える場合も、ユーザーに相談する。

## 3. 承認の取り方

- 実行前に次を示し、ユーザーから明示的な承認を得る。
  - 実行するコマンド（引数まで正確に）
  - 対象（スクリプトID・デプロイID・ファイル等）
  - 何が変わるか
  - 元に戻せるか、戻す方法
- 承認は、示したコマンドにだけ有効である。次の場合は改めて承認を得る。
  - 引数や順序を変える
  - コマンドを追加する
  - 失敗した操作を再実行する
- 以前の計画への同意や、別の操作への承認を流用しない。

## 4. 判断に迷うとき

- 1. に当てはまるか迷ったら、2. として扱い確認する。
- 想定外の出力や対話的な質問（上書き確認など）が出たら、答えずに止めて報告する。
- clasp のコマンドには常に `-u circle` を付ける。付け忘れると別のアカウント（`default` ユーザー）を操作するおそれがある。

## 5. バックアップ

元に戻せるように、書き込みの前には積極的に手元へバックアップを取る。

- 置き場所は、プロジェクト直下の `backup/` の1か所だけにする（後でまとめて削除できるように）。`backup/` は `.gitignore` 済みである。
- 操作ごとに `backup/<YYYYMMDD-HHMMSS>-<操作名>/` を作る。中身の例を挙げる。
  - 変更される手元ファイルの写し
  - サーバー側から取得した変更前の状態
  - 読み取りコマンドの出力（例：操作前後の `list-deployments`）
- 認証情報・機密情報（`~/.clasprc.json`、Script Properties の値、クライアントシークレット、トークン）はバックアップに含めない。
