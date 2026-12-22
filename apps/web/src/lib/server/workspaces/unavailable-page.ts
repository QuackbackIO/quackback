/**
 * What a visitor sees when the workspace at this address is not serving.
 *
 * The visitor is the workspace's own customer — someone opening its portal,
 * its widget or its custom domain — not the team that runs it. So the
 * registry's reason (`deleted`, `trial_ended`, `admin`, …) is never shown: it
 * is the control plane's business, and a billing reason in particular is not a
 * stranger's to read. The page says only whether the workspace is gone,
 * offline, suspended or briefly down for maintenance, and points whoever runs
 * it at their Quackback dashboard. An offline workspace (`paused`) may have
 * been stopped by its team or by the operator, so its page does not say whose
 * decision it was. Maintenance is nobody's to fix, so its page has no sign-in
 * line. One that cannot be served for a legal reason (`unavailable`) says only
 * that, with no line for its owner and no link.
 *
 * Two states are written for a stranger rather than for the workspace's own
 * customer. An address with nothing at it (`unknown`) must not invite anyone
 * into the product, so it has no sign-in line and no link. A workspace removed
 * for breaking the terms (`suspended`) may have been used to send people
 * email or pages that ask for money or credentials, so it warns the visitor
 * and offers nothing to click: no sign-in, no "Powered by", no mail link. The
 * warning says "may be a scam", never that it is one, because a suspension can
 * be a mistake. Every policy reason gets this same page, since a warning shown
 * for some of them would tell a visitor which one was recorded.
 *
 * There is no workspace to take a language from, so the page follows the
 * visitor's Accept-Language. Its strings live in the catalogs under
 * `workspaceUnavailable.`, a server-only prefix no page seeds.
 *
 * A browser navigation gets a small branded page. A client that asked for JSON
 * gets JSON. Anything else gets one line of text, as every refusal did before.
 */
import { createIntl } from 'react-intl'
import { htmlLangDir } from '@/lib/shared/document-locale'
import { loadMessages, resolveLocale } from '@/lib/shared/i18n'
import { QUACKBACK_DUCK_SVG } from './quackback-duck'

export type UnavailableState =
  'deleted' | 'paused' | 'unavailable' | 'maintenance' | 'suspended' | 'unknown'

interface Message {
  id: string
  defaultMessage: string
}

/**
 * `owner` is the line beside the sign-in link; a state without one shows
 * neither. The suspended one names an address instead of a link. `note` is a muted second line under the body.
 */
const COPY: Record<
  UnavailableState,
  { title: Message; body: Message; owner?: Message; note?: Message }
> = {
  deleted: {
    title: {
      id: 'workspaceUnavailable.deleted.title',
      defaultMessage: "This workspace isn't available",
    },
    body: {
      id: 'workspaceUnavailable.deleted.body',
      defaultMessage: '{host} has been deleted by the team that ran it.',
    },
    owner: {
      id: 'workspaceUnavailable.deleted.owner',
      defaultMessage: 'Do you run this workspace? Sign in to Quackback to restore it.',
    },
  },
  paused: {
    title: {
      id: 'workspaceUnavailable.paused.title',
      defaultMessage: 'This workspace is offline for now',
    },
    body: {
      id: 'workspaceUnavailable.paused.body',
      defaultMessage: "Anything you've already shared is kept.",
    },
    owner: {
      id: 'workspaceUnavailable.paused.owner',
      defaultMessage: 'Do you run this workspace? Sign in to Quackback to see why.',
    },
  },
  unavailable: {
    title: {
      id: 'workspaceUnavailable.deleted.title',
      defaultMessage: "This workspace isn't available",
    },
    body: {
      id: 'workspaceUnavailable.unavailable.body',
      defaultMessage: "{host} isn't available right now.",
    },
  },
  maintenance: {
    title: {
      id: 'workspaceUnavailable.maintenance.title',
      defaultMessage: 'This workspace will be back in a few minutes',
    },
    body: {
      id: 'workspaceUnavailable.maintenance.body',
      defaultMessage: "It's down for maintenance. Anything you've already shared is kept.",
    },
  },
  suspended: {
    title: {
      id: 'workspaceUnavailable.suspended.title',
      defaultMessage: 'This workspace is suspended',
    },
    body: {
      id: 'workspaceUnavailable.suspended.body',
      defaultMessage: 'Quackback has suspended {host} for violating its terms of service.',
    },
    owner: {
      id: 'workspaceUnavailable.suspended.owner',
      defaultMessage:
        'Do you run this workspace? The suspension email explains how to appeal. You can also write to {email}.',
    },
  },
  unknown: {
    title: {
      id: 'workspaceUnavailable.unknown.title',
      defaultMessage: "There's no workspace here",
    },
    body: {
      id: 'workspaceUnavailable.unknown.body',
      defaultMessage: 'Nothing is set up at {host}. Check the address for typos.',
    },
    note: {
      id: 'workspaceUnavailable.unknown.note',
      defaultMessage: "If an email you weren't expecting sent you here, you can ignore it.",
    },
  },
}

