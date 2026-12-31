import { Text } from '@react-email/components'
import { EmailLayout } from './email-layout'
import { emailBodyHtml } from './email-body-html'
import { BrandLink } from './brand'
import { ENGLISH_EMAIL, type EmailLocale } from '../i18n'
import { CONVERSATION_MESSAGES as M } from '../conversation-copy'
import { WorkspaceFooterText } from './footer-text'

/**
 * Human correspondence for the email channel: the agent's words are the body,
 * in the branded card every email uses. No heading, intro, quote box, or
 * unsubscribe: it reads as a letter from the team.
 */
export interface ConversationReplyEmailProps {
  /** Sanitized HTML of the agent's message. */
  bodyHtml?: string
  /** Plain fallback when there is no rendered body. */
  messagePreview: string
  agentName: string
  /** Second signature line: team or workspace name. Omitted when the first
   *  line already names the team. */
  teamName?: string
  /** Portal or widget deep link; omitted when the visitor has no web surface. */
  viewUrl?: string
  quotedPrevious?: {
    date: Date | string
    name: string
    text: string
  }
  /** Workspace logo; absent = the branding the send point provides. */
  logoUrl?: string
  i18n?: EmailLocale
}

const body: React.CSSProperties = {
  color: '#1d2939',
  fontSize: '15px',
  lineHeight: '1.65',
}

const sigName: React.CSSProperties = {
  color: '#1d2939',
  fontSize: '15px',
  lineHeight: '1.65',
  margin: '20px 0 0',
}

const sigTeam: React.CSSProperties = {
  color: '#1d2939',
  fontSize: '15px',
  lineHeight: '1.65',
  margin: '0 0 20px',
}

const rule: React.CSSProperties = {
  border: 'none',
  borderTop: '1px solid #e2e7ee',
  margin: '0 0 12px',
}

const footer: React.CSSProperties = {
  color: '#667085',
  fontSize: '12px',
  lineHeight: '1.55',
  margin: '0 0 20px',
}

const footerLink: React.CSSProperties = {
  color: '#667085',
  fontSize: '12px',
  textDecoration: 'underline',
}

const quote: React.CSSProperties = {
  color: '#98a2b3',
  fontSize: '13px',
  lineHeight: '1.55',
  margin: '0',
}

function formatQuoteDate(value: Date | string, lang: string): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString(lang === 'en' ? 'en-US' : lang, { month: 'short', day: 'numeric' })
}

function quoteExcerpt(text: string): string {
  const trimmed = text.replace(/\s+/g, ' ').trim()
  if (trimmed.length <= 500) return trimmed
  return `${trimmed.slice(0, 499).trimEnd()}…`
}

export function ConversationReplyEmail({
  bodyHtml,
  messagePreview,
  agentName,
  teamName,
  viewUrl,
  quotedPrevious,
  logoUrl,
  i18n = ENGLISH_EMAIL,
}: ConversationReplyEmailProps) {
  const { t } = i18n
  const preview = messagePreview.slice(0, 140)
  const quoteDate = quotedPrevious ? formatQuoteDate(quotedPrevious.date, i18n.lang) : ''
  // A signature that already is the team says it once.
  const secondLine = teamName && teamName !== agentName ? teamName : null

  return (
    <EmailLayout preview={preview} logoUrl={logoUrl} i18n={i18n}>
      {bodyHtml ? (
        <div style={body} dangerouslySetInnerHTML={{ __html: emailBodyHtml(bodyHtml) }} />
      ) : (
        <Text style={{ ...body, margin: '0 0 13px' }}>{messagePreview}</Text>
      )}

      <Text style={secondLine ? sigName : { ...sigName, marginBottom: '20px' }}>{agentName}</Text>
      {secondLine ? <Text style={sigTeam}>{secondLine}</Text> : null}

      <hr style={rule} />

      <WorkspaceFooterText
        style={{ ...footer, marginTop: '0', marginBottom: '12px', textAlign: 'start' }}
      />

      <Text style={footer}>
        {t(M.continueByReply)}
        {viewUrl ? (
          <>
            {' · '}
            <BrandLink href={viewUrl} style={footerLink}>
              {t(M.viewOnline)}
            </BrandLink>
          </>
        ) : null}
      </Text>

      {quotedPrevious ? (
        <Text style={quote}>
          {quoteDate
            ? t(M.quoteWithDate, { date: quoteDate, name: quotedPrevious.name })
            : t(M.quote, { name: quotedPrevious.name })}
          <br />
          {quoteExcerpt(quotedPrevious.text)}
        </Text>
      ) : null}
    </EmailLayout>
  )
}
