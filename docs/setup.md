# セットアップ手順（初回構築・作り直し用）

すべての操作は **サークル運営用の一般Googleアカウント**（以下「運営アカウント」）で行う。
慶應アカウントにはシステムの所有権を持たせない。

> 注意：ブラウザで慶應アカウントと運営アカウントの両方にログインしていると、意図しないアカウントで作成されることがある。
> Chrome なら運営アカウント専用のプロファイルを作り、その中だけで作業する。
> 以前「親リソースを選択できずプロジェクトを作成できない」問題が起きた原因は未特定だが、慶應アカウント側で操作していた可能性がある。

## 0. 前提ツール（開発用PC）

- Node.js 20 以上（テスト用）
- clasp 3.x：`npm install -g @google/clasp`
- Git

## 1. Apps Script API を有効にする

1. 運営アカウントで https://script.google.com/home/usersettings を開く。
2. 「Google Apps Script API」をオンにする。

## 2. clasp に運営アカウントでログインする

```sh
clasp login --user circle
```

ブラウザが開くので運営アカウントでログインし、許可する。
認証情報は開発用PCのホームディレクトリ（`~/.clasprc.json`）に保存され、リポジトリには入らない。
以降の clasp コマンドには必ず `-u circle` を付ける。

## 3. GAS プロジェクトを作成して反映する

リポジトリのルートで次を実行する。

```sh
cp src/appsscript.json /tmp/appsscript.json.bak        # create-script が上書きするため控える
clasp -u circle create-script --type standalone --title "Band Bulletin" --rootDir src
cp /tmp/appsscript.json.bak src/appsscript.json        # 控えから戻す
clasp -u circle show-file-status                        # 対象が src の7ファイルだけか確認
clasp -u circle push --force
clasp -u circle create-deployment -d "initial"
```

- `create-script` は `.clasp.json` を作る。`.clasp.json` に入るのはスクリプトIDと設定だけで、機密情報は含まない。
- clasp 3.3.0 の `create-script` は、作成直後のサーバー側の初期マニフェスト（タイムゾーン `America/New_York`、権限・Webアプリ設定なし）で `src/appsscript.json` を上書きする（2026-12-10 に確認）。そのため実行前に控えを取り、実行後に戻す。
- 初回の `push` には `--force` を付けて、サーバー側の初期マニフェストを手元の内容で上書きする。付けないと、確認を求めて止まる可能性がある。
- `create-deployment` が表示するデプロイID（`AKfycb…`）を記録する。
  Webアプリの URL は `https://script.google.com/macros/s/<デプロイID>/exec` になる。
- 以後の更新では、同じデプロイIDを更新して URL を変えない（「デプロイ」の節を参照）。

## 4. データベース用の Spreadsheet を作る

1. 運営アカウントの Google ドライブで新しいスプレッドシートを作る（名前の例：`Band Bulletin DB`）。
2. URL の `https://docs.google.com/spreadsheets/d/<ここ>/edit` の部分（Spreadsheet ID）を控える。
3. **共有設定は変更しない**（運営アカウントのみ）。

## 5. Google Cloud プロジェクトを作る

手順5〜7と、以後の Google Cloud コンソールでの操作には、**運営アカウントの2段階認証が必要である**。

