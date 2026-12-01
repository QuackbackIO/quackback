/**
 * The five rating links, shared by the closing message and the rating request
 * so a customer sees one row wherever they are asked.
 *
 * Built for mail apps rather than browsers: a layout table with the widths and
 * heights on the cells (Outlook ignores padding, min-height and max-width on a
 * link), five equal tiles that never float beside the text that follows, and
 * each tile a block link so the whole tile is the target where the app allows
 * it. The word is inside the link and the face is hidden from screen readers,
 * so a link reads as "Good", and the plain-text version keeps each word next
 * to its link. White tiles with a grey border hold up when a dark-mode app
 * inverts the message.
 */
import type { CSSProperties } from 'react'
import { useEmailBranding } from '../branding'
import { defineEmailMessages, type EmailLocale } from '../i18n'

export const CSAT_MESSAGES = defineEmailMessages({
  heading: { id: 'email.csat.heading', defaultMessage: 'How did we do?' },
  chooseHint: {
    id: 'email.csat.chooseHint',
    defaultMessage: 'Pick the one that fits. You can add a comment next.',
  },
  reason: {
    id: 'email.csat.reason',
    defaultMessage: 'You received this email because you had a conversation with {workspace}.',
  },
  closed: {
    id: 'email.csat.closed',
    defaultMessage: '{workspace} marked this conversation as resolved.',
  },
  autoClosed: {
    id: 'email.csat.autoClosed',
    defaultMessage: "This conversation was closed because we haven't heard back from you.",
  },
  followUpClosed: {
    id: 'email.csat.followUpClosed',
    defaultMessage: 'Not sorted? Just reply to this email and the conversation will reopen.',
  },
  followUpAutoClosed: {
    id: 'email.csat.followUpAutoClosed',
    defaultMessage:
      'Need anything else? Just reply to this email and the conversation will reopen.',
  },
  viewOnline: { id: 'email.csat.viewOnline', defaultMessage: 'View it online' },
  ratingVeryBad: { id: 'email.csat.ratingVeryBad', defaultMessage: 'Very bad' },
  ratingBad: { id: 'email.csat.ratingBad', defaultMessage: 'Bad' },
  ratingOkay: { id: 'email.csat.ratingOkay', defaultMessage: 'Okay' },
  ratingGood: { id: 'email.csat.ratingGood', defaultMessage: 'Good' },
  ratingGreat: { id: 'email.csat.ratingGreat', defaultMessage: 'Great' },
})

/**
 * The 5 CSAT rating faces, in order (worst to best) — mirrors CSAT_FACES
 * (packages/db/src/types.ts) and the widget's block-affordance.tsx rendering
 * of a request_csat block. Duplicated as a plain literal rather than
 * imported: this package has no dependency on @quackback/db, and 5 emoji
 * aren't worth introducing one for. Exported (not just module-local) so
 * apps/web can assert deep equality against packages/db's own CSAT_FACES in
 * a parity test — a literal this easy to hand-edit in only one place is
 * exactly the kind of drift that needs a CI trip-wire, not just a comment.
 */
export const CSAT_FACES = ['😞', '🙁', '😐', '🙂', '😄'] as const

/** The words for each face, in the same order as CSAT_FACES. */
export const CSAT_RATING_LABELS = [
  CSAT_MESSAGES.ratingVeryBad,
  CSAT_MESSAGES.ratingBad,
  CSAT_MESSAGES.ratingOkay,
  CSAT_MESSAGES.ratingGood,
  CSAT_MESSAGES.ratingGreat,
] as const

/** Comfortably over the 44px a finger needs. */
const TILE_HEIGHT = 64

const table: CSSProperties = {
  borderCollapse: 'separate',
  borderSpacing: '3px 0',
  maxWidth: '444px',
  width: '100%',
}

const cell: CSSProperties = {
  backgroundColor: '#ffffff',
  border: '1px solid #d0d5dd',
  borderRadius: '10px',
  padding: 0,
  textAlign: 'center',
  verticalAlign: 'top',
}

const link: CSSProperties = {
  color: '#344054',
  display: 'block',
  fontSize: '11px',
  fontWeight: 500,
  lineHeight: '16px',
  padding: '8px 1px',
  textDecoration: 'none',
}

/** A fixed-height line, so every label starts at the same height below it. */
const faceStyle: CSSProperties = {
  display: 'block',
  fontSize: '26px',
  height: '30px',
  lineHeight: '30px',
}

/**
 * A label this short fits any tile on one line ("Very bad"), so it never
 * breaks; a longer one may wrap on a narrow phone rather than overflow.
 */
const SHORT_LABEL = 9
const noWrap: CSSProperties = { whiteSpace: 'nowrap' }

export function RatingLinks({
  ratingUrls,
  i18n,
}: {
  ratingUrls: readonly [string, string, string, string, string]
  i18n: EmailLocale
}) {
  const palette = useEmailBranding().palette
  const linkStyle = palette ? { ...link, color: palette.link } : link
  return (
    <table
      role="presentation"
      width="100%"
      cellPadding={0}
      cellSpacing={0}
      border={0}
      style={table}
    >
      <tbody>
        <tr>
          {CSAT_FACES.map((face, i) => (
            // Top-aligned (valign for Outlook, vertical-align for the rest),
            // so the faces share one line whatever the labels below them do.
            <td
              key={face}
              width="20%"
              height={TILE_HEIGHT}
              align="center"
              valign="top"
              style={cell}
            >
              {/* The div puts each link on its own line in the plain-text version. */}
              <div>
                <a href={ratingUrls[i]} style={linkStyle}>
                  <span aria-hidden="true" style={faceStyle}>
                    {face}
                  </span>{' '}
                  <Label text={i18n.t(CSAT_RATING_LABELS[i]!)} />
                </a>
              </div>
            </td>
          ))}
        </tr>
      </tbody>
    </table>
  )
}

function Label({ text }: { text: string }) {
  return text.length <= SHORT_LABEL ? <span style={noWrap}>{text}</span> : <>{text}</>
}
