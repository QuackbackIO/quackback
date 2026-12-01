import { Heading, Section, Text } from '@react-email/components'
import { EmailLayout, TransactionalFooter } from './email-layout'
import { typography, colors } from './shared-styles'
import { ENGLISH_EMAIL, type EmailLocale } from '../i18n'
import { CSAT_MESSAGES as M, RatingLinks } from './rating-links'

export { CSAT_FACES, CSAT_MESSAGES, CSAT_RATING_LABELS } from './rating-links'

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

      <Section style={{ margin: '24px 0 16px' }}>
        <RatingLinks ratingUrls={ratingUrls} i18n={i18n} />
      </Section>

      <Text style={{ ...typography.textSmall, color: colors.textMuted }}>{t(M.chooseHint)}</Text>

      <TransactionalFooter>{t(M.reason, { workspace: workspaceName })}</TransactionalFooter>
    </EmailLayout>
  )
}
