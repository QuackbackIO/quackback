'use client'

import { defineMessages, useIntl, type IntlShape } from 'react-intl'
import {
  useCreateCompanyAttribute,
  useUpdateCompanyAttribute,
  useDeleteCompanyAttribute,
} from '@/lib/client/mutations'
import type { CompanyAttributeItem } from '@/lib/client/hooks/use-company-attributes-queries'
import type { CompanyAttributeId } from '@quackback/ids'
import {
  ScalarAttributeList,
  type BuiltinAttributeField,
  type CurrencyCode,
  type ScalarAttributeCopy,
} from '@/components/admin/settings/scalar-attribute-list'

const WORDS = defineMessages({
  name: { id: 'admin.settings.dataFields.companies.field.name', defaultMessage: 'Name' },
  nameDescription: {
    id: 'admin.settings.dataFields.companies.field.nameDescription',
    defaultMessage: 'The company name.',
  },
  domain: {
    id: 'admin.settings.dataFields.companies.field.domain',
    defaultMessage: 'Email domain',
  },
  domainDescription: {
    id: 'admin.settings.dataFields.companies.field.domainDescription',
    defaultMessage: 'The email domain that identifies this company (unique).',
  },
  plan: { id: 'admin.settings.dataFields.companies.field.plan', defaultMessage: 'Plan' },
  planDescription: {
    id: 'admin.settings.dataFields.companies.field.planDescription',
    defaultMessage: 'Free-text plan label shown in the agent sidebar.',
  },
  mrr: { id: 'admin.settings.dataFields.companies.field.mrr', defaultMessage: 'Monthly spend' },
  mrrDescription: {
    id: 'admin.settings.dataFields.companies.field.mrrDescription',
    defaultMessage: 'Monthly recurring revenue, stored in cents and shown as currency.',
  },
  size: { id: 'admin.settings.dataFields.companies.field.size', defaultMessage: 'Size' },
  sizeDescription: {
    id: 'admin.settings.dataFields.companies.field.sizeDescription',
    defaultMessage: 'Company size, e.g. "11-50".',
  },
  website: { id: 'admin.settings.dataFields.companies.field.website', defaultMessage: 'Website' },
  websiteDescription: {
    id: 'admin.settings.dataFields.companies.field.websiteDescription',
    defaultMessage: 'The company website URL.',
  },
  industry: {
    id: 'admin.settings.dataFields.companies.field.industry',
    defaultMessage: 'Industry',
  },
  industryDescription: {
    id: 'admin.settings.dataFields.companies.field.industryDescription',
    defaultMessage: 'The industry the company operates in.',
  },
  createTitle: {
    id: 'admin.settings.dataFields.companies.createTitle',
    defaultMessage: 'New company attribute',
  },
  keyHint: {
    id: 'admin.settings.dataFields.companies.keyHint',
    defaultMessage: 'matches a field in company custom attributes',
  },
  labelPlaceholder: {
    id: 'admin.settings.dataFields.companies.labelPlaceholder',
    defaultMessage: 'Contract value',
  },
  descriptionPlaceholder: {
    id: 'admin.settings.dataFields.companies.descriptionPlaceholder',
    defaultMessage: 'Annual contract value in USD',
  },
  externalHint: {
    id: 'admin.settings.dataFields.scalar.externalHint',
    defaultMessage:
      "Maps an external attribute name to this attribute's internal key. Leave blank to use the key above.",
  },
  deleteDescription: {
    id: 'admin.settings.dataFields.companies.deleteDescription',
    defaultMessage:
      'This removes the attribute definition. Existing values on companies are kept but lose their friendly label.',
  },
})

/** The standard company columns, listed for discoverability beside the custom rows. */
const COMPANY_STANDARD_FIELDS = [
  { key: 'name', type: 'string' },
  { key: 'domain', type: 'string' },
  { key: 'plan', type: 'string' },
  { key: 'mrr', type: 'number' },
  { key: 'size', type: 'string' },
  { key: 'website', type: 'string' },
  { key: 'industry', type: 'string' },
] as const

function standardFields(intl: IntlShape): BuiltinAttributeField[] {
  return COMPANY_STANDARD_FIELDS.map((field) => ({
    ...field,
    label: intl.formatMessage(WORDS[field.key]),
    description: intl.formatMessage(WORDS[`${field.key}Description`]),
  }))
}

function copyFor(intl: IntlShape): ScalarAttributeCopy {
  return {
    createTitle: intl.formatMessage(WORDS.createTitle),
    keyHint: intl.formatMessage(WORDS.keyHint),
    keyPlaceholder: 'contract_value',
    labelPlaceholder: intl.formatMessage(WORDS.labelPlaceholder),
    descriptionPlaceholder: intl.formatMessage(WORDS.descriptionPlaceholder),
    externalSystem: 'CRM',
    externalPlaceholder: 'annual_contract_value',
    externalHint: intl.formatMessage(WORDS.externalHint),
    deleteDescription: intl.formatMessage(WORDS.deleteDescription),
  }
}

interface CompanyAttributesListProps {
  initialAttributes: CompanyAttributeItem[]
}

export function CompanyAttributesList({ initialAttributes }: CompanyAttributesListProps) {
  const intl = useIntl()
  const createAttr = useCreateCompanyAttribute()
  const updateAttr = useUpdateCompanyAttribute()
  const deleteAttr = useDeleteCompanyAttribute()

  return (
    <ScalarAttributeList
      initialAttributes={initialAttributes}
      builtinFields={standardFields(intl)}
      copy={copyFor(intl)}
      isCreating={createAttr.isPending}
      isUpdating={updateAttr.isPending}
      isDeleting={deleteAttr.isPending}
      onCreate={(values) =>
        createAttr.mutateAsync({
          key: values.key,
          label: values.label,
          description: values.description || undefined,
          type: values.type,
          currencyCode:
            values.type === 'currency' ? (values.currencyCode as CurrencyCode) : undefined,
          externalKey: values.externalKey || null,
        })
      }
      onUpdate={(id, values) =>
        updateAttr.mutateAsync({
          id: id as CompanyAttributeId,
          label: values.label,
          description: values.description || null,
          type: values.type,
          currencyCode: values.type === 'currency' ? (values.currencyCode as CurrencyCode) : null,
          externalKey: values.externalKey || null,
        })
      }
      onDelete={(id) => deleteAttr.mutateAsync(id as CompanyAttributeId)}
    />
  )
}
