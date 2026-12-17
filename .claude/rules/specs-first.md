# 一次資料の仕様を確認してから設計・実装するルール

2026-12-10 ユーザーの指示による。

## 対象

規格や公式の仕様がある技術を、設計・実装・変更する場合すべて。例を挙げる。

- OAuth 2.0 / OpenID Connect / JWT
  - 例：RFC 6749、RFC 9700（OAuth 2.0 Security BCP）、RFC 7636（PKCE）、OpenID Connect Core 1.0
- HTTP、Cookie、CORS、CSRF 対策
- ブラウザの仕様
  - 例：Web Storage、iframe の sandbox、画面遷移とユーザー操作の扱い（WHATWG HTML 等）
- Google Apps Script・Google Identity の公式ドキュメント

## 手順

1. 設計の前に、該当する一次資料を確認する。
   - 一次資料とは、RFC、OpenID Foundation の仕様、WHATWG / W3C の仕様、Google の公式ドキュメントを指す。
   - 新しい BCP が古い RFC を更新している場合は、新しい方に従う（例：RFC 9700）。
2. 一次資料の要件（MUST / SHOULD 等）に沿って設計する。
   - 記憶だけで判断しない。
   - 原文を取得できなかった場合は、取得できなかったことを明記する。
3. 次の設計は、理由とリスクをユーザーに示し、承認を得てから進める。
   - MUST に反する設計
   - 理由があって SHOULD に従わない設計
4. 判断と根拠を `docs/decisions.md` に記録する。根拠は、文書名・節番号・確認日で示す。
5. 公式に文書化されていない挙動（実験で観察しただけの挙動）に頼る場合は、次のようにする。
   - 頼らずに済む代替を先に検討する。
   - 頼る場合は、その挙動と確認日を `docs/decisions.md` に記録する。
