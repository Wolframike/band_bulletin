/**
 * 年度リセット・追加リセット（仕様書 §8、docs/decisions.md ADR-011）。
 *
 * - データは消さない。掲示板を読むたびに「掲載開始日時」を求め、それより前に確認されたプロフィールを出さない。
 *   定期実行のトリガーは使わない（仕様書 §8.5）。
 * - 掲載開始日時は、次のうち今までに来た最も新しい日時：Settings の「掲載開始日時」、直近の年次リセット
 *   （ANNUAL_RESET_FIRST_YEAR_ より前の年のものは除く）、追加リセット。
 * - リセットが効いたら、その日時を Settings の「掲載開始日時」に書く。後で追加リセットの行を消したり、
 *   年次リセットを無効にしたりしても、古いプロフィールが戻らないようにするため（仕様書 §8.5）。
 *   管理者がこの行を前の日時に書き換えたときだけ戻る（間違ったリセットの取り消し。仕様書 §10.2）。
 * - 日時はすべて日本時間。日本は夏時間が無いので、UTC+9 で固定して計算する（toJstIso_ と同じ）。
 */

const JST_OFFSET_MS_ = 9 * 3600 * 1000;
const LISTING_START_KEY_ = '掲載開始日時';
/** 読み取りの途中で掲載開始日時を書くときに、ロックを待つ長さ。取れなければ書かずに続ける（次の読み取りで書く）。 */
const LISTING_START_LOCK_MS_ = 2000;

/**
 * 「月-日」を読む。"04-01"、"4/1" のほか、Sheets が日付に変えて "2026/04/01" と表示している場合も月日だけを使う。
 * 2月29日（うるう年でない年に無い日）と、読めない値は null。
 * @return {?{month:number, day:number}}
 */
