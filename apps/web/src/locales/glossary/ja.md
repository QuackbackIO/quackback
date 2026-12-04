# Japanese (ja) conventions

Read with `glossary.json` (one Japanese word per product term; use it even where zh-cn differs). The source of meaning is `en.json`; use zh-cn only to tell apart two senses of the same English (it lacks about 950 keys), never for wording or punctuation.

## Register and form of address

- Full sentences use the polite です・ます form everywhere: admin, portal, widget, emails. Friendly and plain, not stiff keigo. Use honorifics only where Japanese software normally does: お問い合わせ, ご利用, お客様 (when the text addresses the customer).
- Never write あなた. Drop the subject, as Japanese does: "Your workspace is ready" = ワークスペースの準備ができました。 "your" usually disappears or becomes ご自身の only when needed for meaning.
- Instructions: 〜してください. Errors: 〜できませんでした。もう一度お試しください。
- Toasts and done messages: past polite, 保存しました / 削除しました (not 保存済み, which is a state label).
- Confirmation questions: この投稿を削除しますか？
- Empty states: まだ投稿はありません / 投稿はありません.
- No さん or 様 after name placeholders in UI text. Emails greet with {name}様 when the English greets by name; sign off simply (Quackbackチーム or as the English says).

## Labels and buttons (no capitalisation in Japanese)

- Buttons, menu items, tabs and headings are short. Sino-Japanese and katakana actions are bare nouns without する (保存, 削除, 変更を保存, 投稿を削除, エクスポート); native verbs stay in dictionary form (閉じる, 開く, 元に戻す, 外す). No 。 at the end of labels.
- Status labels are states: 解決済み, 公開済み, スヌーズ中, 未割り当て.
- Placeholders: 投稿を検索… (object + を + verb stem noun).
- Latin words keep their source casing (Copilot, Messenger, SLA, CSV, Webhook).
- Katakana: long vowel mark at the end as in modern Microsoft style (ユーザー, メンバー, カテゴリー, コネクター, サーバー). No ・ inside katakana compounds (ヘルプセンター).
- Keep short UI labels short. If the English is one word, aim for 2 to 6 characters.

## Punctuation and spacing

- Sentence marks are full width: 、 。 ？ ！ ： （ ）. One 。 ends each sentence; keep the English sentence count roughly, but merge or split if it reads better.
- Quotes: 「」, nested 『』. Quoted names and placeholders: 「{name}」を削除しますか？
- Colon after a label: full width, no space: ボード：{name}. A colon the English uses inside a sentence often becomes 、 or a new sentence.
- Ellipsis: the single character … (never ... or ・・・). Progress strings: <noun>中… (保存中…, 読み込み中…, 送信中…, 削除中…).
- Spacing: no space between Japanese and digits, Latin words or placeholders: {count}件の投稿, {name}が返信しました, Copilotを一時停止, 最近7日間. Keep spaces that are part of Latin text (Quackback AI) and the spaces around separators copied from English such as " · ".
- No em dash, en dash or horizontal bar (U+2014, U+2013, U+2015), and no ー used as a dash. Replace with 、 ： or a new sentence. Ranges: 5〜30分 or 5から30分 (〜 is the wave dash, allowed).
- ICU syntax stays half width: { } , # and <tags>. Never put full-width braces or commas inside the ICU structure.
- Arrows in text (→) stay as written.

## Dates, times and numbers in text

- Code formats real dates and numbers through Intl; do not reformat placeholders. When writing a date or time in words: 2026年12月3日, 12月3日（木）, 24-hour 14:30.
- Digits are half width. Thousands separator comma (1,234). Percent 50%. Units without space: 5MB, 30分, 24時間, 7日間.
- Counters: 件 for posts, conversations, tickets, articles, results, items, comments, messages; 人 for people (users, teammates, voters, subscribers); 票 for votes; 回 for times and runs; 席 for seats; 個 for other countable things (tags, services, monitors, tools).

## Plurals and ICU

- Japanese needs only the `other` category. Write `{count, plural, other {#件の投稿}}`, drop `one`, keep `#`.
- Keep any exact branches (=0, =1) the English has, and keep every select key exactly (translate only the text inside).
- Keep every placeholder name and every <tag> exactly; move them to where Japanese word order needs them.
- Japanese word order often puts the placeholder first: "Assigned to {name}" = {name}に割り当てました.

## Words that stay in English

Closed list. These stay in Latin letters, including when a value is only that word (the validator reports such values as "identical to English"; that line is expected for exactly these):

Quackback, Quackback AI, Copilot, Messenger, MCP, Markdown, SLA, CSAT, SSO, API, CSV, PDF, AI, URL, Webhook, OAuth, SAML, OIDC, SDK, JSON, HTML, ID, Slack, GitHub, Linear, Jira and other third-party product names, code, URLs, email examples (you@example.com) and keys.

Everything else is Japanese or katakana per the glossary. Example placeholders that are copy (company "Acme Inc", plan "Scale") are localised (株式会社サンプル, プレミアム).