const SUSPENDED_WARNING_LEAD = {
  id: 'workspaceUnavailable.suspended.warningLead',
  defaultMessage: 'Be careful with messages from this workspace.',
}
const SUSPENDED_WARNING = {
  id: 'workspaceUnavailable.suspended.warning',
  defaultMessage:
    "If it asked you for money, a password or personal details, it may be a scam. Don't reply, pay or open its links. If you shared a password, change it everywhere you use it. If you shared card or bank details, contact your bank now, using a number you know is real.",
}
const SUSPENDED_REPORT = {
  id: 'workspaceUnavailable.suspended.report',
  defaultMessage: 'Something to report? Write to {email}.',
}

const SIGN_IN = { id: 'workspaceUnavailable.signIn', defaultMessage: 'Sign in to Quackback' }
const POWERED_BY = { id: 'workspaceUnavailable.poweredBy', defaultMessage: 'Powered by {brand}' }

/**
 * The control plane's sign-in page, when this process knows where the control
 * plane is. A self-hosted install has none, and its page simply omits the line.
 */
export function controlPlaneUrl(path: string): string | null {
  const raw = process.env.QUACKBACK_CONTROL_PLANE_URL
  if (!raw || !raw.startsWith('https://')) return null
  return `${raw.replace(/\/$/, '')}${path}`
}

/**
 * An address the suspended page asks people to write to, when the operator set
 * one: `QUACKBACK_SUPPORT_EMAIL` for whoever runs the workspace,
 * `QUACKBACK_ABUSE_REPORT_EMAIL` for a visitor with something to report. Anything that does not look like a single plain address is ignored, so
 * the page never prints markup or a second line from a misconfigured value.
 */
