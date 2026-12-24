# Quackback in Portuguese (Portugal), pt-pt

Write European Portuguese, not Brazilian. Do not copy from `pt-br.json`: use it only to understand meaning. Use `pt-pt.json` for every product term.

## Register and form of address

- Polite and friendly, as software in Portugal usually is. Address the reader with third-person verb forms and **no pronoun**: "Pode alterar isto mais tarde.", "Tem a certeza?", "Introduza o seu e-mail."
- Never "você" spelled out, never "tu". Possessives: "o seu", "a sua", "os seus" ("a sua conta").
- Instructions in sentences use the third-person imperative: "Tente novamente.", "Verifique o seu e-mail."
- Buttons, menu items and short actions use the **infinitive**: "Guardar", "Eliminar", "Iniciar sessão", "Criar publicação", "Ver tudo".
- Progress uses "a" + infinitive, never the gerund: "A guardar…", "A carregar…", "A enviar…". Not "Salvando…".
- The team speaking to customers uses "nós": "Vamos responder em breve.", "Enviaremos um e-mail."

## European vocabulary and spelling

- Spelling follows the 1990 agreement as used in Portugal: ação, atual, direção, ótimo, receção, but contacto, facto, secção.
- PT, not BR: utilizador, equipa, ficheiro, ecrã, definições, guardar, eliminar, transferir, carregar (upload), palavra-passe, registo, telemóvel, anónimo, planeado, inquérito, faturação, estado (status).
- PT accents: anónimo, económico, académico, género, António.
- Prefer "está a + infinitive" over the gerund in sentences: "Está a escrever…" (typing indicator), "Estamos a verificar".

## Capitalisation

- Sentence case everywhere, like the English source: only the first word and proper names take a capital. "Centro de ajuda", "Novo fluxo de trabalho", "Iniciar sessão".
- Days and months are lowercase: "segunda-feira", "3 de dezembro".
- Product names keep their case: Quackback, Quackback AI, Copilot, GitHub, Slack.

## Punctuation

- Quotes: use « » for quoted words and names in prose ("Clique em «Guardar»", "«{name}» foi eliminado"). Keep any straight quote that is part of code, an attribute or an ICU escape exactly as in the source. English apostrophes (') have no equivalent; rewrite.
- No space before a colon, question mark, exclamation mark or semicolon.
- No em or en dashes ever. Use a comma, a colon, parentheses or a new sentence.
- Keep the ellipsis character "…" where English uses it.
- Keep a trailing full stop only where the English has one.

## Dates, times and numbers in text

- Dates and numbers inside `{placeholders}` are formatted by the app; never rewrite them.
- When writing a date in words: "3 de dezembro de 2026", "3 dez.". Numeric: 03/12/2026 (day first).
- Time: 24-hour, "14:30" or "14h30". Ranges: "das 9:00 às 17:00".
- Numbers: decimal comma, space as thousands separator ("12 345,67"). Currency after the number with a space: "29 €". Percent: "50%".
- Units of time: "5 min", "2 h", "3 dias".

## Words that stay in English

Quackback, Quackback AI, Copilot, AI only inside "Quackback AI" (elsewhere "IA"), feedback, roadmap, Changelog, ticket, widget, messenger, portal, webhook, lead, chat, spam, SLA, CSAT, link, online, emoji, API, SDK, SSO, MCP, URL, HTML, CSS, JSON, CSV, PDF, npm, and third-party product names. Treat English loanwords as masculine ("o feedback", "o ticket", "o roadmap") except "a macro". Do not translate placeholder names, ICU keywords, tags, code, URLs or keys.

## Plurals

- `Intl.PluralRules('pt-PT')` categories: one, many, other.
- **one** is exactly 1. **0 is other**, unlike pt-BR: "0 publicações", "nenhuma publicação" if the English has a `=0` case.
- **many** applies only to exact millions; it is optional (the validator accepts its absence, and the runtime falls back to other). Write `one` and `other` and keep any `=0`/`=1` cases from English.
- Example: `{count, plural, one {# conversa} other {# conversas}}`.

## Gender agreement

Many labels are adjectives on a noun that is not shown. Match the noun from the key: conversa and publicação are feminine ("Aberta", "Fechada", "Resolvida", "Adiada", "Publicada"); ticket, artigo and quadro are masculine ("Aberto", "Publicado"). Where the noun is unclear, prefer an invariable phrase ("Sem atribuição", "Em curso").

## Length

Short UI labels stay short. Prefer the shorter natural phrase ("Ver tudo", not "Ver todos os itens"). Drop articles in labels where natural.
