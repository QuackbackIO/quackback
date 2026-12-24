import { FormattedMessage, useIntl } from 'react-intl'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { PlusIcon } from '@heroicons/react/24/solid'
import { HandThumbDownIcon } from '@heroicons/react/24/outline'
import { CategoryIcon } from '@/components/help-center/category-icon'
import { ArticleAudienceControl } from '@/components/admin/help-center/article-audience-control'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import type { SegmentItem } from '@/components/admin/segments/segment-multi-select'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  SidebarContainer,
  SidebarRow,
  SidebarDivider,
} from '@/components/shared/sidebar-primitives'
import { helpCenterQueries } from '@/lib/client/queries/help-center'
import { CategoryFormDialog } from './category-form-dialog'

interface HelpCenterMetadataSidebarProps {
  categoryId?: string
  onCategoryChange: (categoryId: string) => void
  isPublished: boolean
  onPublishToggle: () => void
  authorName?: string | null
  segments?: SegmentItem[]
  segmentIds?: string[]
  onSegmentIdsChange?: (ids: string[]) => void
  notHelpfulCount?: number
  onOpenFeedback?: () => void
  /** "1 published · 1 needs update": the article's other languages. */
  languagesSummary?: string
  publishPending?: boolean
}

function SidebarContent({
  categoryId,
  onCategoryChange,
  isPublished,
  onPublishToggle,
  authorName,
  segments,
  segmentIds,
  onSegmentIdsChange,
  notHelpfulCount,
  onOpenFeedback,
  languagesSummary,
  publishPending,
}: HelpCenterMetadataSidebarProps) {
  const intl = useIntl()
  const [createCategoryOpen, setCreateCategoryOpen] = useState(false)
  const { data: categories } = useQuery(helpCenterQueries.categories())

  return (
    <>
      <SidebarRow
        label={intl.formatMessage({
          id: 'admin.helpCenter.metadataSidebar.status',
          defaultMessage: 'Status',
        })}
      >
        <button
          type="button"
          onClick={onPublishToggle}
          disabled={publishPending}
          className="flex items-center gap-2 text-sm disabled:opacity-60"
        >
          <span
            className="h-2 w-2 rounded-full shrink-0"
            style={{ backgroundColor: isPublished ? '#22c55e' : '#a1a1aa' }}
          />
          {publishPending
            ? isPublished
              ? intl.formatMessage({
                  id: 'admin.helpCenter.metadataSidebar.unpublishing',
                  defaultMessage: 'Unpublishing…',
                })
              : intl.formatMessage({
                  id: 'admin.helpCenter.metadataSidebar.publishing',
                  defaultMessage: 'Publishing…',
                })
            : isPublished
              ? intl.formatMessage({
                  id: 'admin.helpCenter.metadataSidebar.published',
                  defaultMessage: 'Published',
                })
              : intl.formatMessage({
                  id: 'admin.helpCenter.metadataSidebar.draft',
                  defaultMessage: 'Draft',
                })}
        </button>
      </SidebarRow>

      <SidebarDivider />

      <SidebarRow
        label={intl.formatMessage({
          id: 'admin.helpCenter.metadataSidebar.category',
          defaultMessage: 'Category',
        })}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Select value={categoryId || undefined} onValueChange={onCategoryChange}>
            <SelectTrigger size="sm" className="flex-1 min-w-0">
              {/* Saving without a pick files the article under General. */}
              <SelectValue
                placeholder={intl.formatMessage({
                  id: 'admin.helpCenter.metadataSidebar.general',
                  defaultMessage: 'General',
                })}
              />
            </SelectTrigger>
            <SelectContent align="end">
              {categories?.map((cat) => (
                <SelectItem key={cat.id} value={cat.id}>
                  <span className="flex items-center gap-1.5">
                    {cat.icon && <CategoryIcon icon={cat.icon} className="w-4 h-4 shrink-0" />}
                    <span className="truncate" dir="auto">
                      {cat.name}
                    </span>
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <button
            type="button"
            onClick={() => setCreateCategoryOpen(true)}
            className="h-8 w-8 flex items-center justify-center rounded-md border border-border/50 text-muted-foreground hover:text-foreground hover:bg-muted transition-colors shrink-0"
            title={intl.formatMessage({
              id: 'admin.helpCenter.metadataSidebar.createNewCategory',
              defaultMessage: 'Create new category',
            })}
          >
            <PlusIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      </SidebarRow>

      <CategoryFormDialog
        open={createCategoryOpen}
        onOpenChange={setCreateCategoryOpen}
        onCreated={(id) => onCategoryChange(id)}
      />

      {authorName && (
        <>
          <SidebarDivider />
          <SidebarRow
            label={intl.formatMessage({
              id: 'admin.helpCenter.metadataSidebar.author',
              defaultMessage: 'Author',
            })}
          >
            <span dir="auto" className="text-sm text-foreground">
              {authorName}
            </span>
          </SidebarRow>
        </>
      )}

      {segments && onSegmentIdsChange ? (
        <>
          <SidebarDivider />
          <SidebarRow
            label={intl.formatMessage({
              id: 'admin.helpCenter.metadataSidebar.audience',
              defaultMessage: 'Audience',
            })}
          >
            <ArticleAudienceControl
              segments={segments}
              value={segmentIds ?? []}
              onChange={onSegmentIdsChange}
            />
          </SidebarRow>
        </>
      ) : null}

      {languagesSummary ? (
        <>
          <SidebarDivider />
          <SidebarRow
            label={intl.formatMessage({
              id: 'admin.helpCenter.metadataSidebar.languages',
              defaultMessage: 'Languages',
            })}
          >
            <span className="text-sm text-foreground">{languagesSummary}</span>
          </SidebarRow>
        </>
      ) : null}

      {onOpenFeedback && (notHelpfulCount ?? 0) > 0 ? (
        <>
          <SidebarDivider />
          <SidebarRow
            label={intl.formatMessage({
              id: 'admin.helpCenter.metadataSidebar.feedback',
              defaultMessage: 'Feedback',
            })}
          >
            <Button type="button" variant="ghost" size="sm" onClick={onOpenFeedback}>
              <HandThumbDownIcon className="h-3.5 w-3.5" />
              <FormattedMessage
                id="admin.helpCenter.metadataSidebar.unhelpful"
                defaultMessage="Unhelpful"
              />
              <Badge size="sm" variant="secondary">
                {notHelpfulCount}
              </Badge>
            </Button>
          </SidebarRow>
        </>
      ) : null}
    </>
  )
}

export function HelpCenterMetadataSidebar(props: HelpCenterMetadataSidebarProps) {
  return (
    <SidebarContainer className="overflow-y-auto">
      <SidebarContent {...props} />
    </SidebarContainer>
  )
}

export { SidebarContent as HelpCenterMetadataSidebarContent }
