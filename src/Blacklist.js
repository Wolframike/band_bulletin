/**
 * Blacklist シート（管理者が Spreadsheet で編集する）。
 *
 * 「メールアドレス」の列にアドレスがある部員のプロフィールは、本人の公開設定や HiddenByAdmin にかかわらず、
 * 掲示板に出さない（他の部員の入力候補にも出さない）。本人の行は書き換えないので、アドレスを消せば元に戻る。
 * 照合は、全角・半角、英字の大文字・小文字、前後の空白を区別しない。docs/decisions.md ADR-009。
 */

const BLACKLIST_SHEET_ = 'Blacklist';
const BLACKLIST_COLUMNS_ = ['メールアドレス', 'メモ'];

/** 照合用のキー。文字列でなければ空文字。 */
function emailKey_(v) {
  return typeof v === 'string' ? v.normalize('NFKC').trim().toLowerCase() : '';
}

/**
 * シートを用意する（無ければ見出しだけの空のシートを作る）。書き込みの前に、ロックの中で呼ぶ。
 * アドレスの行があるのに「メールアドレス」の見出しが無ければ、見出しを足さずに CONFIG エラーにする。
 * 足すと、空の列を見出しの下に作ることになり、黙って誰も外れなくなるため（差分の監査 2026-12-17 の指摘）。
 */
function ensureBlacklist_(ss) {
  ensureTable_(ss, BLACKLIST_SHEET_, BLACKLIST_COLUMNS_, ['メールアドレス']);
}

/**
 * 載っているアドレス（照合用のキー）の集合。シートが無ければ空。
 * 見出しが壊れていれば CONFIG エラーにする。推測で読むと、外すべき人を掲示板に出しかねないため。
 * - 見出しが重複している、または、データの行があるのに「メールアドレス」の見出しが無い（readTable_）。
 * - 1行目にアドレスが書かれている（見出しの行を消して、アドレスを1行目から書いた）。
 * @return {Set<string>}
 */
function readBlacklist_(ss) {
  return blacklistFromTable_(readTable_(ss, BLACKLIST_SHEET_, BLACKLIST_COLUMNS_, ['メールアドレス']));
}

/** readBlacklist_ の中身。表（無ければ null）から集合を作る。 */
function blacklistFromTable_(table) {
  const keys = new Set();
  if (!table) return keys;
  if (table.header.some((h) => h.indexOf('@') >= 0 || h.indexOf('＠') >= 0)) {
    console.error('Sheet "' + BLACKLIST_SHEET_ + '" has an address in the header row.');
    throw new AppError_('CONFIG', 'データベースのシートの見出しが足りません。管理者に連絡してください。');
  }
  table.rows.forEach((row) => {
    const key = emailKey_(String(cellOf_(table, row, 'メールアドレス')));
    if (key) keys.add(key);
  });
  return keys;
}
