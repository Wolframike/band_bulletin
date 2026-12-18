# Threat model: 部員プロフィール掲示板（内部名 Band Bulletin）
<!-- threat-model-format: 1 -->

下書き（2026-12-17、Opus 5.5 が作成）。運営が読むまでは確定ではない。`(assumed)` は、リポジトリから確かめられない前提。

## System
慶應義塾大学のバンドサークルの部員が、ニックネーム・楽器と修練度・演奏したいバンドを載せる掲示板。
Google Apps Script（V8）の Web アプリ1つで、サークル運営用の一般 Google アカウントの権限で動く（`executeAs: USER_DEPLOYING`、`access: ANYONE_ANONYMOUS`）。
データは同じアカウントの Spreadsheet（Profiles・Settings・Blacklist シート）にある。ログインは Google OIDC（認可コード + PKCE）で、ID トークンの `hd` が keio.jp のときだけ通す。
画面（`src/Index.html`）は Google の配信元の iframe の中で動き、サーバー関数は `google.script.run` で呼ばれる。末尾が `_` でないトップレベル関数は、誰でも任意の引数で直接呼べる。
`test/`、`tools/`、`docs/` は配布しない。`src/MaterialWeb.html` は `@material/web` 2.5.0 を esbuild でまとめた外部部品で、自作のコードではない。

## Principals
- P1 匿名の閲覧者：URL を知る誰でも（インターネット全体）。Controls: `doGet` のクエリ（`code`・`state`・`error` など）、公開 API の引数（`api_getBoard`、`api_beginLogin`、`api_completeLogin(code, state, binding)`、`api_logout(token)`）、呼び出しの回数とタイミング。Trusted for: 掲示板の公開項目を読むことだけ。
- P2 慶應以外の Google アカウントの利用者：P1 に加えて、Google の同意画面を通って本物の認可コードを得られる。Trusted for: P1 と同じ。
- P3 ログインした部員（keio.jp）：P2 に加えて、セッショントークンを持ち、`api_getMyProfile(token)`・`api_saveMyProfile(token, input, expectedRevision)` の引数を自由に作れる。Trusted for: 自分の行（ID トークンの `sub` で決まる行）の読み書きだけ。
- P4 運営（管理者）：Spreadsheet と Script Properties を直接編集できる。Trusted for: すべて。ただし Spreadsheet の編集の誤り（見出しの書き換え・列の並べ替え・値の手入力）は起きうるものとして扱う。

## Assets
- A1 部員のメールアドレスと Google の `sub`（Profiles の `Email`・`UserId` 列、Log の「メールアドレス」列）：公開しない（仕様 11）。漏れると個人の特定につながる。Log には非公開のプロフィールの内容も残る。
- A2 プロフィールの完全性：本人以外が他人の行を作る・書き換える・消す・非公開にすることができないこと。
- A3 セッショントークンとログインの一時値（state・nonce・PKCE verifier・binding）：奪えば部員になりすませる。
- A4 OAuth クライアントシークレット（Script Properties）：漏れると、このアプリになりすましたコード交換ができる。
- A5 運営アカウントの権限で動くこと自体：Spreadsheet への数式の注入や、外部への任意の通信（`script.external_request`）に悪用されると、運営アカウントのデータに届く。
- A6 可用性：無料枠（GAS の実行時間・UrlFetch・CacheService の上限）を使い切らせて、他の部員を止めること。

## Wanted
- W1 P1・P2 が、他人の行を作る・更新する・非公開にする、または自分以外の `sub` で保存できる経路。Where: S2, S3.
- W2 P1・P2 が、keio.jp 以外のアカウント、または期限切れ・使用済みの state・コード・セッションでログインを完了できる経路。Where: S2.
- W3 公開 API の戻り値や画面への埋め込みから、A1・A3・A4 が漏れる経路（エラーメッセージ・ログを含む）。Where: S1, S2, S3.
- W4 利用者の入力（ニックネーム・楽器名・バンド名、URL のクエリ）が、他の閲覧者の画面でスクリプトや HTML として解釈される経路（XSS）。Where: S1, S4.
- W5 利用者の入力が Spreadsheet で数式・数値・日付として解釈される経路（数式インジェクション）。Where: S3.
- W6 同時の保存や、セッションの再利用・競合で、行が重複する・壊れる・古い内容で上書きされる経路。Where: S3.
- W7 匿名の P1 だけで、無料枠を使い切らせて全員を止められる経路。ただし N1 を除く。Where: S1, S2.