export function configuredEmail(
  setting: 'QUACKBACK_SUPPORT_EMAIL' | 'QUACKBACK_ABUSE_REPORT_EMAIL'
): string | null {
  const raw = process.env[setting]?.trim()
  if (!raw || raw.length > 254) return null
  return /^[^\s@<>"'&]+@[^\s@<>"'&]+\.[^\s@<>"'&]{2,}$/.test(raw) ? raw : null
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function wantsHtml(request: Request): boolean {
  const dest = request.headers.get('sec-fetch-dest')
  if (dest === 'document' || dest === 'iframe') return true
  return (request.headers.get('accept') ?? '').includes('text/html')
}

function wantsJson(request: Request): boolean {
  return (request.headers.get('accept') ?? '').includes('application/json')
}

// The page carries everything it needs. It is served on a hostname that is not
// serving, so it cannot count on the app's own assets or stylesheets.
const PAGE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"

async function intlFor(request: Request) {
  const locale = resolveLocale(request.headers.get('accept-language'))
  return {
    locale,
    intl: createIntl({ locale, messages: await loadMessages(locale), onError: () => {} }),
  }
}

async function renderPage(
  request: Request,
  state: UnavailableState,
  host: string
): Promise<string> {
  const { locale, intl } = await intlFor(request)
  const { lang, dir } = htmlLangDir(locale)
  const copy = COPY[state]
  // Format first, escape after: the host is the request's own Host header, so
  // it is escaped as part of the finished sentence rather than trusted inside it.
  const text = (
    descriptor: { id: string; defaultMessage: string },
    values?: Record<string, string>
  ) => escapeHtml(intl.formatMessage(descriptor, values))
  const signIn = controlPlaneUrl('/login')
  // `suspended` has an owner line but no link, and only when there is an
  // address to name in it; `unknown` has neither.
  const writeTo = state === 'suspended' ? configuredEmail('QUACKBACK_SUPPORT_EMAIL') : null
  const owner =
    state === 'suspended' && copy.owner
      ? writeTo
        ? `<p class="owner">${text(copy.owner, { email: writeTo })}</p>`
        : ''
      : signIn && copy.owner
        ? `<p class="owner">${text(copy.owner)}</p>
      <a class="btn" href="${escapeHtml(signIn)}">${text(SIGN_IN)}</a>`
        : ''
  const note = copy.note ? `<p class="note">${text(copy.note)}</p>` : ''
  const reportTo = state === 'suspended' ? configuredEmail('QUACKBACK_ABUSE_REPORT_EMAIL') : null
  const suspended =
    state === 'suspended'
      ? `<div class="warning" role="note"><p><strong>${text(SUSPENDED_WARNING_LEAD)}</strong> ${text(SUSPENDED_WARNING)}</p></div>`
      : ''
  const report = reportTo
    ? `<p class="owner">${text(SUSPENDED_REPORT, { email: reportTo })}</p>`
    : ''
  // A paused workspace, or one briefly down for maintenance, may have bought
  // branding removal, and nothing here can say: the page is served without
  // opening the workspace. A suspended, unavailable or unknown page offers no
  // link at all. That leaves the deleted one.
  const poweredBy =
    state !== 'deleted'
      ? ''
      : `<a class="by" href="https://quackback.io">${QUACKBACK_DUCK_SVG}${text(POWERED_BY, { brand: 'Quackback' })}</a>`
  return `<!doctype html>
<html lang="${escapeHtml(lang)}" dir="${dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${text(copy.title)}</title>
<style>
:root{--bg:#f7f6f2;--card:#fff;--fg:#111;--muted:#5f5d56;--line:#e8e5dc;--warn-bg:#fdf6d8;--warn-line:#e6d48a;--warn-fg:#2b2817;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#121211;--card:#191917;--fg:#f3f1ea;--muted:#a6a398;--line:#2b2a26;--warn-bg:#2c2713;--warn-line:#6b5d22;--warn-fg:#f3ecc9;color-scheme:dark}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px 16px;background:var(--bg);color:var(--fg);font:16px/1.55 Figtree,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
main{width:100%;max-width:420px;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:32px 28px;display:grid;gap:14px;justify-items:center;text-align:center}
h1{margin:0;font-size:24px;line-height:1.15;font-weight:800;letter-spacing:-.02em;text-wrap:balance}
p{margin:0;color:var(--muted);overflow-wrap:anywhere}
.owner,.note{font-size:14px}
.warning{width:100%;text-align:start;background:var(--warn-bg);border:1px solid var(--warn-line);border-radius:10px;padding:12px 14px}
.warning p{color:var(--warn-fg);font-size:14px}
.btn{display:inline-flex;align-items:center;padding:10px 14px;border:1px solid color-mix(in srgb,var(--fg) 28%,transparent);border-radius:8px;color:var(--fg);font-weight:600;font-size:14px;text-decoration:none}
.btn:focus-visible{outline:2px solid var(--muted);outline-offset:2px}
.by{display:flex;gap:6px;align-items:center;margin-top:6px;font-size:12.5px;color:var(--muted);text-decoration:none}
.by svg{width:16px;height:16px}
</style>
</head>
<body>
<main>
  <h1>${text(copy.title)}</h1>
  <p>${text(copy.body, { host: host || '…' })}</p>
  ${note}
  ${suspended}
  ${owner}
  ${report}
  ${poweredBy}
</main>
</body>
</html>`
}

/**
 * The refusal for a workspace that is not serving, negotiated on what the
 * client asked for. Never cacheable: a cached refusal on a shared edge would
 * pin the address into an outage after the workspace is restored. Never
 * sniffable: a widget's script tag that receives this must not run it.
 */
export async function unavailableResponse(
  request: Request,
  state: UnavailableState,
  options: { status: number; host: string; headers?: Record<string, string> }
): Promise<Response> {
  const headers: Record<string, string> = {
    'cache-control': 'no-store',
    'x-robots-tag': 'noindex',
    'x-content-type-options': 'nosniff',
    ...options.headers,
  }
  if (wantsHtml(request)) {
    return new Response(await renderPage(request, state, options.host), {
      status: options.status,
      headers: {
        ...headers,
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': PAGE_CSP,
      },
    })
  }
  if (wantsJson(request)) {
    return Response.json(
      { error: { code: 'workspace_unavailable', state } },
      { status: options.status, headers }
    )
  }
  const { intl } = await intlFor(request)
  return new Response(intl.formatMessage(COPY[state].title), {
    status: options.status,
    headers: { ...headers, 'content-type': 'text/plain; charset=utf-8' },
  })
}
