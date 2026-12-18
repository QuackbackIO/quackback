/**
 * Confirm copy for deleting help center content. A delete is soft: each item
 * moves to Deleted items and can be restored there, one at a time, for 30
 * days.
 */
import type { IntlShape } from 'react-intl'

export function articleDeleteDescription(intl: IntlShape): string {
  return intl.formatMessage({
    id: 'admin.helpCenter.deleteCopy.article',
    defaultMessage:
      'The article moves to Deleted items. You can restore it from there for 30 days.',
  })
}

export function categoryDeleteDescription(
  intl: IntlShape,
  name: string,
  impact: { descendantCount: number; articleCount: number }
): string {
  const parts: string[] = []
  if (impact.descendantCount > 0) {
    parts.push(
      intl.formatMessage(
        {
          id: 'admin.helpCenter.deleteCopy.subCategories',
          defaultMessage: '{count, plural, one {# sub-category} other {# sub-categories}}',
        },
        { count: impact.descendantCount }
      )
    )
  }
  if (impact.articleCount > 0) {
    parts.push(
      intl.formatMessage(
        {
          id: 'admin.helpCenter.deleteCopy.articles',
          defaultMessage: '{count, plural, one {# article} other {# articles}}',
        },
        { count: impact.articleCount }
      )
    )
  }
  if (parts.length === 0) {
    return intl.formatMessage(
      {
        id: 'admin.helpCenter.deleteCopy.category',
        defaultMessage:
          '"{name}" moves to Deleted items. You can restore it from there for 30 days.',
      },
      { name }
    )
  }
  return intl.formatMessage(
    {
      id: 'admin.helpCenter.deleteCopy.categoryWith',
      defaultMessage:
        '"{name}" along with {contents} moves to Deleted items. You can restore each from there for 30 days.',
    },
    { name, contents: intl.formatList(parts, { type: 'conjunction' }) }
  )
}