function parseMonthDay_(s) {
  const m = /^(?:\d{4}[-/])?(\d{1,2})[-/](\d{1,2})(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/.exec(String(s).trim());
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  // 2021 年はうるう年でない
  const d = new Date(Date.UTC(2021, month - 1, day));
  if (month < 1 || month > 12 || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return { month, day };
}

/**
 * 日時を日本時間として読む（ミリ秒）。"2027-01-15 00:00"、"2027/01/15 0:00:00"、"2027-01-15"（0時）など。
 * 読めない値と、存在しない日時（2月30日、25時など）と、2000年〜9998年の範囲外は null。
 */
function parseJstDateTime_(s) {
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(String(s).trim());
  if (!m) return null;
  const [y, mo, d, h, mi, se] = m.slice(1).map((x) => (x === undefined ? 0 : Number(x)));
  if (h > 23 || mi > 59 || se > 59) return null;
  const t = Date.UTC(y, mo - 1, d, h, mi, se);
  const c = new Date(t);
  if (c.getUTCFullYear() !== y || c.getUTCMonth() !== mo - 1 || c.getUTCDate() !== d) return null;
  const ms = t - JST_OFFSET_MS_;
  return ms >= CELL_DATE_MIN_MS_ && ms < CELL_DATE_MAX_MS_ ? ms : null;
}

/** Settings に書く形（例：2027-04-01 00:00:00）。parseJstDateTime_ で同じ値に戻る。 */
function formatJstDateTime_(ms) {
  return toJstIso_(ms).slice(0, 19).replace('T', ' ');
}

/**
 * Settings の値からリセットの設定を作る。読めない値はログに出し、次のように扱う。
 * - 年次リセット：「無効」以外は有効。
 * - 年次リセット日：読めなければ 04-01。
 * - 追加リセット日時：読めない行は無視する。
 * - 掲載開始日時：読めなければ無いものとする（次の読み取りで、求めた日時で上書きする）。
 * @param {Map<string,string[]>} values 項目名 → 値（上から順）
 */
function resetSettingsFrom_(values) {
  const first = (key) => (values.get(key) || [''])[0];

  let annual = parseMonthDay_(first('年次リセット日'));
  if (!annual) {
    if (first('年次リセット日') !== '') console.error('Settings: 年次リセット日 could not be read. 04-01 is used.');
    annual = { month: 4, day: 1 };
  }

  const extras = [];
  (values.get('追加リセット日時') || []).forEach((v) => {
    if (v === '') return;
    const ms = parseJstDateTime_(v);
    // 値そのものはログに書かない（管理者が何を書いたか分からないため。Sol の独自チェック 2026-12-17）
    if (ms === null) console.error('Settings: a 追加リセット日時 row could not be read and is ignored.');
    else extras.push(ms);
  });

  const storedText = first(LISTING_START_KEY_);
  const storedMs = storedText === '' ? null : parseJstDateTime_(storedText);
  if (storedText !== '' && storedMs === null) console.error('Settings: 掲載開始日時 could not be read.');

  return {
    annualEnabled: first('年次リセット') !== '無効',
    annualMonth: annual.month,
    annualDay: annual.day,
    extras,
    storedMs,
  };
}

/**
 * 今の掲載開始日時（ミリ秒）。リセットが1度も来ていなければ null（期限で外さない）。
 * 未来の日時は使わない（未来の掲載開始日時を使うと、今保存した人も掲示板に出なくなるため）。
 */
function listingStartMs_(reset, nowMs) {
  let start = null;
  const take = (ms) => {
    if (ms !== null && ms <= nowMs && (start === null || ms > start)) start = ms;
  };
  if (reset.storedMs !== null && reset.storedMs > nowMs) console.error('Settings: 掲載開始日時 is in the future and is not used yet.');
  take(reset.storedMs);
  if (reset.annualEnabled) {
    const at = (year) => Date.UTC(year, reset.annualMonth - 1, reset.annualDay) - JST_OFFSET_MS_;
    const thisYear = new Date(nowMs + JST_OFFSET_MS_).getUTCFullYear();
    const year = at(thisYear) <= nowMs ? thisYear : thisYear - 1;
    if (year >= ANNUAL_RESET_FIRST_YEAR_) take(at(year));
  }
  reset.extras.forEach(take);
  return start;
}

/**
 * 掲載開始日時を Settings に書くべきか（Settings の値より進んだ、または Settings の値が無い・読めない・未来）。
 * 未来の値は無いものとして扱い、来たリセットで上書きする。上書きしないと、来たリセットが記録されず、
 * 追加リセット日時の行を消すと外れた人が戻ってしまう（Fable の独自チェック 2026-12-17）。
 */
function listingStartNeedsWrite_(reset, startMs, nowMs) {
  const stored = reset.storedMs !== null && reset.storedMs <= nowMs ? reset.storedMs : null;
  return startMs !== null && (stored === null || startMs > stored);
}

/**
 * 今の掲載開始日時を求め、Settings の値より進んでいれば書く。
 * @param {Object} settings readSettings_ の戻り値
 * @param {boolean} locked 呼び出し側がスクリプトロックを持っているか（保存の処理）。
 *   持っていなければ（掲示板・編集画面の読み込み）、書くときだけロックを短く取る。取れなければ書かずに続ける。
 *   読み取りでは Settings シートを作らない（シートは最初の保存で作る）。
 * @return {?number} 掲載開始日時（ミリ秒）
 */
function currentListingStart_(ss, settings, nowMs, locked) {
  const start = listingStartMs_(settings.reset, nowMs);
  if (!listingStartNeedsWrite_(settings.reset, start, nowMs)) return start;
  if (locked) {
    writeListingStart_(ss, start);
    return start;
  }
  if (!ss.getSheetByName(SETTINGS_SHEET_)) return start;
  // 書く必要があるのは、リセットが来てから最初の数回の読み取りだけ（書いた後は、Settings の値と同じになる）
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LISTING_START_LOCK_MS_)) return start;
  try {
    // ロックを待つ間に、他の実行が書いたかもしれないので読み直す。時刻も取り直す。
    // 待つ前の時刻のままだと、待つ間に来て他の実行が書いた新しいリセットを「未来の値」とみなし、
    // 古い日時で上書きしてしまう（Sol の独自チェック 2026-12-17）
    const now = Date.now();
    const reset = readSettings_(ss).reset;
    const fresh = listingStartMs_(reset, now);
    if (listingStartNeedsWrite_(reset, fresh, now)) writeListingStart_(ss, fresh);
    return fresh;
  } catch (e) {
    // 書けなくても（例：「説明」の見出しの重複）、求めた掲載開始日時で読み取りは続ける。次の読み取りでまた書く
    if (!(e instanceof AppError_)) throw e;
    console.error('Settings: 掲載開始日時 was not written: ' + e.code);
    return start;
  } finally {
    lock.releaseLock();
  }
}

/** Settings の「掲載開始日時」の行（無ければ足す）に書く。ロックの中で呼ぶ。 */
function writeListingStart_(ss, ms) {
  ensureSettings_(ss);
  const table = readTable_(ss, SETTINGS_SHEET_, SETTINGS_REQUIRED_, SETTINGS_REQUIRED_);
  const i = table.rows.findIndex((row) => String(cellOf_(table, row, '項目')).trim() === LISTING_START_KEY_);
  const rowNumber = i + 2;
  // 読んでから書くまでに、管理者が行や列を動かしていないか確かめる（Profile.js の保存と同じ考え方）
  if (
    i < 0 ||
    headerChanged_(table) ||
    String(table.sheet.getRange(rowNumber, table.col['項目'] + 1).getValue()).trim() !== LISTING_START_KEY_
  ) {
    console.warn('Settings: 掲載開始日時 was not written because the sheet changed while writing.');
    return;
  }
  writeCells_(table, rowNumber, { 値: formatJstDateTime_(ms) });
  // ロックを外す前に書き込みを確定させる（Lock クラスの公式リファレンスの注意）
  SpreadsheetApp.flush();
  console.info('Settings: 掲載開始日時 advanced to ' + formatJstDateTime_(ms));
}

/** 画面に渡す形（例：2027-04-01T00:00:00+09:00）。リセットが1度も来ていなければ null。 */
function listingStartText_(startMs) {
  return startMs === null ? null : toJstIso_(startMs);
}

/** 確認日時が掲載開始日時より前で、掲示板に出ない（公開にしているのに、期限切れ）。 */
function isExpired_(p, startMs) {
  return p.published && p.confirmedAt !== null && startMs !== null && p.confirmedAt < startMs;
}