## Not wanted
- N1 匿名の呼び出しを同時に大量に続けて、運営アカウントの同時実行の枠（30 / user）や、ログインの回数制限を埋め、その間すべての利用者を止めること。
  Reason: スクリプトの中では防げない（画面を開くたびに1回実行される）。データは漏れも変わりもしない。受け入れたリスク。Source: docs/decisions.md ADR-001（ログインの回数制限）、ADR-005「同時に実行できる数」（運営判断 2026-12-17）。

## Validation
- V1 指摘は、呼び出す関数（`google.script.run` で呼べる名前）、送る引数、呼ぶ人（P1〜P3 のどれか）、届く処理（ファイルと関数）を示す。
- V2 サーバー側の指摘は、`test/gas-harness.js` の上で再現できる形が望ましい（`npm test`。GAS のサービスは模擬で、ネットワークを使わない）。
- V3 Google 側の仕様（ID トークンの値、`hd` の意味、CacheService の性質）に頼る指摘・反論は、公式文書の該当箇所を示す。

## Surfaces
### S1 画面の配信と URL のクエリ
- paths: `src/Main.js`, `src/Util.js`, `src/Config.js`
- reached by: P1, P2, P3
- input: `doGet(e)` の `e.parameter`（任意の文字列）。通常のアクセスでは、S3 の掲示板の読み取り（`readBoard_(false)`）の結果も入る（部員が書いたニックネーム・バンド名を含む。ADR-013）
- invariants:
  - I1 クエリの値は形式を確かめたものだけを画面に渡す。Enforced: `src/Main.js` `sanitizeCallbackParams_`。
  - I2 画面の `<script>` に埋め込む値は、`<` `>` `&` と U+2028・U+2029 をエスケープする。Enforced: `src/Util.js` `jsonForScript_`。
  - I3 `doGet` は書き込みをしない。掲示板は書かない形（`readBoard_(false)`）で読み、掲載開始日時を書く必要があれば入れない。Enforced: `src/Main.js` `doGet`、`src/Board.js` `readBoard_`。
- sinks: `HtmlService.createTemplateFromFile('Index')` のテンプレート評価。`const BOOT` に埋め込む掲示板の内容（`publicProfileView_` の項目だけ。`src/Index.html`）

### S2 ログイン（OIDC）とセッション
- paths: `src/Auth.js`
- reached by: P1, P2, P3
- input: `api_beginLogin()`、`api_completeLogin(code, state, binding)`、`api_logout(token)` の引数
- invariants:
  - I4 state は1回だけ使え、作った同じタブの binding（ハッシュで照合）がなければ消費できない。でたらめな state・binding ではロックを取らない。Enforced: `src/Auth.js` `consumeLoginState_`（ロックの前に一度照合し、`withScriptLock_` の中でもう一度照合して消す）。
  - I5 ID トークンはトークンエンドポイントから TLS で直接受け取ったものだけを使い、`iss`・`aud`・`azp`・`exp`・`iat`・`nonce`・`sub` を確かめる。Enforced: `src/Auth.js` `exchangeCodeForIdTokenClaims_`、`validateIdTokenClaims_`。
  - I6 所属の判定は ID トークンの `hd` クレームと `email_verified` で行う。認可 URL の `hd` パラメータは表示の補助にすぎない。Enforced: `src/Auth.js` `validateIdTokenClaims_`（許可ドメインは `getAllowedDomains_`）。
  - I7 セッショントークンは `Utilities.getUuid()` 2つをつないだ64桁の16進数で、形式外の値は読まずに拒否し、期限（2時間）を過ぎたら無効。セッションのドメインが今の許可ドメインに無ければ、期限前でも無効。Enforced: `src/Auth.js` `createSession_`、`getSessionUser_`、`src/Util.js` `isHex64_`。
  - I8 ログインの開始と完了には回数制限がある。Enforced: `src/Util.js` `rateLimitAllow_`、`src/Auth.js` `api_beginLogin`・`api_completeLogin`。
  - I9 クライアントシークレット・コード・トークンはログにも戻り値にも出さない。Enforced: `src/Auth.js` `exchangeCodeForIdTokenClaims_`、`src/Util.js` `apiCall_`。
