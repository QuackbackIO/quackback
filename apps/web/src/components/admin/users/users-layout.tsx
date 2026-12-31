import { useIntl } from 'react-intl'
import { AdminFilterLayout } from '@/components/admin/admin-filter-layout'

interface UsersLayoutProps {
  segmentNav: React.ReactNode
  children: React.ReactNode
}

export function UsersLayout({ segmentNav, children }: UsersLayoutProps) {
  const intl = useIntl()
  return (
    <AdminFilterLayout
      filters={segmentNav}
      headerTitle={intl.formatMessage({ id: 'admin.people.layout.title', defaultMessage: 'Users' })}
    >
      {children}
    </AdminFilterLayout>
  )
}
