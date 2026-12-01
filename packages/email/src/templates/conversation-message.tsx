import { Column, Heading, Row, Section, Text } from '@react-email/components'
import { EmailLayout } from './email-layout'
import { WorkspaceFooterText } from './footer-text'
import type { EmailLocale } from '../i18n'
import { typography, colors, utils } from './shared-styles'
import { AccentColumn, BrandLink } from './brand'

interface ConversationMessageEmailProps {
  heading: string
  intro: string
  senderName: string
  messagePreview: string
  /**
   * The full message body as pre-rendered, sanitized HTML (from the message's
   * rich-text content, or the plain-text content wrapped in escaped paragraphs).
   * When present it replaces the truncated `messagePreview` quote so the reader
   * gets the whole reply inline. Absent = fall back to the preview excerpt.
   */
  bodyHtml?: string
  ctaUrl: string
  ctaLabel: string
  organizationName: string
  reason: string
  logoUrl?: string
  i18n?: EmailLocale
}

export function ConversationMessageEmail({
  heading,
  intro,
  senderName,
  messagePreview,
  bodyHtml,
  ctaUrl,
  ctaLabel,
  organizationName,
  reason,
  logoUrl,
  i18n,
}: ConversationMessageEmailProps) {
  return (
    <EmailLayout preview={heading} logoUrl={logoUrl} logoAlt={organizationName} i18n={i18n}>
      <Heading style={typography.h1}>{heading}</Heading>
      <Text style={typography.text}>{intro}</Text>

      <Section
        style={{
          backgroundColor: colors.surfaceMuted,
          borderRadius: '8px',
          padding: '16px 20px',
          marginBottom: '16px',
        }}
      >
        <Text
          style={{
            ...typography.textSmall,
            marginTop: '0',
            marginBottom: '4px',
            color: colors.textMuted,
          }}
        >
          {senderName}
        </Text>
        <Row>
          <AccentColumn />
          <Column style={{ paddingLeft: '16px' }}>
            {bodyHtml ? (
              // The full message body. Pre-sanitized upstream (write-time TipTap
              // sanitizer + serializer escaping); email clients get no live DOM,
              // so this is the same controlled HTML the app renders server-side.
              <div
                style={{
                  color: colors.text,
                  fontSize: '16px',
                  lineHeight: '26px',
                }}
                dangerouslySetInnerHTML={{ __html: bodyHtml }}
              />
            ) : (
              <Text
                style={{
                  ...typography.text,
                  marginTop: '0',
                  marginBottom: '0',
                }}
              >
                {messagePreview}
              </Text>
            )}
          </Column>
        </Row>
      </Section>

      <Section style={{ textAlign: 'center', marginTop: '24px', marginBottom: '24px' }}>
        <BrandLink href={ctaUrl} style={{ ...utils.link, fontWeight: 500, fontSize: '15px' }}>
          {ctaLabel}
        </BrandLink>
      </Section>

      <WorkspaceFooterText />
      <Text style={typography.footer}>{reason}</Text>
    </EmailLayout>
  )
}
