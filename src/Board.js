/**
 * 掲示板（公開情報の取得）。認証は不要。
 *
 * 公開する項目は publicProfileView_ で明示的に選ぶ。UserId（sub）とメールアドレスは返さない。
 * 検索・絞り込み・並べ替えはブラウザ側で行う（要件 4.5）。
 * 掲載開始日時より前に確認されたプロフィールは出さない（年度リセット。Reset.js）。
 */
function api_getBoard() {
  return apiCall_(() => readBoard_(true));
}

/**
 * 掲示板の内容（api_getBoard の data と同じ形）。
 * 3枚のシートは Sheets API の1回の呼び出しで読む。失敗したら SpreadsheetApp で読む（ADR-013）。
 * @param {boolean} mayWrite false なら Spreadsheet に何も書かない（doGet 用）。
 *   その場合、掲載開始日時を Settings に書く必要があれば（リセットの直後の数回）null を返す。
 *   呼び出し側（画面）は api_getBoard で取り直し、そちらが書く。
 */
function readBoard_(mayWrite) {
  const t = readBoardTables_();
  const settings = settingsFromTable_(t.settings);
  const now = Date.now();
  let start = listingStartMs_(settings.reset, now);
  if (listingStartNeedsWrite_(settings.reset, start, now)) {
    if (!mayWrite) return null;
    start = currentListingStart_(t.ss || getSpreadsheet_(), settings, now, false);
  }
  return {
    profiles: listedProfiles_(t.profiles, blacklistFromTable_(t.blacklist), start).map(publicProfileView_),
    levelLabels: settings.levelLabels,
    mainInstruments: MAIN_INSTRUMENTS_.slice(),
  };
}

/**
 * 掲示板に使う3枚の表（Profiles・Settings・Blacklist）。無いシートは null。
 * Sheets API で読めなければ（シートが無いときを含む）、SpreadsheetApp で読み、ss も返す。
 * @return {{profiles:?Object, settings:?Object, blacklist:?Object, ss:?Object}}
 */
function readBoardTables_() {
  const id = spreadsheetId_();
  const v = batchReadValues_(id, [PROFILES_SHEET_, SETTINGS_SHEET_, BLACKLIST_SHEET_]);
  if (v) {
    return {
      profiles: tableFromValues_(null, PROFILES_SHEET_, v[0], PROFILE_COLUMNS_, PROFILE_PRIVATE_COLUMNS_),
      settings: tableFromValues_(null, SETTINGS_SHEET_, v[1], SETTINGS_REQUIRED_, SETTINGS_REQUIRED_),
      blacklist: tableFromValues_(null, BLACKLIST_SHEET_, v[2], BLACKLIST_COLUMNS_, ['メールアドレス']),
      ss: null,
    };
  }
  const ss = SpreadsheetApp.openById(id);
  return {
    profiles: readTable_(ss, PROFILES_SHEET_, PROFILE_COLUMNS_, PROFILE_PRIVATE_COLUMNS_),
    settings: readTable_(ss, SETTINGS_SHEET_, SETTINGS_REQUIRED_, SETTINGS_REQUIRED_, true),
    blacklist: readTable_(ss, BLACKLIST_SHEET_, BLACKLIST_COLUMNS_, ['メールアドレス']),
    ss,
  };
}

/**
 * 掲示板に出すプロフィール（確認日時の新しい順）。table が null なら空。
 * @param {Set<string>} blacklist readBlacklist_ の戻り値
 * @param {?number} startMs 掲載開始日時（currentListingStart_ の戻り値）
 */
function listedProfiles_(table, blacklist, startMs) {
  const seen = new Set();
  const listed = [];
  (table ? table.rows : []).forEach((row) => {
    const p = rowToProfile_(table, row);
    // 同じ UserId の行が複数あれば最初の行だけを使う（保存時と同じ規則）
    // UserId が文字列でない行（管理者の編集で壊れた行）は出さない
    if (p.userId === '' || seen.has(p.userId)) return;
    seen.add(p.userId);
    if (isListed_(p, blacklist, startMs)) listed.push(p);
  });
  listed.sort((a, b) => b.confirmedAt - a.confirmedAt);
  return listed;
}

/** 掲示板に出すか：公開にしていて、管理者が外しておらず、掲載開始日時以後に確認した。 */
function isListed_(p, blacklist, startMs) {
  return (
    p.published &&
    !isHiddenByAdmin_(p, blacklist) &&
    p.nickname !== '' &&
    p.confirmedAt !== null &&
    !isExpired_(p, startMs)
  );
}

/** 管理者が外したか：その行の HiddenByAdmin か、Blacklist シートにアドレスがあるか。 */
function isHiddenByAdmin_(p, blacklist) {
  return p.hiddenByAdmin || blacklist.has(emailKey_(p.email));
}

/** 公開してよい項目だけを返す。ここに項目を足すときは、要件 11（公開しない情報）を確認すること。 */
function publicProfileView_(p) {
  return {
    nickname: p.nickname,
    enrollmentYear: p.enrollmentYear,
    instruments: p.instruments,
    wanted: p.wanted,
    acceptable: p.acceptable,
    confirmedAt: toJstDate_(p.confirmedAt),
  };
}
