/**
 * プロフィール（本人による取得・保存）。
 *
 * - 対象の利用者は、必ずサーバー側のセッション（requireSessionUser_）の sub で決める。
 *   クライアントが送る ID・メールアドレス等は使わない（入力にあっても無視する）。
 * - 入力はサーバー側で検証・正規化し、決まった項目だけを保存する（validateProfileInput_）。
 * - 保存はロックの中で、UserId（sub）の行を更新し、無ければ追加する（Upsert）。
 * - Revision で、古い画面からの上書きを防ぐ（楽観的排他制御）。
 * - 掲載開始日時で、年度リセットをまたいだ古い画面からの再掲載を防ぐ（Reset.js、仕様書 §8.5）。
 * データの形は docs/decisions.md ADR-005。
 */

const PROFILES_SHEET_ = 'Profiles';
/** 見出しの並び（シートを作るときの順）。HiddenByAdmin は管理者だけが変える列なので右端に置く。 */
const PROFILE_COLUMNS_ = [
  'UserId',
  'Email',
  'Nickname',
  'EnrollmentYear',
  'Instruments',
  'WantedArtists',
  'AcceptableArtists',
  'Published',
  'CreatedAt',
  'UpdatedAt',
  'ConfirmedAt',
  'Revision',
  'HiddenByAdmin',
];
/**
 * 非公開の列。データの行があるのにこの見出しが無ければ CONFIG エラーにする（readTable_）。
 * 見出しが別の列に貼り付けられ、非公開の値が公開の項目として読まれている可能性があるため。
 */
const PROFILE_PRIVATE_COLUMNS_ = ['UserId', 'Email'];

/**
 * 自分のプロフィールを取得する（認証必須）。未登録なら profile は null。
 * listingStart（今の掲載開始日時）は、保存のときにそのまま送り返してもらう（api_saveMyProfile）。
 */
function api_getMyProfile(token) {
  return apiCall_(() => {
    const user = requireSessionUser_(token);
    const ss = getSpreadsheet_();
    const table = readTable_(ss, PROFILES_SHEET_, PROFILE_COLUMNS_, PROFILE_PRIVATE_COLUMNS_);
    const blacklist = readBlacklist_(ss);
    const start = currentListingStart_(ss, readSettings_(ss), Date.now(), false);
    const found = table ? findProfileRow_(table, user.sub) : null;
    // バンド名の入力候補：掲示板に出ている他の部員の名前（掲示板で公開済みの値だけ）。
    // 本人の分を含めると、消した名前が候補として残るため除く。
    const otherArtists = [];
    listedProfiles_(table, blacklist, start).forEach((p) => {
      if (p.userId !== user.sub) otherArtists.push(...p.wanted, ...p.acceptable);
    });
    const profile = found
      ? ownProfileView_(
          Object.assign({}, found.profile, {
            hiddenByAdmin: isHiddenByAdmin_(found.profile, blacklist),
            expired: isExpired_(found.profile, start),
          })
        )
      : null;
    return { email: user.email, profile, otherArtists, listingStart: listingStartText_(start) };
  });
}

/**
 * 自分のプロフィールを保存する（認証必須）。
 * @param {string} token セッショントークン
 * @param {Object} input 画面の入力（validateProfileInput_ 参照）
 * @param {?number} expectedRevision 画面に読み込んだときの Revision。未登録の状態から作るときは null
 * @param {?string} listingStart 画面に読み込んだときの掲載開始日時（api_getMyProfile の listingStart）。
 *   公開で保存するとき、今の掲載開始日時と違えば RESET（リセットの前に開いた画面から、期限切れの表示を
 *   見ないまま再掲載しないため。仕様書 §8.5）。非公開で保存するときは確かめない（掲示板に載らないため）。
 */
