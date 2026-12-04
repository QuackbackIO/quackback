# Korean (ko) conventions

Use `glossary.json` for every product term, spelled and spaced exactly as written there. If a term is missing, pick one and use it the same way everywhere in your part.

## Register and address

- One register for the whole product, admin, portal, widget and email alike: **해요체** (polite, friendly). The norm in Korean apps (Toss, Kakao, Notion, Slack Korean). Never 합니다체 (stiff) and never 반말.
- Never write "당신", "너" or "귀하". Drop the subject; Korean does not need it. "Your posts" = "내 게시물" in a label, and just "게시물" when the context is clear.
- The product speaks as "저희" only when English says "we/us" about the company or team: "Let us know" = "저희에게 알려 주세요".
- People's names take 님: "{name}님", "{actor}님이 게시물을 병합했어요". Never 님 after a company or workspace name.
- Requests use "~해 주세요" (with a space), not "~하십시오" or "~하시기 바랍니다".

## Sentence forms by string type

| Type                   | Form                                     | Example                                                                                                     |
| ---------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Button, menu item, tab | Noun or noun + noun, no ending           | Save = 저장, Copy link = 링크 복사, Create ticket = 티켓 만들기                                             |
| Portal call to action  | ~하기 where English is a full invitation | Sign up = 가입하기, Contact us = 문의하기                                                                   |
| Heading, field label   | Noun phrase                              | Office hours = 운영 시간                                                                                    |
| State badge            | ~됨 / ~ 중                               | Published = 게시됨, Pending = 대기 중                                                                       |
| Progress               | ~ 중…                                    | Saving… = 저장 중…, Loading… = 불러오는 중…                                                                 |
| Success toast          | ~했어요 (active)                         | Post deleted = 게시물을 삭제했어요                                                                          |
| Error                  | ~하지 못했어요 / ~할 수 없어요           | Failed to merge post = 게시물을 병합하지 못했어요                                                           |
| Error with next step   | + 다시 시도해 주세요.                    | Could not subscribe. Please try again. = 구독하지 못했어요. 다시 시도해 주세요.                             |
| Confirm title          | ~할까요?                                 | Delete monitor? = 모니터를 삭제할까요?                                                                      |
| Empty state            | 아직 ~이/가 없어요                       | No articles yet = 아직 아티클이 없어요                                                                      |
| Description, help text | ~해요 / ~돼요                            | Only the services you pick below. = 아래에서 선택한 서비스에만 적용돼요.                                    |
| Email body             | 해요체, same as the app                  | You received this email because you follow this post. = 이 게시물을 팔로우하고 있어서 이 이메일을 받았어요. |

## Particles after placeholders

A placeholder's last sound is unknown, so 을/를, 이/가, 은/는, 와/과 and (으)로 cannot be chosen. In order of preference:

1. Use a particle that never changes: 에, 에서, 에게, 의, 도, 만, 까지, 부터, 마다. "{board}에 게시됨".
2. Put a glossary noun after the placeholder and attach the particle to that noun: "“{title}” 게시물을 삭제할까요?", "{name}님이", "{count}개를".
3. Rephrase so the placeholder ends the clause: "상태: {status}", "{date}까지".
4. Never write dual forms like 을(를) or (이)가.

## Numbers and counters

- Number and counter are written together with no space: "{count}개", "{days}일", "{count}명".
- Counters: 개 (posts, comments, articles, collections, tags, messages, monitors, seats, workflows), 건 (conversations, tickets, incidents), 명 (people, users, teammates, members, voters, subscribers, customers, visitors), 표 (votes), 곳 (companies), 일/시간/분/초 (time).
- Word order: noun then count. "# posts" = "게시물 #개".
- Thousands separator comma (1,234); percent with no space (50%).

## Dates and times

- Placeholders already format dates and times in Korean; do not rewrite them.
- When writing a date in text: "2026년 12월 3일", "12월 3일 (수)". Times: "오후 3:30".
- Relative: "방금", "{count}분 전", "오늘", "어제", "지난 {days}일". "Due {date}" = "{date}까지".

## Capitalisation and punctuation

- Korean has no case. Latin names keep their own case: Quackback, Quackback AI, Copilot, API, SSO.
- Use ASCII punctuation: `:` `?` `!` `.` `,` `( )`. No space before them, one space after `:` and `,`. Full-width ：（）are wrong.
- Quotes: “…” for quoted names and titles (“{title}”). Straight quotes only inside code.
- Ellipsis: the single character `…`, as in the English.
- End punctuation follows the English: a label without a full stop stays without one; a sentence keeps its full stop.
- No em or en dashes. Use a comma, a colon or a new sentence. Middle dot `·` and arrows (`→`) stay where the English has them.
- Spacing (띄어쓰기) follows standard rules; glossary compounds are spaced exactly as listed (받은 편지함, 헬프 센터, 상태 페이지, 미리 보기, 실행 취소).
- Loanword spellings are fixed: 메시지, 워크플로, 웹훅, 워크스페이스, 대시보드, 템플릿, 세그먼트.

## UI paths

- Paths to screens use the Korean labels: "Settings → General" = "설정 → 일반", "Preferences > Appearance" = "환경설정 > 화면". Keep the English separator character.

## Words that stay in English

Quackback, Quackback AI, Copilot, AI, API, SSO, SAML, OIDC, SLA, CSAT, CSV, JSON, HTML, URL, ID, RSS, DNS, SPF, DKIM, MCP, Zap, and third-party product names (Slack, GitHub, Jira, Linear, Stripe, Zapier, HubSpot, Intercom…). Never transliterate Quackback. Everything else is translated.

The validator flags a value identical to English. For a label that is only one of the names above (Copilot, Quackback AI, CSAT), the flag is expected and can be ignored; do not add Korean just to silence it. Mixed labels still get Korean: "Webhooks" = "웹훅", "Webhook URL" = "웹훅 URL".

## Plurals and ICU

- Korean has one plural category, **other** (`Intl.PluralRules('ko')`). Write `{count, plural, other {게시물 #개}}`. Drop `one`. Keep and translate any exact match (`=0`, `=1`) the English has; keep `#`.
- Nouns do not change for number; never add 들 just to mark a plural.
- Keep every placeholder name, `<tag>` and select key exactly. Translate text inside select branches and tags, and move them where Korean word order needs them (verbs go last).
- Never translate keys, placeholder names, code, URLs or example emails (you@example.com).

## Style

- Translate meaning, not words. Korean puts the verb last and modifiers before the noun.
- Short labels stay short: two to six syllables where the English is one or two words.
- Prefer native, plain wording over Sino-Korean stacks: "다시 시도" not "재시도 수행".
- Workspace-written names (boards, statuses, teams, custom roles) are data and are never translated.