- sinks: `UrlFetchApp.fetch`（トークンエンドポイント）、`CacheService`（state・セッション）

### S3 プロフィールの読み書きと掲示板の取得
- paths: `src/Profile.js`, `src/Board.js`, `src/Store.js`, `src/Settings.js`, `src/Blacklist.js`, `src/Reset.js`, `src/Log.js`
- reached by: P1（`api_getBoard`）、P3（`api_getMyProfile`・`api_saveMyProfile`）、P4（Spreadsheet の直接編集）
- input: `api_saveMyProfile` の `input`（任意の JSON 値）・`expectedRevision`・`listingStart`、セッショントークン。P4 が編集したシートの値（Settings は表示されている文字列で読む）。掲示板の読み取り（`readBoard_`）は、3枚を Sheets API の1回の呼び出し（`batchReadValues_`）で読み、失敗したら SpreadsheetApp で読む（ADR-013）。匿名の P1 がページを開くたびに、運営アカウントの Sheets API の読み取り枠（毎分60回）を1回使う。枠を使い切っても、SpreadsheetApp で読むので遅くなるだけで、掲示板は止まらない。Sheets API で読んだ表にはシートが付かない（`sheet: null`）ので、この経路からは書けない。拡張サービスを有効にしても、`oauthScopes` は明示したまま変わらず、権限は増えない。
- 重複の判定と主要楽器の表記へのそろえ方は、比較用のキー（`textKey_`）で行う。キーは NFKC・小文字化のあと、空白・句読点（Unicode の P。`& # % @` は残す）・`~` を除く（2026-12-18 から。ADR-005）。キーは比較にだけ使い、保存・表示・行の選択・権限の判断には使わない。キーが粗くなった分、本人の一覧の中で重複とみなされる名前が増える（本人の入力が止まるだけで、他人のデータには影響しない）。
- 匿名の P1 の読み取り（`api_getBoard`）でも、リセットが来た後の最初の数回は、Settings の「掲載開始日時」の値を書く。行が無ければ、足りない初期値の行もまとめて足す（`ensureSettings_`。スクリプトロックを最長2秒待つ）。書く値は Settings と時刻だけで決まり、呼び出す人には変えられない。
- invariants:
  - I10 更新する行は、セッションの `sub` だけで決める。クライアントが送る ID やメールアドレスは使わない。Enforced: `src/Auth.js` `requireSessionUser_`、`src/Profile.js` `findProfileRow_`。
  - I11 入力は型・長さ・個数・制御文字・双方向制御文字を確かめ、許した項目だけを書く。Enforced: `src/Profile.js` `validateProfileInput_`、`cleanText_`、`listOf_`。
  - I12 Spreadsheet に書く文字列は先頭に `'` を付け、数式・数値・日付として解釈させない。Enforced: `src/Store.js` `cellValue_`、`writeCells_`。
  - I13 保存はスクリプトロックの中で、読み直した行と `expectedRevision` を照合してから書く。Enforced: `src/Util.js` `withScriptLock_`、`src/Profile.js` `api_saveMyProfile`。
  - I14 公開の取得は公開してよい項目だけを明示的に選んで返す（`UserId`・`Email` を返さない）。Enforced: `src/Board.js` `publicProfileView_`、`src/Profile.js` `ownProfileView_`。
  - I15 見出しの重複や必須の見出しの欠けがあれば、推測で読まずに止める（非公開の列を公開の項目として返さないため）。Sheets API で読んだ値も同じ検査を通す。Enforced: `src/Store.js` `readTable_`・`tableFromValues_`。
  - I16 管理者の非表示（`HiddenByAdmin`）は本人の保存で解除されない。Enforced: `src/Profile.js` `api_saveMyProfile`。
  - I19 `Blacklist` シートにアドレスがある部員は、本人の設定にかかわらず掲示板と他人の入力候補に出ない。照合は、その部員が最後に保存したときの `Email` で行う（`sub` ではない）。シートの見出しが壊れていれば、読み取り（掲示板・編集画面）も保存も止め、保存で見出しを足して直すことはしない。Enforced: `src/Board.js` `isHiddenByAdmin_`・`listedProfiles_`、`src/Blacklist.js` `readBlacklist_`・`ensureBlacklist_`。
  - I20 確認日時（`ConfirmedAt`）が掲載開始日時より前のプロフィールは、掲示板と他人の入力候補に出ない。掲載開始日時は、来たリセットと Settings の「掲載開始日時」のうち最も新しいもの（未来の値はその時刻まで使わず、それより前に来たリセットで上書きする）で、進んだら Settings に書く。後でリセットの設定を変えても戻らず、戻るのは P4 が「掲載開始日時」を書き換えたときだけ。リセットをまたいだ古い画面からの公開の保存は止める（`RESET`）。Settings の見出しが壊れていれば、読み取りも保存も止める。Enforced: `src/Reset.js` `listingStartMs_`・`currentListingStart_`・`writeListingStart_`・`isExpired_`、`src/Board.js` `isListed_`、`src/Profile.js` `api_saveMyProfile`、`src/Settings.js` `readSettings_`・`ensureSettings_`。
  - I21 保存のたびに、`Log` シートに日時・セッションのメールアドレス・操作・内容を1行足す。アプリは `Log` を読まず、どの応答にも含めない。書けなくても保存は止めない（記録は補助）。Enforced: `src/Log.js` `appendProfileLog_`、`src/Profile.js` `api_saveMyProfile`。
