/**
 * Webアプリの入口。
 *
 * doGet は画面（HTML）を返すだけで、データの更新は行わない。
 * OAuth のリダイレクト（?code=&state=）も同じ URL で受け、値を検証してクライアントに渡す。
 * コード交換はクライアントが api_completeLogin を呼んだ時点で行う（Auth.js 参照）。
 *
 * 通常のアクセスでは、掲示板の内容（api_getBoard と同じ公開の項目だけ）を画面に入れて返す。
 * 画面が開いてから api_getBoard を呼ぶと、サーバーとの往復が1回増えるため（本番で 0.6〜1.0秒、
 * docs/decisions.md ADR-013）。読めなかったとき（設定の不備・リセットの直後など）は入れず、
 * 画面が api_getBoard で取る（エラーの表示と「再読み込み」はそちらが行う）。
 */
function doGet(e) {
  const p = (e && e.parameter) || {};
  const boot = { view: 'home', callback: null, board: null };
  if (p.code !== undefined || p.state !== undefined || p.error !== undefined) {
    boot.view = 'callback';
    boot.callback = sanitizeCallbackParams_(p);
  } else {
    const res = apiCall_(() => readBoard_(false));
    boot.board = res.ok ? res.data : null;
  }
  return renderApp_(boot);
}

function renderApp_(boot) {
  const t = HtmlService.createTemplateFromFile('Index');
  t.bootJson = jsonForScript_(boot);
  // 画面の部品（Material Web）。tools/build-material.mjs が作るファイルを、テンプレートとして評価せずそのまま入れる
  t.materialWeb = HtmlService.createHtmlOutputFromFile('MaterialWeb').getContent();
  return t
    .evaluate()
    .setTitle(APP_TITLE_)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** URLから来た値は形式を満たすものだけ通す（埋め込み時は jsonForScript_ でもエスケープする）。 */
function sanitizeCallbackParams_(p) {
  return {
    code: isValidAuthCode_(p.code) ? p.code : null,
    state: isHex64_(p.state) ? p.state : null,
    error: typeof p.error === 'string' ? (/^[a-z_]{1,64}$/.test(p.error) ? p.error : 'invalid_error') : null,
  };
}
