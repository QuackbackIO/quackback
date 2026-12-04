# Vietnamese (vi) conventions

Use `glossary.json` for every product term. If a term is missing, pick one and use it the same way everywhere in your part.

## Register and address

- Address the reader as **bạn** (polite, friendly, the norm in Vietnamese software). Never "anh/chị", "quý khách" or "mày".
- The product and the workspace speak as **chúng tôi**. "Let us know" = "Hãy cho chúng tôi biết".
- Keep it warm and plain, not stiff. Prefer "Vui lòng…" only in errors and instructions; elsewhere use a direct verb ("Nhập email của bạn").
- Buttons and menu items are bare verbs, no "Hãy" or "Vui lòng": "Lưu", "Gửi", "Tạo phiếu hỗ trợ".
- Drop "của bạn" when the context already makes it clear; Vietnamese reads heavy with it in every label.

## Capitalisation

- Sentence case everywhere: only the first letter of a label, title, button or sentence is capital. "Lưu thay đổi", "Trung tâm trợ giúp", not "Lưu Thay Đổi".
- Proper names keep their own case: Quackback, Quackback AI, Copilot, Slack, GitHub.

## Spelling

- Use the traditional tone-mark placement common in Vietnamese UIs: **hóa, hủy, xóa, khóa, thủy, hòa** (not hoá, huỷ, xoá).
- Use precomposed Unicode (NFC) characters.

## Punctuation and spacing

- No space before `:`, `?`, `!`, `,`, `.`; one space after. "Trạng thái: Đã đóng".
- Quotes: “…” for quoted words and names. Keep straight quotes only inside code or placeholders.
- Ellipsis: the single character `…`, as in the English ("Đang lưu…").
- No em or en dashes. Use a comma, a colon or a new sentence. A hyphen only inside a word or range is fine ("1-5").
- Keep the English's end punctuation: a label without a full stop stays without one.

## Dates, times and numbers

- Placeholders already format dates and numbers in Vietnamese; do not rewrite them.
- When writing a date in text: day before month, "3 tháng 12, 2026" or "03/12/2026". Times are 24-hour: "14:30".
- Numbers: decimal comma, thousands dot (1.234,5). Percent with no space: "50%".
- Put the number before the noun with no classifier needed for most counts: "{count} bài đăng", "7 ngày", "{count} thành viên".
- Relative times: "vừa xong", "{n} phút trước", "hôm nay", "hôm qua".

## Words that stay in English

Quackback, Quackback AI, Copilot, AI, API, SSO, SAML, OIDC, SLA, CSAT, URL, CSV, JSON, HTML, Markdown, webhook, token, email, spam, ID, and third-party product names (Slack, GitHub, Jira, Linear, Stripe, Zapier…). Everything else is translated; never leave an English word just because it is short.

## Plurals and ICU

- Vietnamese has one plural category: **other**. Write `{count, plural, other {# bài đăng}}`. Drop `one`; keep any exact match (`=0`, `=1`) the English has, translated.
- Nouns do not change for number, so do not add "các/những" just to mark a plural.
- Keep every placeholder name, `<tag>` and select key exactly. Translate the text inside select branches and tags; move them where Vietnamese word order needs them.
- Never translate keys, placeholder names, code, URLs or example emails.

## Style

- Translate meaning, not words. Vietnamese puts the modifier after the noun: "Custom domains" = "Tên miền tùy chỉnh".
- Short labels stay short; status values are short states ("Đã đóng", "Đang mở", "Chưa giao").
- Error messages: say what went wrong plainly, "Không thể lưu thay đổi." rather than "Lưu thay đổi thất bại."
- Empty states: "Chưa có bài đăng nào", "Không có kết quả".