- 個人の Google アカウント（Gmail）は、2025-05-12 以降、2段階認証なしではコンソールを使えない。免除・延長の制度は Enterprise Cloud Identity の組織向けだけで、個人アカウントにはない（[2-step verification requirement for Google Cloud](https://docs.cloud.google.com/docs/authentication/mfa-requirement)、2026-12-10 確認）。
- 運営アカウントは複数人で引き継ぐので、次のようにしておくと特定の1人に依存しない。
  - 認証アプリ（Google Authenticator 等）の設定時に表示される QR コードを、複数の運営メンバーで登録する。
  - バックアップコードを発行し、アカウントのパスワードと一緒に引き継ぎ資料に保管する。
  - SMS は特定の1人の電話番号に依存するため、主な方法にしない。

1. 運営アカウントで https://console.cloud.google.com/projectcreate を開く（初回は利用規約に同意する）。
2. プロジェクト名：`band-bulletin`（任意）。
3. 「場所（Location）」は「組織なし（No organization）」にする。
4. 作成する。**課金（請求先アカウント）の設定や API の有効化は不要。**

## 6. OAuth 同意画面（Google Auth Platform）を設定する

1. 作成したプロジェクトを選んだ状態で、https://console.cloud.google.com/auth/overview を開き、「開始（Get started）」を押す。
2. 次のとおり入力する。
   - アプリ情報：アプリ名は、Google のアカウント選択画面に「『アプリ名』に移動」と表示される。内部の呼び名（band-bulletin 等）でも構わない（2026-12-16 運営判断、docs/decisions.md ADR-007）。
     外向きのサービス名を設けない場合は、中身を表す言葉（例：タブの題名と同じ「プロフィール掲示板」）にする。
   - ユーザーサポートメール：運営アカウント
   - 対象（Audience）：**外部（External）**
   - 連絡先情報：運営アカウントのメールアドレス
3. 作成後、「対象（Audience）」で公開ステータスが「テスト中（Testing）」であることを確認する。
4. 「対象（Audience）」ページ（https://console.cloud.google.com/auth/audience）の「テストユーザー」→「ユーザーを追加」で、次の2つを追加する（最大100人）。
   - 検証に使う慶應アカウント
   - 拒否の確認（Phase 0 の A8）に使う一般 Gmail アカウント（運営アカウントでもよい）

   テスト中でも、このアプリ（`openid email` だけを求める）には、登録していないアカウントもログインできる（Google の資料と、2026-12-18 の運営の確認による。`docs/decisions.md` ADR-014）。登録は、念のための手順として残している。
   **公開ステータスは「テスト中」のままにする。** 本番公開に切り替えると、ブランド確認をしていないため、Google の画面にアプリ名が出なくなる（ADR-014）。

> 画面の名称は Google 側で変わることがある。2026-12 時点の名称で書いている。

## 7. OAuth クライアントを作る

1. Google Auth Platform の「クライアント（Clients）」→「クライアントを作成」。
2. アプリケーションの種類：**ウェブ アプリケーション（Web application）**。
3. 名前：`band-bulletin-web`（任意）。
4. 「承認済みの JavaScript 生成元」：**空欄のまま**。
5. 「承認済みのリダイレクト URI」：手順3の Webアプリ URL（`https://script.google.com/macros/s/<デプロイID>/exec`）を**完全に一致する形で**1つ追加する。現在の値は README の「Resources」にある。末尾は `/exec` で終わり、`/` や `?…` を付けない。
6. 作成すると、クライアントID とクライアントシークレットが表示される。

> クライアントシークレットはチャット・メール・リポジトリに貼らない。次の手順で Script Properties に直接貼る。
> JSON をダウンロードした場合、そのファイルはリポジトリの外に置き、用が済んだら削除する。

## 8. Script Properties を設定する

1. `clasp -u circle open-script` で Apps Script エディタを開く（またはブラウザで https://script.google.com から「Band Bulletin」を開く）。
2. 左の歯車「プロジェクトの設定」→ 下部「スクリプト プロパティ」→「スクリプト プロパティを追加」で、次を登録する。

| プロパティ | 値 |
|---|---|
| `OAUTH_CLIENT_ID` | 手順7のクライアントID |
| `OAUTH_CLIENT_SECRET` | 手順7のクライアントシークレット |
| `WEBAPP_URL` | 手順3の Webアプリ URL（`…/exec`、リダイレクトURIと完全一致） |
| `SPREADSHEET_ID` | 手順4の Spreadsheet ID |
| `ALLOWED_DOMAINS` | （任意）許可する Workspace ドメイン。カンマ区切り。未設定なら `keio.jp` |

値の入れ方：
- 値はダブルクオーテーションを付けずに入れる。前後の空白・末尾のカンマ・改行も入れない。
- 手順7で JSON をダウンロードした場合は、次のとおり対応する。
  - `"client_id"` の値（`….apps.googleusercontent.com`）→ `OAUTH_CLIENT_ID`
  - `"client_secret"` の値（通常 `GOCSPX-` で始まる）→ `OAUTH_CLIENT_SECRET`
  - JSON のそれ以外の項目は使わない。`"redirect_uris"` が `WEBAPP_URL` と一致しているかの確認には使える。
- 現在の `WEBAPP_URL` と `SPREADSHEET_ID` の値は、README の「Resources」に記載している。

## 9. スクリプトの権限を承認する（初回のみ）

1. Apps Script エディタで、上部の関数選択から `doGet` を選び「実行」を押す。
2. 「承認が必要です」→ 運営アカウントを選ぶ。
3. 「このアプリは Google で確認されていません」と出た場合は、「詳細」→「Band Bulletin（安全ではないページ）に移動」→「許可」を押す。
   これは運営アカウントが自分のスクリプトに Spreadsheet と外部通信の権限を与える操作である。部員側には表示されない。
4. 実行ログにエラーが出なければよい（`doGet` は画面を作るだけで、データは変更しない）。

## デプロイ（コード更新時）

URL を変えないため、**既存のデプロイIDを更新する**。

```sh
npm test
clasp -u circle push
clasp -u circle update-deployment <デプロイID> -d "変更内容の要約"
```

`create-deployment` を使うと新しい URL が発行される。その場合はリダイレクトURIの再登録と `WEBAPP_URL` の更新が必要になり、部員に配った URL も使えなくなる。