function api_saveMyProfile(token, input, expectedRevision, listingStart) {
  return apiCall_(() => {
    const user = requireSessionUser_(token);
    if (!rateLimitAllow_('save:' + user.sub, SAVE_RATE_LIMIT_, SAVE_RATE_WINDOW_SEC_)) {
      throw new AppError_('RATE_LIMIT', '保存の回数が多すぎます。しばらく待ってから再度お試しください。');
    }
    if (!(expectedRevision === null || (Number.isSafeInteger(expectedRevision) && expectedRevision >= 0))) {
      throw new AppError_('BAD_REQUEST', '保存の要求が不正です。画面を再読み込みしてください。');
    }
    const value = validateProfileInput_(input, Date.now());

    return withScriptLock_(() => {
      const ss = getSpreadsheet_();
      const table = ensureTable_(ss, PROFILES_SHEET_, PROFILE_COLUMNS_, PROFILE_PRIVATE_COLUMNS_);
      ensureSettings_(ss);
      ensureBlacklist_(ss);
      const blacklist = readBlacklist_(ss);
      // 掲載開始日時と確認日時は同じ時刻で決める。別々に読むと、その間にリセットの時刻が来たとき、
      // 古い画面の確認をすり抜けて確認日時だけがリセット後になる（Sol の独自チェック 2026-12-17）
      const now = Date.now();
      const start = currentListingStart_(ss, readSettings_(ss), now, true);
      const found = findProfileRow_(table, user.sub);
      const currentRevision = found ? found.profile.revision : null;
      if (currentRevision !== expectedRevision) {
        throw new AppError_(
          'CONFLICT',
          'プロフィールが別の画面で更新されています。再読み込みしてから、もう一度編集してください。'
        );
      }
      if (value.published && listingStart !== listingStartText_(start)) {
        // 新しい画面は自分で表示を新しくする。この文は、更新前の古い画面に向けたもの
        throw new AppError_('RESET', '画面が古いため保存できませんでした。画面を再読み込みしてから、もう一度保存してください。');
      }

      // 読んでから書くまでの間に、管理者が Spreadsheet で行を消したり列を動かしたりすると、位置がずれる。
      // スクリプトロックは Spreadsheet の画面での操作を止めないので、書く直前に見出しと行を確かめる。
      // 確かめてから書くまでのごく短い間の変更は防げない（docs/decisions.md ADR-005「受け入れたリスク」）。
      if (
        headerChanged_(table) ||
        (found && userIdOf_(table.sheet.getRange(found.rowNumber, table.col.UserId + 1).getValue()) !== user.sub)
      ) {
        throw new AppError_('BUSY', 'データベースが更新中です。少し待ってから再度お試しください。');
      }

      const nowIso = toJstIso_(now);
      // 新しい行の Revision は作成時刻（ミリ秒）から始める。管理者が行を消した後に作り直しても、
      // 消す前の画面が持っている Revision と一致しないようにするため。
      const revision = currentRevision ? currentRevision + 1 : now;
      const record = {
        UserId: user.sub,
        Email: user.email,
        Nickname: value.nickname,
        EnrollmentYear: value.enrollmentYear === null ? '' : value.enrollmentYear,
        Instruments: JSON.stringify(value.instruments),
        WantedArtists: JSON.stringify(value.wanted),
        AcceptableArtists: JSON.stringify(value.acceptable),
        Published: value.published,
        UpdatedAt: nowIso,
        Revision: revision,
      };
      // 公開して保存した時点を「確認日時」とする（年度リセットの判定に使う。Phase 4）
      if (value.published) record.ConfirmedAt = nowIso;
      if (!found) {
        record.CreatedAt = nowIso;
        record.HiddenByAdmin = false;
      }
      writeCells_(table, found ? found.rowNumber : table.sheet.getLastRow() + 1, record);
      appendProfileLog_(ss, user.email, found ? found.profile : null, value, found ? isExpired_(found.profile, start) : false, now);
      // ロックを外す前に書き込みを確定させる（Lock クラスの公式リファレンスの注意）
      SpreadsheetApp.flush();

      const prev = found ? found.profile : null;
      return {
        email: user.email,
        profile: ownProfileView_({
          nickname: value.nickname,
          enrollmentYear: value.enrollmentYear,
          instruments: value.instruments,
          wanted: value.wanted,
          acceptable: value.acceptable,
          published: value.published,
          // 行の HiddenByAdmin は書き換えない。画面には、Blacklist による非表示も合わせて返す
          hiddenByAdmin: isHiddenByAdmin_({ hiddenByAdmin: prev ? prev.hiddenByAdmin : false, email: user.email }, blacklist),
          createdAt: prev && prev.createdAt !== null ? prev.createdAt : now,
          updatedAt: now,
          confirmedAt: value.published ? now : prev ? prev.confirmedAt : null,
          revision: revision,
          // 公開で保存すれば確認日時は今。非公開なら掲示板に出ないので、期限切れとは言わない
          expired: false,
        }),
      };
    });
  });
}