- sinks: `Range.setValues`（Spreadsheet への書き込み）、公開 API の戻り値

### S4 画面（ブラウザ側）
- paths: `src/Index.html`
- reached by: P1, P2, P3（他の部員が保存した値が、閲覧者の画面に出る）
- input: `api_getBoard` が返す他人の文字列、URL の `state`・`code`、`google.script.history` の状態、sessionStorage の値
- バンド別の「候補をすべて表示」の窓（`#artist-all-dialog`）は、公開の掲示板のデータにある、入力に合うバンド名を全部 `md-suggestion-chip` で出す。名前は部品の `label` プロパティで渡し、HTML としては入れない（I17）。画面側の比較用のキー（`textKey`）はサーバーと同じ規則で、表示には使わない。
- invariants:
  - I17 利用者の文字列は `textContent` や部品のプロパティで入れ、HTML として解釈させない（`innerHTML` などを使わない）。Enforced: `src/Index.html` 全体（`test/client.test.js` が `innerHTML` などの不使用を確かめる）。
  - I18 セッショントークンと編集中の下書きはタブ単位の sessionStorage に置き、localStorage には置かない。Enforced: `src/Index.html` `SESSION_KEY`、`DRAFT_KEY`。
- sinks: DOM への挿入、`window.top.location` への移動（認可 URL）

## Global invariants
- G1 シークレット（OAuth クライアントシークレット、トークン）はソースにも Spreadsheet にも置かず、Script Properties だけに置く。Enforced: `src/Config.js` `getOAuthConfig_`。
- G2 認証の暗号処理を自作しない。乱数・ハッシュは `Utilities` の標準機能を使う。Enforced: `src/Util.js` `randomHex_`、`sha256Base64Url_`。
- G3 CacheService は、消えても安全な値（state・セッション・回数制限）にだけ使い、永続データに使わない。Enforced: `src/Auth.js`、`src/Util.js` `rateLimitAllow_`。
