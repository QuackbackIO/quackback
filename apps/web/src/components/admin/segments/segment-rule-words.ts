/**
 * The words of a segment rule: built-in field names, operators and the fixed
 * values a field allows. The field registry keeps its English for the server
 * and the API; the rule builder shows these in the teammate's language.
 */
import type { IntlShape, MessageDescriptor } from 'react-intl'

const FIELDS: Record<string, MessageDescriptor> = {
  name: { id: 'admin.people.segmentRules.field.name', defaultMessage: 'Name' },
  email: { id: 'admin.people.segmentRules.field.email', defaultMessage: 'Email' },
  email_verified: {
    id: 'admin.people.segmentRules.field.emailVerified',
    defaultMessage: 'Email Verified',
  },
  locale: { id: 'admin.people.segmentRules.field.locale', defaultMessage: 'Locale' },
  principal_type: {
    id: 'admin.people.segmentRules.field.principalType',
    defaultMessage: 'Principal Type',
  },
  created_at_days_ago: {
    id: 'admin.people.segmentRules.field.accountAge',
    defaultMessage: 'Account Age (days)',
  },
  country: { id: 'admin.people.segmentRules.field.country', defaultMessage: 'Country' },
  last_active_days_ago: {
    id: 'admin.people.segmentRules.field.lastActive',
    defaultMessage: 'Last Active (days ago)',
  },
  signup_source: {
    id: 'admin.people.segmentRules.field.signupSource',
    defaultMessage: 'Sign-up Source',
  },
  post_count: { id: 'admin.people.segmentRules.field.postCount', defaultMessage: 'Post Count' },
  vote_count: { id: 'admin.people.segmentRules.field.voteCount', defaultMessage: 'Vote Count' },
  comment_count: {
    id: 'admin.people.segmentRules.field.commentCount',
    defaultMessage: 'Comment Count',
  },
  company_plan: {
    id: 'admin.people.segmentRules.field.companyPlan',
    defaultMessage: 'Company plan',
  },
  company_mrr: {
    id: 'admin.people.segmentRules.field.companyMrr',
    defaultMessage: 'Company monthly spend',
  },
  company_size: {
    id: 'admin.people.segmentRules.field.companySize',
    defaultMessage: 'Company size',
  },
  company_industry: {
    id: 'admin.people.segmentRules.field.companyIndustry',
    defaultMessage: 'Company industry',
  },
}

/** Keyed by the registry's English, which differs per field type for one operator. */
const OPERATORS: Record<string, MessageDescriptor> = {
  equals: { id: 'admin.people.segmentRules.op.equals', defaultMessage: 'equals' },
  'not equals': { id: 'admin.people.segmentRules.op.notEquals', defaultMessage: 'not equals' },
  contains: { id: 'admin.people.segmentRules.op.contains', defaultMessage: 'contains' },
  'starts with': { id: 'admin.people.segmentRules.op.startsWith', defaultMessage: 'starts with' },
  'ends with': { id: 'admin.people.segmentRules.op.endsWith', defaultMessage: 'ends with' },
  'is set': { id: 'admin.people.segmentRules.op.isSet', defaultMessage: 'is set' },
  'is not set': { id: 'admin.people.segmentRules.op.isNotSet', defaultMessage: 'is not set' },
  'greater than': {
    id: 'admin.people.segmentRules.op.greaterThan',
    defaultMessage: 'greater than',
  },
  'at least': { id: 'admin.people.segmentRules.op.atLeast', defaultMessage: 'at least' },
  'less than': { id: 'admin.people.segmentRules.op.lessThan', defaultMessage: 'less than' },
  'at most': { id: 'admin.people.segmentRules.op.atMost', defaultMessage: 'at most' },
  is: { id: 'admin.people.segmentRules.op.is', defaultMessage: 'is' },
  'before (days ago)': {
    id: 'admin.people.segmentRules.op.beforeDaysAgo',
    defaultMessage: 'before (days ago)',
  },
  'after (days ago)': {
    id: 'admin.people.segmentRules.op.afterDaysAgo',
    defaultMessage: 'after (days ago)',
  },
  'at least (days ago)': {
    id: 'admin.people.segmentRules.op.atLeastDaysAgo',
    defaultMessage: 'at least (days ago)',
  },
  'at most (days ago)': {
    id: 'admin.people.segmentRules.op.atMostDaysAgo',
    defaultMessage: 'at most (days ago)',
  },
  'more than (days ago)': {
    id: 'admin.people.segmentRules.op.moreThanDaysAgo',
    defaultMessage: 'more than (days ago)',
  },
  'less than (days ago)': {
    id: 'admin.people.segmentRules.op.lessThanDaysAgo',
    defaultMessage: 'less than (days ago)',
  },
  'has ever signed in': {
    id: 'admin.people.segmentRules.op.everSignedIn',
    defaultMessage: 'has ever signed in',
  },
  'has any': { id: 'admin.people.segmentRules.op.hasAny', defaultMessage: 'has any' },
  'has none': { id: 'admin.people.segmentRules.op.hasNone', defaultMessage: 'has none' },
  'has never signed in': {
    id: 'admin.people.segmentRules.op.neverSignedIn',
    defaultMessage: 'has never signed in',
  },
}

const VALUES: Record<string, MessageDescriptor> = {
  user: { id: 'admin.people.segmentRules.value.user', defaultMessage: 'user' },
  anonymous: { id: 'admin.people.segmentRules.value.anonymous', defaultMessage: 'anonymous' },
}

/** A built-in field's name; a field the client does not know keeps the registry's. */
export function fieldLabel(intl: IntlShape, field: { key: string; label: string }): string {
  const message = FIELDS[field.key]
  return message ? intl.formatMessage(message) : field.label
}

/** An operator's words, from the registry's English for it. */
export function operatorLabel(intl: IntlShape, label: string): string {
  const message = OPERATORS[label]
  return message ? intl.formatMessage(message) : label
}

/** A fixed value's words (a principal type); other values show as stored. */
export function allowedValueLabel(intl: IntlShape, value: string): string {
  const message = VALUES[value]
  return message ? intl.formatMessage(message) : value
}

/** The operator words the client has, for the test that keeps them in step. */
export const OPERATOR_WORDS = Object.keys(OPERATORS)
export const FIELD_WORDS = Object.keys(FIELDS)
