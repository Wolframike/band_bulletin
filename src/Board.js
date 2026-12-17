/**
 * 掲示板（公開情報の取得）。認証は不要。
 *
 * 公開する項目は publicProfileView_ で明示的に選ぶ。UserId（sub）とメールアドレスは返さない。
 * 検索・絞り込み・並べ替えはブラウザ側で行う（要件 4.5）。
 */
function api_getBoard() {
  return apiCall_(() => {
    const ss = getSpreadsheet_();
    const table = readTable_(ss, PROFILES_SHEET_, PROFILE_COLUMNS_, PROFILE_PRIVATE_COLUMNS_);
    const settings = readSettings_(ss);
    return {
      profiles: listedProfiles_(table, readBlacklist_(ss)).map(publicProfileView_),
      levelLabels: settings.levelLabels,
      mainInstruments: MAIN_INSTRUMENTS_.slice(),
    };
  });
}

/**
 * 掲示板に出すプロフィール（確認日時の新しい順）。table が null なら空。
 * @param {Set<string>} blacklist readBlacklist_ の戻り値
 */
function listedProfiles_(table, blacklist) {
  const seen = new Set();
  const listed = [];
  (table ? table.rows : []).forEach((row) => {
    const p = rowToProfile_(table, row);
    // 同じ UserId の行が複数あれば最初の行だけを使う（保存時と同じ規則）
    // UserId が文字列でない行（管理者の編集で壊れた行）は出さない
    if (p.userId === '' || seen.has(p.userId)) return;
    seen.add(p.userId);
    if (isListed_(p, blacklist)) listed.push(p);
  });
  listed.sort((a, b) => b.confirmedAt - a.confirmedAt);
  return listed;
}

/** 掲示板に出すか。年度リセットによる掲載期限の判定は Phase 4 で加える。 */
function isListed_(p, blacklist) {
  return p.published && !isHiddenByAdmin_(p, blacklist) && p.nickname !== '' && p.confirmedAt !== null;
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
