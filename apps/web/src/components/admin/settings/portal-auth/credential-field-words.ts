/**
 * The sign-in provider credential fields in the teammate's language. The
 * server describes each field in English; a field the server still words as
 * this module knows it is worded here by its key, and any other keeps the
 * server's words. Example values (URLs, scopes) are data and stay as sent.
 */
import { defineMessages, type IntlShape, type MessageDescriptor } from 'react-intl'
import type { PlatformCredentialField } from '@/lib/shared/integration-types'

interface FieldWords {
  label: MessageDescriptor
  placeholder?: MessageDescriptor
  helpText?: MessageDescriptor
}

const M = defineMessages({
  clientId: {
    id: 'admin.settings.workspace.credentialField.clientId',
    defaultMessage: 'Client ID',
  },
  clientIdPlaceholder: {
    id: 'admin.settings.workspace.credentialField.clientIdPlaceholder',
    defaultMessage: 'Enter your Client ID',
  },
  clientSecret: {
    id: 'admin.settings.workspace.credentialField.clientSecret',
    defaultMessage: 'Client Secret',
  },
  clientSecretPlaceholder: {
    id: 'admin.settings.workspace.credentialField.clientSecretPlaceholder',
    defaultMessage: 'Enter your Client Secret',
  },
  appBundleIdentifier: {
    id: 'admin.settings.workspace.credentialField.appBundleIdentifier',
    defaultMessage: 'App Bundle Identifier',
  },
  appBundleIdentifierHelp: {
    id: 'admin.settings.workspace.credentialField.appBundleIdentifierHelp',
    defaultMessage: 'Required only for native app sign-in',
  },
  issuer: { id: 'admin.settings.workspace.credentialField.issuer', defaultMessage: 'Issuer URL' },
  issuerHelp: {
    id: 'admin.settings.workspace.credentialField.issuerHelp',
    defaultMessage: 'For self-hosted GitLab instances',
  },
  tenantId: {
    id: 'admin.settings.workspace.credentialField.tenantId',
    defaultMessage: 'Tenant ID',
  },
  displayName: {
    id: 'admin.settings.workspace.credentialField.displayName',
    defaultMessage: 'Display Name',
  },
  displayNameHelp: {
    id: 'admin.settings.workspace.credentialField.displayNameHelp',
    defaultMessage: 'Name shown on the sign-in button',
  },
  discoveryUrl: {
    id: 'admin.settings.workspace.credentialField.discoveryUrl',
    defaultMessage: 'Discovery URL',
  },
  discoveryUrlHelp: {
    id: 'admin.settings.workspace.credentialField.discoveryUrlHelp',
    defaultMessage: 'If provided, authorization and token URLs are auto-discovered',
  },
  authorizationUrl: {
    id: 'admin.settings.workspace.credentialField.authorizationUrl',
    defaultMessage: 'Authorization URL',
  },
  tokenUrl: {
    id: 'admin.settings.workspace.credentialField.tokenUrl',
    defaultMessage: 'Token URL',
  },
  requiredWithoutDiscovery: {
    id: 'admin.settings.workspace.credentialField.requiredWithoutDiscovery',
    defaultMessage: 'Required if Discovery URL is not provided',
  },
  scopes: { id: 'admin.settings.workspace.credentialField.scopes', defaultMessage: 'Scopes' },
  scopesHelp: {
    id: 'admin.settings.workspace.credentialField.scopesHelp',
    defaultMessage: 'Space-separated list of scopes (defaults to "openid email profile")',
  },
})

const FIELDS: Record<string, FieldWords> = {
  clientId: { label: M.clientId, placeholder: M.clientIdPlaceholder },
  clientSecret: { label: M.clientSecret, placeholder: M.clientSecretPlaceholder },
  appBundleIdentifier: { label: M.appBundleIdentifier, helpText: M.appBundleIdentifierHelp },
  issuer: { label: M.issuer, helpText: M.issuerHelp },
  tenantId: { label: M.tenantId },
  displayName: { label: M.displayName, helpText: M.displayNameHelp },
  discoveryUrl: { label: M.discoveryUrl, helpText: M.discoveryUrlHelp },
  authorizationUrl: { label: M.authorizationUrl, helpText: M.requiredWithoutDiscovery },
  tokenUrl: { label: M.tokenUrl, helpText: M.requiredWithoutDiscovery },
  scopes: { label: M.scopes, helpText: M.scopesHelp },
}

/** The known words when the server's English is still the catalogue's English. */
function worded(
  intl: IntlShape,
  sent: string | undefined,
  known: MessageDescriptor | undefined
): string | undefined {
  return known && sent === known.defaultMessage ? intl.formatMessage(known) : sent
}

/** A credential field with its label, placeholder and help in the teammate's language. */
export function wordedField<T extends PlatformCredentialField>(intl: IntlShape, field: T): T {
  const known = FIELDS[field.key]
  if (!known) return field
  return {
    ...field,
    label: worded(intl, field.label, known.label) ?? field.label,
    placeholder: worded(intl, field.placeholder, known.placeholder),
    helpText: worded(intl, field.helpText, known.helpText),
  }
}
