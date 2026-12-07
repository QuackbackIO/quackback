import { Link } from '@tanstack/react-router'
import { ChevronRightIcon } from '@heroicons/react/16/solid'
import { useIntl } from 'react-intl'
import { contentLangProps } from '@/lib/shared/i18n'

export interface BreadcrumbItem {
  label: string
  href?: string
  /** The language the label is in, when the help center wrote it. */
  locale?: string
}

interface HelpCenterBreadcrumbsProps {
  items: BreadcrumbItem[]
}

export function HelpCenterBreadcrumbs({ items }: HelpCenterBreadcrumbsProps) {
  const intl = useIntl()
  return (
    <nav
      aria-label={intl.formatMessage({
        id: 'portal.hc.breadcrumbs.ariaLabel',
        defaultMessage: 'Breadcrumb',
      })}
      className="flex items-center gap-1.5 text-sm text-muted-foreground"
    >
      {items.map((item, index) => {
        const isLast = index === items.length - 1
        return (
          <span key={item.label} className="flex items-center gap-1.5">
            {index > 0 && <ChevronRightIcon className="rtl:-scale-x-100 h-3.5 w-3.5 shrink-0" />}
            {isLast || !item.href ? (
              <span
                {...contentLangProps(item.locale)}
                className={isLast ? 'text-foreground font-medium' : undefined}
              >
                {item.label}
              </span>
            ) : (
              <Link
                to={item.href}
                {...contentLangProps(item.locale)}
                className="hover:text-foreground transition-colors"
              >
                {item.label}
              </Link>
            )}
          </span>
        )
      })}
    </nav>
  )
}
