import { Column, Heading, Link, Row, Section, Text } from '@react-email/components'
import { EmailLayout, TransactionalFooter } from './email-layout'
import { typography, colors } from './shared-styles'
import { ENGLISH_EMAIL, defineEmailMessages, type EmailLocale } from '../i18n'

export const CSAT_MESSAGES = defineEmailMessages({
  heading: { id: 'email.csat.heading', defaultMessage: 'How did we do?' },
  hint: { id: 'email.csat.hint', defaultMessage: 'Click a face above to rate your experience.' },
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
const M = CSAT_MESSAGES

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
  M.ratingVeryBad,
  M.ratingBad,
  M.ratingOkay,
  M.ratingGood,
  M.ratingGreat,
] as const

interface CsatRequestEmailProps {
  /** The workflow block's own prompt text (plain text — the block body
   *  resolved server-side, never a raw template). */
  promptText: string
  /** One rating link per face, in the same order as CSAT_FACES (index 0 =
   *  rating 1). All 5 share one signed token; only the `rating` query param
   *  differs per link. */
  ratingUrls: readonly [string, string, string, string, string]
  workspaceName: string
  logoUrl?: string
  i18n?: EmailLocale
}

export function CsatRequestEmail({
  promptText,
  ratingUrls,
  workspaceName,
  logoUrl,
  i18n = ENGLISH_EMAIL,
}: CsatRequestEmailProps) {
  const { t } = i18n
  const heading = t(M.heading)
  return (
    <EmailLayout preview={heading} logoUrl={logoUrl} logoAlt={workspaceName} i18n={i18n}>
      <Heading style={typography.h1}>{heading}</Heading>
      {promptText && <Text style={typography.text}>{promptText}</Text>}

      <Section style={{ textAlign: 'center', marginTop: '24px', marginBottom: '24px' }}>
        <Row>
          {CSAT_FACES.map((face, i) => (
            <Column key={face} align="center">
              <Link
                href={ratingUrls[i]}
                style={{
                  display: 'inline-block',
                  fontSize: '32px',
                  lineHeight: '40px',
                  textDecoration: 'none',
                }}
              >
                {face}
              </Link>
            </Column>
          ))}
        </Row>
      </Section>

      <Text style={{ ...typography.textSmall, color: colors.textMuted, textAlign: 'center' }}>
        {t(M.hint)}
      </Text>

      <TransactionalFooter>{t(M.reason, { workspace: workspaceName })}</TransactionalFooter>
    </EmailLayout>
  )
}
