import { Link } from '@tanstack/react-router'
import { ChevronRightIcon } from '@heroicons/react/16/solid'
import { useIntl } from 'react-intl'

export interface BreadcrumbItem {
  label: string
  href?: string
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
              <span className={isLast ? 'written text-foreground font-medium' : 'written'}>
                {item.label}
              </span>
            ) : (
              <Link to={item.href} className="written hover:text-foreground transition-colors">
                {item.label}
              </Link>
            )}
          </span>
        )
      })}
    </nav>
  )
}
