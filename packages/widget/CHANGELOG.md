# @quackback/widget

## Unreleased

- A browser that sends Do Not Track or Global Privacy Control no longer gets a device id in the host page's `localStorage`, and one stored earlier is removed the next time the widget loads. Page views from these browsers were already not counted.

## 0.1.7 - 2026-12-14

The reply preview, the What's new card, the updates dot, the `message` and `whats-new` events, a working `email-submitted` event, the `unread` breakdown and the phone safe areas need Quackback 0.17.0 or later. With an older server they stay off and everything else works as in 0.1.6.

- The `locale` option is documented as each user's own language: the language a person chose in Quackback comes first, then `locale`, then the visitor's browser, then the workspace's main language. An identified person's `locale` is recorded as their detected language, which emails use when the person has not chosen a language and none was set for them through the REST API or MCP. Leave it out when your app has one fixed language. The README's new Language section gives the order.
- Screen readers hear the launcher as "Open help" (or your launcher label) with what its badge shows, for example "Open help, 2 unread" or "Open help, new updates", and "Close help" while the panel is open, in the visitor's language when `init` passes a `locale`. The panel is announced as a dialog named in the same language.
- Opening the panel from the launcher or your own help button moves keyboard focus into it, and closing it returns focus to whatever opened it (or to the launcher if that is gone). An `open()` call while the visitor is typing in a field leaves their focus there, and in browsers that report user activation, so does an open on a timer or a route change.
- The desktop panel is taller (up to 704px) and narrower windows shrink it to fit, with rounder corners and a softer shadow. The launcher keeps the same shadow after a hover.
- Phones held sideways get the full-screen panel too, and on phones the panel stays above the on-screen keyboard while typing.
- With reduced motion turned on in the visitor's system settings, the panel and launcher no longer animate, including when the setting changes while the page is open.
- `hideLauncher()` hides the greeting bubble along with the button, and `showLauncher()` works after `init({ launcher: false })`.
- The launcher's badge counts unread replies and ticket updates. When only changelog entries are unread it shows a small dot instead of a number.
- The greeting bubble waits five seconds before it shows, stays away for a week after the visitor dismisses it (was the rest of the browser session), and does not show on phones.
- The greeting, the "What's new" card and the reply preview are dark when the launcher's colours are: with a dark theme, or with a theme that follows the visitor while their system is dark. A light-only theme keeps white cards. With a theme that follows the visitor, the launcher and the cards switch as soon as the system does.
- `logout()` on an open panel closes it and fires the `close` event.
- A "What's new" card above the closed launcher shows the newest unread changelog entry when the workspace shows new updates as a Card. Clicking it opens the widget on that entry, and dismissing it hides the card until a newer entry is published. The new `whats-new` event (`{ count, entryId }`) fires the first time the card shows an entry to a visitor.
- An entry set to Dot under "On the launcher" in its settings is left out of the "What's new" card and its count, and still counts towards the unread badge.
- Unread changelog entries are those published after a visitor's first visit on a device, even if they never open the changelog. Before, nothing counted as unread until the visitor had opened the changelog once, so the badge and the "What's new" card never showed for visitors who had not.
- The "What's new" card covers entries published after a visitor's first visit on a device: entries already unread on the first visit are recorded without showing the card or firing `whats-new`.
- `init({ whatsNew: false })` keeps the "What's new" card off on that page, and `Quackback.whatsNew(true | false)` switches it while the page is open. The unread badge is unchanged. A later `init` without the option keeps the last choice, and a call made before `init` holds.
- A reply preview card above the closed launcher shows the newest unread replies from a teammate or the AI assistant, under the author's photo or initials and name, with a "Reply to ..." field that opens the conversation with the message box focused. Dismissing it hides it until a newer reply; the badge stays. It goes ahead of the "What's new" card and the greeting. The workspace can show the whole reply instead, or only the badge, and can flash the reply in the page title while the visitor is on another tab.
- `Quackback.open({ view: 'messages', conversationId })` opens one conversation with its message box focused, and the `open` event carries `conversationId`.
- The `unread` event payload adds `messages`, `changelog` and `tickets` beside the unchanged `count`.
- The new `message` event (`{ conversationId, author: { name, avatarUrl }, preview }`) fires once for each new unread reply in any of the visitor's conversations (the 20 newest at each check) that arrives while the page is open or since the visitor's last visit on that device, whichever way the workspace shows replies, including the badge only, so you can build your own indicator.
- The unread count refreshes as soon as the visitor comes back to the page, instead of on the next poll.
- A reply that arrives while the widget is closed stays unread. Before, a conversation left open in the closed panel marked each new reply read, so the badge and the `unread` event never fired for it.
- The `email-submitted` event fires when an anonymous visitor gives their email in a ticket form, once per conversation. Before, the panel never sent it.
- `Quackback.open({ view: 'feedback' })` opens the feedback list. The `open` event reports the view the host asked for, even when that surface is turned off.
- On phones, the panel's header and bottom bar stay clear of the browser toolbars, the system navigation bar and the notch, including on pages that draw under them (`viewport-fit=cover`).
- Script-tag installs can read state with `Quackback('isOpen')`, `Quackback('getUser')` and `Quackback('isIdentified')`.
- The SDK only accepts messages from the panel iframe on the page now. Before, a message from another window on the same origin, such as a removed panel's last reply, could change `getUser()`, the unread count or open a link in a new tab.
- With Quackback 0.17.0, the newest `identify()` wins: a sign-in that answers after a `logout()` or a later `identify()` is dropped, and a failed `identify()` for someone new signs the panel out of the previous person instead of leaving their conversations on screen.
- `useQuackbackInit` calls `logout()` when `identity` goes back to `undefined`, so signing out of your app signs out of the widget. A visitor who was never identified keeps their anonymous session.
- New "Signing out and switching users" section in this README.
- The "What's new" card goes only to the page hosting the widget, like reply previews, so another site cannot read which entries a visitor can see. A host page with no web origin (a sandboxed iframe, a `file://` page or some app webviews) no longer gets the card, as it already gets no reply previews or identify results. A card or reply preview the panel sent for a visitor who then calls `logout()` is not shown to the signed-out visitor.
- `locale` autocompletes 35 more languages: Italian, European Portuguese, Swedish, Danish, Norwegian, Finnish, Turkish, Indonesian, Romanian, Hungarian, Japanese, Korean, Vietnamese, Hebrew, Persian, Urdu, Hindi, Bengali, Malay, Filipino, Czech, Slovak, Greek, Bulgarian, Croatian, Serbian, Bosnian, Slovenian, Lithuanian, Latvian, Estonian, Catalan, Swahili, Mongolian and Uzbek. The launcher and panel names screen readers hear come in each of them.

