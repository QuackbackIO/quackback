'use client'

import { defineMessage, defineMessages, useIntl, type IntlShape } from 'react-intl'
import {
  useCreateUserAttribute,
  useUpdateUserAttribute,
  useDeleteUserAttribute,
} from '@/lib/client/mutations'
import type { UserAttributeItem } from '@/lib/client/hooks/use-user-attributes-queries'
import type { UserAttributeId } from '@quackback/ids'
import { BUILTIN_FIELDS } from '@/lib/shared/segment-builtin-fields'
import {
  ScalarAttributeList,
  type BuiltinAttributeField,
  type CurrencyCode,
  type ScalarAttributeCopy,
} from '@/components/admin/settings/scalar-attribute-list'

const USER_BUILTIN_FIELDS = BUILTIN_FIELDS.filter((f) => f.group === 'attribute')

const WORDS = defineMessages({
  createTitle: {
    id: 'admin.settings.dataFields.users.createTitle',
    defaultMessage: 'New user attribute',
  },
  labelPlaceholder: {
    id: 'admin.settings.dataFields.users.labelPlaceholder',
    defaultMessage: 'Monthly revenue',
  },
  descriptionPlaceholder: {
    id: 'admin.settings.dataFields.users.descriptionPlaceholder',
    defaultMessage: 'Monthly recurring revenue in USD',
  },
  externalHint: {
    id: 'admin.settings.dataFields.scalar.externalHint',
    defaultMessage:
      "Maps an external attribute name to this attribute's internal key. Leave blank to use the key above.",
  },
  deleteDescription: {
    id: 'admin.settings.dataFields.users.deleteDescription',
    defaultMessage:
      "This removes the attribute definition. Existing segment rules using this attribute key keep working but won't show the friendly label.",
  },
})

/** The built-in user fields' words, by field key; a field without words shows as the registry names it. */
const FIELD_WORDS = defineMessages({
  name: { id: 'admin.settings.dataFields.users.field.name', defaultMessage: 'Name' },
  nameDescription: {
    id: 'admin.settings.dataFields.users.field.nameDescription',
    defaultMessage: "The user's display name from their profile.",
  },
  email: { id: 'admin.settings.dataFields.users.field.email', defaultMessage: 'Email' },
  emailDescription: {
    id: 'admin.settings.dataFields.users.field.emailDescription',
    defaultMessage: "The user's email address.",
  },
  email_verified: {
    id: 'admin.settings.dataFields.users.field.emailVerified',
    defaultMessage: 'Email Verified',
  },
  email_verifiedDescription: {
    id: 'admin.settings.dataFields.users.field.emailVerifiedDescription',
    defaultMessage: 'Whether the user has verified their email address.',
  },
  locale: { id: 'admin.settings.dataFields.users.field.locale', defaultMessage: 'Locale' },
  localeDescription: {
    id: 'admin.settings.dataFields.users.field.localeDescription',
    defaultMessage:
      "BCP-47 locale from the user's identity provider (e.g. en, en-US). Only set when SSO/OAuth supplies the claim.",
  },
})

type FieldWord = (typeof FIELD_WORDS)[keyof typeof FIELD_WORDS]

function builtinFields(intl: IntlShape): BuiltinAttributeField[] {
  const words = FIELD_WORDS as Record<string, FieldWord>
  return USER_BUILTIN_FIELDS.map((field) => {
    const label = words[field.key]
    const description = words[`${field.key}Description`]
    return {
      key: field.key,
      type: field.type,
      label: label ? intl.formatMessage(label) : field.label,
      description: description ? intl.formatMessage(description) : field.description,
    }
  })
}

const keyHint = defineMessage<{ path: string }>({
  id: 'admin.settings.dataFields.users.keyHint',
  defaultMessage: 'matches {path} field',
})

function copyFor(intl: IntlShape): ScalarAttributeCopy {
  return {
    createTitle: intl.formatMessage(WORDS.createTitle),
    keyHint: intl.formatMessage(keyHint, { path: 'user.metadata' }),
    keyPlaceholder: 'mrr',
    labelPlaceholder: intl.formatMessage(WORDS.labelPlaceholder),
    descriptionPlaceholder: intl.formatMessage(WORDS.descriptionPlaceholder),
    externalSystem: 'CDP',
    externalPlaceholder: 'monthly_recurring_revenue',
    externalHint: intl.formatMessage(WORDS.externalHint),
    deleteDescription: intl.formatMessage(WORDS.deleteDescription),
  }
}

interface UserAttributesListProps {
  initialAttributes: UserAttributeItem[]
}

export function UserAttributesList({ initialAttributes }: UserAttributesListProps) {
  const intl = useIntl()
  const createAttr = useCreateUserAttribute()
  const updateAttr = useUpdateUserAttribute()
  const deleteAttr = useDeleteUserAttribute()

  return (
    <ScalarAttributeList
      initialAttributes={initialAttributes}
      builtinFields={builtinFields(intl)}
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
          id: id as UserAttributeId,
          label: values.label,
          description: values.description || null,
          type: values.type,
          currencyCode: values.type === 'currency' ? (values.currencyCode as CurrencyCode) : null,
          externalKey: values.externalKey || null,
        })
      }
      onDelete={(id) => deleteAttr.mutateAsync(id as UserAttributeId)}
    />
  )
}