/**
 * UserId が一致する最初の行を探す。同じ UserId の行が複数あれば警告をログに出す（値は出さない）。
 * @return {{rowNumber:number, profile:Object}|null}
 */
function findProfileRow_(table, sub) {
  let found = null;
  let duplicates = 0;
  table.rows.forEach((row, i) => {
    if (userIdOf_(cellOf_(table, row, 'UserId')) !== sub) return;
    if (found) {
      duplicates++;
      return;
    }
    found = { rowNumber: i + 2, profile: rowToProfile_(table, row) };
  });
  if (duplicates) console.warn('Profiles: duplicate UserId rows found (' + (duplicates + 1) + ' rows). The first row is used.');
  return found;
}

/** UserId のセルの値。文字列でなければ（管理者の編集で数値に変わった等）空文字として扱い、誰の行ともみなさない。 */
function userIdOf_(v) {
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * シートの行をプロフィールにする。管理者が手で書き換えた値もありうるので、型が合わないものは捨てる。
 */
function rowToProfile_(table, row) {
  const year = cellOf_(table, row, 'EnrollmentYear');
  const rev = cellOf_(table, row, 'Revision');
  const email = cellOf_(table, row, 'Email');
  return {
    userId: userIdOf_(cellOf_(table, row, 'UserId')),
    // 非公開。Blacklist との照合だけに使い、画面には返さない（publicProfileView_・ownProfileView_ に含めない）
    email: typeof email === 'string' ? email : '',
    nickname: String(cellOf_(table, row, 'Nickname')).trim(),
    enrollmentYear: typeof year === 'number' && Number.isInteger(year) ? year : null,
    instruments: parseJsonArray_(cellOf_(table, row, 'Instruments')).filter(
      (x) =>
        x &&
        typeof x === 'object' &&
        typeof x.name === 'string' &&
        x.name !== '' &&
        Number.isInteger(x.level) &&
        x.level >= LEVEL_MIN_ &&
        x.level <= LEVEL_MAX_
    ).map((x) => ({ name: x.name, level: x.level })),
    wanted: parseJsonArray_(cellOf_(table, row, 'WantedArtists')).filter((x) => typeof x === 'string' && x !== ''),
    acceptable: parseJsonArray_(cellOf_(table, row, 'AcceptableArtists')).filter((x) => typeof x === 'string' && x !== ''),
    // 安全側に倒す：公開は真偽値の TRUE のときだけ。管理者による非表示は、真偽値の FALSE 以外（空欄・"TRUE" という文字列等）すべて。
    published: cellOf_(table, row, 'Published') === true,
    hiddenByAdmin: cellOf_(table, row, 'HiddenByAdmin') !== false,
    createdAt: cellToMs_(cellOf_(table, row, 'CreatedAt')),
    updatedAt: cellToMs_(cellOf_(table, row, 'UpdatedAt')),
    confirmedAt: cellToMs_(cellOf_(table, row, 'ConfirmedAt')),
    // 数値以外（真偽値など）は型変換せずに無効とみなす（0 = 次の保存で作り直す）
    revision: typeof rev === 'number' && Number.isSafeInteger(rev) && rev >= 0 ? rev : 0,
  };
}

function parseJsonArray_(v) {
  if (typeof v !== 'string' || v.trim() === '') return [];
  try {
    const a = JSON.parse(v);
    return Array.isArray(a) ? a : [];
  } catch (e) {
    return [];
  }
}

/** 本人に返す形。UserId とメールアドレスは含めない（メールアドレスは呼び出し側がセッションから付ける）。 */
function ownProfileView_(p) {
  return {
    nickname: p.nickname,
    enrollmentYear: p.enrollmentYear,
    instruments: p.instruments,
    wanted: p.wanted,
    acceptable: p.acceptable,
    published: p.published,
    hiddenByAdmin: p.hiddenByAdmin,
    // 公開にしているが、確認日時が掲載開始日時より前で掲示板に出ない（年度リセット）
    expired: p.expired === true,
    createdAt: p.createdAt === null ? null : toJstIso_(p.createdAt),
    updatedAt: p.updatedAt === null ? null : toJstIso_(p.updatedAt),
    confirmedAt: p.confirmedAt === null ? null : toJstIso_(p.confirmedAt),
    revision: p.revision,
  };
}

/**
 * 画面の入力を検証・正規化する。問題があれば VALIDATION（最初の1件の理由を利用者向けの文で返す）。
 * 決まった項目だけを取り出し、それ以外のキー（userId・email 等）は無視する。
 *
 * @param {{nickname:string, enrollmentYear:?number, instruments:Array<{name:string,level:number}>,
 *          wanted:string[], acceptable:string[], published:boolean}} input
 */
function validateProfileInput_(input, nowMs) {
  const bad = (msg) => {
    throw new AppError_('VALIDATION', msg);
  };
  if (!isPlainObject_(input)) bad('入力の形式が不正です。画面を再読み込みしてください。');
  if (typeof input.published !== 'boolean') bad('公開設定の形式が不正です。');
  const published = input.published;

  const nickname = cleanText_(input.nickname, 'ニックネーム', NICKNAME_MAX_LEN_, bad);
  // 公開・非公開にかかわらず必須（画面で必須項目として示している。docs/decisions.md ADR-006）
  if (nickname === '') bad('ニックネームを入力してください。');

  let enrollmentYear = null;
  if (input.enrollmentYear !== null && input.enrollmentYear !== undefined && input.enrollmentYear !== '') {
    const maxYear = Number(toJstDate_(nowMs).slice(0, 4)) + 1;
    const y = input.enrollmentYear;
    if (!Number.isInteger(y) || y < ENROLLMENT_YEAR_MIN_ || y > maxYear) {
      bad('入学年度は ' + ENROLLMENT_YEAR_MIN_ + '〜' + maxYear + ' の数字で入力してください。');
    }
    enrollmentYear = y;
  }

  // 辞書は Set・Map を使う（{} だと "constructor" などのキーが最初から有ることになる）
  const instruments = [];
  const seenInstruments = new Set();
  const mainByKey = new Map(MAIN_INSTRUMENTS_.map((m) => [textKey_(m), m]));
  for (const item of listOf_(input.instruments, '楽器', INSTRUMENTS_MAX_, bad)) {
    if (!isPlainObject_(item)) bad('楽器の形式が不正です。');
    let name = cleanText_(item.name, '楽器名', INSTRUMENT_NAME_MAX_LEN_, bad);
    if (name === '') bad('楽器名を入力してください。');
    const key = textKey_(name);
    if (mainByKey.has(key)) name = mainByKey.get(key);
    if (seenInstruments.has(key)) bad('同じ楽器が2回入っています：' + name);
    seenInstruments.add(key);
    if (!Number.isInteger(item.level) || item.level < LEVEL_MIN_ || item.level > LEVEL_MAX_) {
      bad(name + 'の修練度を Lv.' + LEVEL_MIN_ + '〜' + LEVEL_MAX_ + ' から選んでください。');
    }
    instruments.push({ name: name, level: item.level });
  }

  const seenArtists = new Set();
  const artists = (list, label) =>
    listOf_(list, label, ARTISTS_PER_LIST_MAX_, bad).map((raw) => {
      const name = cleanText_(raw, 'バンド名', ARTIST_NAME_MAX_LEN_, bad);
      if (name === '') bad('バンド名が空の行があります。');
      const key = textKey_(name);
      if (seenArtists.has(key)) bad('同じバンドが2回入っています：' + name);
      seenArtists.add(key);
      return name;
    });
  const wanted = artists(input.wanted, '「やりたい」バンド');
  const acceptable = artists(input.acceptable, '「興味あり」バンド');

  return { nickname, enrollmentYear, instruments, wanted, acceptable, published };
}

function isPlainObject_(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** 配列を受け取る（未指定は空配列）。件数の上限を確かめる。 */
function listOf_(v, label, max, bad) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) bad(label + 'の形式が不正です。');
  if (v.length > max) bad(label + 'は ' + max + ' 件までです。');
  return v;
}