## 0.1.6 - 2026-11-23

- The package is now MIT licensed (was AGPL-3.0), so you can ship it in closed-source apps. The script-tag `sdk.js` is built from this package and is MIT too. The Quackback server stays AGPL-3.0.
- `tracking: false` on `init` keeps host-page visitor analytics off (no pageview beacons, no new device id), and `Quackback.tracking(true | false)` switches it at runtime, so a site can wait for analytics consent while the launcher stays available. `tracking(false)` also removes the stored device id. A withdrawal made before `init` holds, and `init` without the option keeps the last choice.
- `Quackback.open` types now include `{ view: 'messages' }` and `{ view: 'tickets' }`, the two views the iframe already accepts, and the `open` event's `view` type includes `chat`, `messages` and `tickets`.
- `Quackback.open` honours the documented deep links to a view.
- The React adapter accepts React 18 as well as 19.
- The launcher's unread badge reads at 4.8:1 (was 3.8:1).
- The config.json install ping now includes `?sdk=<version>` so the instance can tell an npm/file embed is behind and prompt an update on the widget settings page.
- `Quackback.version` / `SDK_VERSION` expose the package version to host apps.

## 0.1.5 - 2026-05-18

- Fix: `Quackback("init", { launcher: false, placement: "left" })` from a script-tag install now applies your options instead of silently keeping the default launcher and right-side placement. A repeat `init` call also reconfigures cleanly.

## 0.1.4 — 2026-04-17

- Launcher fade-in is slower (≈450 ms) and waits ~600 ms after the theme fetch resolves before appearing, for a gentler entrance that doesn't compete with the host page finishing its own render.

## 0.1.3 — 2026-04-17

- Honour the server's `themeMode` when resolving launcher colors. If the server is in dark mode, use `darkPrimary` + `darkPrimaryForeground`; otherwise use the light pair. Keeps the launcher in sync with the iframe's branding.

## 0.1.2 — 2026-04-17

Security hardening:

- `init` now rejects any `instanceUrl` that isn't an `http:` or `https:` URL. Prevents `javascript:` URLs from loading into the panel iframe if an integrator accidentally lets user input reach `init()`.
- `window.open` for iframe-dispatched navigation now uses `noopener,noreferrer`, and only http(s) URLs are allowed. Prevents tabnabbing via the new tab's `window.opener` and blocks `javascript:` exploitation through the navigation channel.
- Dev dependency `happy-dom` bumped to `^20.8.9` to resolve three Dependabot alerts (CVE-2024-51757, CVE-2025-61927, CVE-2026-34226). These vulnerabilities were only reachable during test runs and never shipped to consumers of the package, but the bump removes the advisory.

The published package continues to have zero runtime dependencies (React is an optional peer).

## 0.1.1 — 2026-04-17

- Launcher now stays hidden until the server theme is applied, avoiding a brief flash of the default color before the brand color lands. A 1.5 s fallback reveal ensures the launcher still shows if the config fetch is slow or fails.
- Default launcher colors updated to Quackback branding (black background, amber-400 icon) for the pre-theme and fallback state.

## 0.1.0 — 2026-04-17

Initial release. Extracted from the Quackback monorepo.

- Vanilla JS: `Quackback.init`, `.identify`, `.logout`, `.open`, `.close`, `.showLauncher`, `.hideLauncher`, `.on`, `.off`, `.metadata`, `.destroy`, `.isOpen`, `.getUser`, `.isIdentified`
- React (`@quackback/widget/react`): `useQuackbackInit`, `useQuackback`, `useQuackbackEvent` — singleton + hooks, no provider
- TypeScript types for all methods and events; discriminated `Identity` union (`{ id, email } | { ssoToken }`); discriminated `OpenOptions` for deep-link targets
- IIFE bundle for script-tag users (served by Quackback at `/api/widget/sdk.js`)
- Theme and tab visibility are server-driven — admin configures them in Quackback; there is no client override