/**
 * 表示用の文字列に整える：Unicode 正規化（NFC）、前後の空白を除去、空白の連続を1つの半角空白に。
 * 制御文字（一般カテゴリ Cc。改行・タブを含む）と双方向テキストの制御文字（Bidi_Control）は拒否する。
 * 拒否の判定は空白の整理より前に行う（整理すると改行が空白に変わり、判定をすり抜けるため）。未指定は空文字。
 * 文字の範囲は \p{Cc}・\p{Bidi_Control} と同じものを、コードポイントで書いている（Apps Script の V8 が
 * 正規表現の Unicode プロパティに対応しているかを公式文書で確認できなかったため。Node.js 22.16 / Unicode 16.0 で一致を確認）。
 */
const FORBIDDEN_CHARS_ = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

function cleanText_(v, label, maxLen, bad) {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') bad(label + 'の形式が不正です。');
  const trimmed = v.normalize('NFC').trim();
  if (FORBIDDEN_CHARS_.test(trimmed)) bad(label + 'に使えない文字（改行・タブ等）が含まれています。');
  const s = trimmed.replace(/\s+/g, ' ');
  if (Array.from(s).length > maxLen) bad(label + 'は ' + maxLen + ' 文字以内にしてください。');
  return s;
}

/**
 * 重複判定・検索用のキー：互換分解の正規化（NFKC）と英字の小文字化のあと、読まない文字を除く。
 * - 除くもの：空白、句読点（Unicode の一般カテゴリ P：. 、 。 ・ - 〜 ' ! ? 括弧など）、~（全角の ～ は NFKC で ~ になる）。
 * - 残すもの：& # % @（読む記号）。長音の ー は文字（Lm）なので残る。★ ♪ ° などの記号（So）も残す。
 *   別のバンドを1つにまとめる方が、同じバンドを2つに分けるより重いため（例：℃-ute は NFKC で °C-ute になり、° を除くと Cute と同じになる）。
 * - 除くと何も残らないとき（「!!!」など）は、除く前の形を使う。
 * NFKC は表示を変えることがある（UAX #15）ので、保存・表示には使わず、比較にだけ使う。
 */
const SILENT_CHARS_ = /[\s\p{P}~]/gu;
const SPOKEN_MARKS_ = '&#%@';
function textKey_(s) {
  const base = String(s).normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  const key = base.replace(SILENT_CHARS_, (c) => (SPOKEN_MARKS_.indexOf(c) >= 0 ? c : ''));
  return key || base;
}
