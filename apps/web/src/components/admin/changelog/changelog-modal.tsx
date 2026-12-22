import { deferAutomaticReload } from '@/lib/client/server-fn-fetch'
import { errorText } from '@/lib/client/error-text'
import { isRevisionConflict } from '@/lib/client/autosave'
import { CHANGELOG_SAVE_LABELS } from './changelog-status-labels'
import { FormattedMessage, useIntl } from 'react-intl'
import { useState, useCallback, useEffect, useId, useRef } from 'react'
import { useKeyboardSubmit } from '@/lib/client/hooks/use-keyboard-submit'
import { ModalFooter } from '@/components/shared/modal-footer'
import { useForm } from 'react-hook-form'
import { useQuery } from '@tanstack/react-query'
import { standardSchemaResolver } from '@hookform/resolvers/standard-schema'
import { Loader2 } from 'lucide-react'
import { Cog6ToothIcon } from '@heroicons/react/24/solid'
import { ModalHeader } from '@/components/shared/modal-header'
import { FormError } from '@/components/shared/form-error'
import { updateChangelogSchema } from '@/lib/shared/schemas/changelog'
import type { TiptapContent } from '@/lib/shared/schemas/posts'
import { useUpdateChangelog } from '@/lib/client/mutations/changelog'
import { changelogQueries } from '@/lib/client/queries/changelog'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import { Form } from '@/components/ui/form'
import { ChangelogFormFields } from './changelog-form-fields'
import { ChangelogMetadataSidebar } from './changelog-metadata-sidebar'
import { useWorkspaceLauncherUpdates } from './use-workspace-announces'
import { ChangelogMetadataSidebarContent } from './changelog-metadata-sidebar-content'
import { toPublishState, type PublishState } from '@/lib/shared/schemas/changelog'
import {
  type ChangelogId,
  type PostId,
  type ChangelogCategoryId,
  type SegmentId,
} from '@quackback/ids'
import type { JSONContent } from '@tiptap/react'
import type { EditorDocument } from '@/components/ui/rich-text-editor'
import { getChangelogLanguagesFn } from '@/lib/server/functions/changelog-translations'
import { languagePanel } from '@/components/admin/language-tabs'
import { ChangelogLanguageBar } from './changelog-language-bar'
import { ChangelogVersionEditor, changelogVersionKeys } from './changelog-version-editor'
import { ChangelogEmailAudience } from './changelog-email-audience'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { PERMISSIONS } from '@/lib/shared/permissions'

interface ChangelogModalContentProps {
  entryId: ChangelogId
  onClose: () => void
}

export function ChangelogModalContent({ entryId, onClose }: ChangelogModalContentProps) {
  const intl = useIntl()
  const [contentJson, setContentJson] = useState<JSONContent | null>(null)
  const [linkedPostIds, setLinkedPostIds] = useState<PostId[]>([])
  const [categoryIds, setCategoryIds] = useState<ChangelogCategoryId[]>([])
  const [notifyChoice, setNotifyChoice] = useState<boolean>()
  const [segmentIds, setSegmentIds] = useState<SegmentId[]>([])
  const [segmentIdsTouched, setSegmentIdsTouched] = useState(false)
  const [editedPublishState, setPublishState] = useState<PublishState>()
  const [displayDateOverride, setDisplayDateOverride] = useState<Date | undefined>(undefined)
  const [displayDateTouched, setDisplayDateTouched] = useState(false)
  const [featuredImageUrl, setFeaturedImageUrl] = useState<string | null>(null)
  const [featuredImageTouched, setFeaturedImageTouched] = useState(false)
  const [announceOnLauncher, setAnnounceOnLauncher] = useState(true)
  const [announceTouched, setAnnounceTouched] = useState(false)
  const launcherUpdates = useWorkspaceLauncherUpdates()
  const [mobileSettingsOpen, setMobileSettingsOpen] = useState(false)
  const [hasInitialized, setHasInitialized] = useState(false)

  const updateChangelogMutation = useUpdateChangelog()

  // Fetch existing changelog data
  const {
    data: entry,
    isLoading,
    refetch,
  } = useQuery({
    ...changelogQueries.detail(entryId),
  })
  const publishState =
    editedPublishState ?? toPublishState(entry?.status ?? 'draft', entry?.publishedAt ?? null)
  const notificationState = entry?.notificationClaimed
    ? 'claimed'
    : entry?.notifyOnPublish === null
      ? 'review'
      : undefined
  const notify = entry?.notificationClaimed
    ? entry.notifyOnPublish
    : (notifyChoice ?? entry?.notifyOnPublish ?? null)
  // The entry's languages; the bar shows once the changelog offers any.
  const { data: languages } = useQuery({
    queryKey: changelogVersionKeys.languages(entryId),
    queryFn: () => getChangelogLanguagesFn({ data: { entryId } }),
  })
  const [activeLocale, setActiveLocale] = useState<string | null>(null)
  const activeVersion = languages?.languages.find((l) => l.locale === activeLocale)
  // Someone who can read drafts but not manage the changelog sees each
  // language read-only.
  const canManage = usePermission(PERMISSIONS.CHANGELOG_MANAGE)
  // The open language's unsaved edits, saved before the entry so the entry's
  // save (which closes the editor) never drops them.
  const saveVersionEdits = useRef<(() => Promise<boolean>) | null>(null)
  const handleSaveEditsChange = useCallback((save: (() => Promise<boolean>) | null) => {
    saveVersionEdits.current = save
  }, [])
  // Beside the send switch: the email's reach by language, once the
  // changelog offers languages.
  const emailAudience =
    canManage && languages && languages.languages.length > 0 ? (
      <ChangelogEmailAudience entryId={entryId} segmentIds={segmentIds} />
    ) : undefined

  const form = useForm({
    resolver: standardSchemaResolver(updateChangelogSchema),
    defaultValues: {
      id: entryId as string,
      title: '',
      content: '',
      linkedPostIds: [] as string[],
      publishState: { type: 'draft' as const },
    },
  })

  // An edit may live in a language version or in the sidebar, outside the form.
  useEffect(() => {
    if (hasInitialized) return deferAutomaticReload()
  }, [hasInitialized])

  // Initialize form with fetched data
  useEffect(() => {
    if (entry && !hasInitialized) {
      form.setValue('title', entry.title)
      form.setValue('content', entry.content)
      setContentJson(entry.contentJson as JSONContent | null)
      setLinkedPostIds(entry.linkedPosts.map((p) => p.id))
      setCategoryIds(entry.categories.map((c) => c.id))
      setDisplayDateOverride(entry.displayDate ? new Date(entry.displayDate) : undefined)
      setDisplayDateTouched(false)
      setFeaturedImageUrl(entry.featuredImageUrl)
      setFeaturedImageTouched(false)
      setSegmentIds((entry.segmentIds ?? []) as SegmentId[])
      setSegmentIdsTouched(false)
      setAnnounceOnLauncher(entry.announceOnLauncher)
      setAnnounceTouched(false)
      setHasInitialized(true)
    }
  }, [entry, form, hasInitialized])

  const handleContentChange = useCallback(
    (document: EditorDocument) => {
      setContentJson(document.json())
      form.setValue('content', document.markdown(), { shouldValidate: false, shouldDirty: true })
    },
    [form]
  )

  function handleDisplayDateChange(value: Date | undefined) {
    if (value) {
      setDisplayDateOverride(value)
      setDisplayDateTouched(true)
    }
  }

  function handleDisplayDateClear() {
    setDisplayDateOverride(undefined)
    setDisplayDateTouched(true)
  }

  function handleFeaturedImageChange(url: string | null) {
    setFeaturedImageUrl(url)
    setFeaturedImageTouched(true)
  }

  function handleSegmentIdsChange(ids: SegmentId[]) {
    setSegmentIds(ids)
    setSegmentIdsTouched(true)
  }

  function handleAnnounceChange(announce: boolean) {
    setAnnounceOnLauncher(announce)
    setAnnounceTouched(true)
  }

  const handleSubmit = form.handleSubmit(async (data) => {
    if (activeVersion && saveVersionEdits.current && !(await saveVersionEdits.current())) return
    // A title-only edit must never reinstate a withdrawn schedule. Publishing,
    // rescheduling or changing notifications requires a current decision.
    const checkChoice =
      !entry?.notificationClaimed &&
      (notifyChoice !== undefined ||
        editedPublishState?.type === 'published' ||
        editedPublishState?.type === 'scheduled')
    const displayDatePayload = displayDateTouched
      ? displayDateOverride === undefined
        ? null
        : displayDateOverride
      : undefined

    updateChangelogMutation.mutate(
      {
        id: entryId,
        title: data.title,
        content: data.content,
        contentJson: contentJson as TiptapContent | null,
        linkedPostIds,
        categoryIds,
        publishState: editedPublishState,
        // Never overwrite another editor's choice on an unrelated edit.
        notify: notifyChoice,
        expectedNotify: checkChoice ? entry?.notifyOnPublish : undefined,
        ...(displayDatePayload !== undefined && { displayDate: displayDatePayload }),
        // Only send when the admin changed it, so an untouched value isn't
        // round-tripped and a cleared one is (null clears).
        ...(featuredImageTouched && { featuredImageUrl }),
        // Same touched-gate as featuredImageUrl: an untouched targeting list
        // isn't round-tripped; an edited one (including cleared to [])
        // replaces the stored list wholesale.
        ...(segmentIdsTouched && { segmentIds }),
        // Same touched-gate: a value set through the API is never overwritten
        // by an untouched editor.
        ...(announceTouched && { announceOnLauncher }),
      },
      {
        onSuccess: () => {
          onClose()
        },
        onError: (err) => {
          if (isRevisionConflict(err)) {
            setNotifyChoice(undefined)
            void refetch()
          }
        },
      }
    )
  })

  const handleKeyDown = useKeyboardSubmit(handleSubmit)

  const getSubmitButtonText = () => {
    if (updateChangelogMutation.isPending) {
      return intl.formatMessage(
        publishState.type === 'published'
          ? CHANGELOG_SAVE_LABELS.publishing
          : CHANGELOG_SAVE_LABELS.saving
      )
    }
    switch (publishState.type) {
      case 'draft':
        return intl.formatMessage(CHANGELOG_SAVE_LABELS.saveDraft)
      case 'scheduled':
        return intl.formatMessage(CHANGELOG_SAVE_LABELS.saveSchedule)
      case 'published':
        return intl.formatMessage(CHANGELOG_SAVE_LABELS.updateAndPublish)
    }
  }

  const tabsId = useId()
  const language = activeVersion?.locale ?? languages?.locale ?? ''

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-[400px]">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    )
  }

  return (
    <Form {...form}>
      <form onSubmit={handleSubmit} onKeyDown={handleKeyDown} className="flex flex-col h-full">
        {/* Header */}
        <ModalHeader
          section={intl.formatMessage({
            id: 'admin.changelog.modal.section',
            defaultMessage: 'Changelog',
          })}
          title={
            entry?.title ||
            intl.formatMessage({
              id: 'admin.changelog.modal.editEntry',
              defaultMessage: 'Edit entry',
            })
          }
          onClose={onClose}
          viewUrl={entry?.status === 'published' ? `/changelog/${entryId}` : null}
        />

        {updateChangelogMutation.isError && (
          <div role="alert" className="mx-4">
            <FormError
              message={errorText(
                updateChangelogMutation.error,
                intl.formatMessage({
                  id: 'admin.changelog.modal.saveFailed',
                  defaultMessage: "Couldn't save the entry",
                })
              )}
            />
          </div>
        )}
        {/* Main content area - 2 column layout on desktop */}
        <div className="flex flex-1 min-h-0">
          {/* Left: Content editor */}
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {languages && languages.languages.length > 0 && (
              <ChangelogLanguageBar
                id={tabsId}
                active={language}
                onSelect={(locale) => setActiveLocale(locale === languages.locale ? null : locale)}
                ownLocale={languages.locale}
                entries={languages.languages}
              />
            )}
            <div
              {...(languages?.languages.length ? languagePanel(tabsId, language) : {})}
              className="flex min-h-0 flex-1 flex-col"
            >
              {languages && activeVersion ? (
                <ChangelogVersionEditor
                  key={activeVersion.locale}
                  entryId={entryId}
                  locale={activeVersion.locale}
                  ownLocale={languages.locale}
                  state={activeVersion.state}
                  aiAvailable={languages.aiAvailable}
                  own={{ title: form.getValues('title') ?? '', contentJson }}
                  canEdit={canManage}
                  onSaveEditsChange={handleSaveEditsChange}
                />
              ) : (
                <ChangelogFormFields
                  form={form}
                  contentJson={contentJson}
                  onContentChange={handleContentChange}
                />
              )}
            </div>
          </div>

          {/* Right: Metadata sidebar (desktop only) */}
          <ChangelogMetadataSidebar
            publishState={publishState}
            onPublishStateChange={setPublishState}
            linkedPostIds={linkedPostIds}
            onLinkedPostsChange={setLinkedPostIds}
            categoryIds={categoryIds}
            onCategoriesChange={setCategoryIds}
            notify={notify}
            notificationState={notificationState}
            onNotifyChange={setNotifyChoice}
            segmentIds={segmentIds}
            onSegmentIdsChange={handleSegmentIdsChange}
            authorName={entry?.author?.name}
            publishedAt={entry?.publishedAt}
            displayDateValue={displayDateOverride}
            onDisplayDateChange={handleDisplayDateChange}
            onDisplayDateClear={handleDisplayDateClear}
            featuredImageUrl={featuredImageUrl}
            onFeaturedImageChange={handleFeaturedImageChange}
            launcherUpdates={launcherUpdates}
            announceOnLauncher={announceOnLauncher}
            onAnnounceOnLauncherChange={handleAnnounceChange}
            emailAudience={emailAudience}
          />
        </div>

        {/* Footer */}
        <ModalFooter
          onCancel={onClose}
          submitLabel={getSubmitButtonText()}
          isPending={updateChangelogMutation.isPending}
        >
          {/* Mobile settings button */}
          <Sheet open={mobileSettingsOpen} onOpenChange={setMobileSettingsOpen}>
            <SheetTrigger asChild>
              <Button type="button" variant="outline" size="sm" className="lg:hidden">
                <Cog6ToothIcon className="h-4 w-4 me-1.5" />
                <FormattedMessage id="admin.changelog.modal.settings" defaultMessage="Settings" />
              </Button>
            </SheetTrigger>
            <SheetContent side="bottom" className="h-[70vh]">
              <SheetHeader>
                <SheetTitle>
                  <FormattedMessage
                    id="admin.changelog.modal.entrySettings"
                    defaultMessage="Entry settings"
                  />
                </SheetTitle>
              </SheetHeader>
              <div className="p-4 overflow-y-auto">
                <ChangelogMetadataSidebarContent
                  publishState={publishState}
                  onPublishStateChange={setPublishState}
                  linkedPostIds={linkedPostIds}
                  onLinkedPostsChange={setLinkedPostIds}
                  categoryIds={categoryIds}
                  onCategoriesChange={setCategoryIds}
                  notify={notify}
                  notificationState={notificationState}
                  onNotifyChange={setNotifyChoice}
                  segmentIds={segmentIds}
                  onSegmentIdsChange={handleSegmentIdsChange}
                  authorName={entry?.author?.name}
                  publishedAt={entry?.publishedAt}
                  displayDateValue={displayDateOverride}
                  onDisplayDateChange={handleDisplayDateChange}
                  onDisplayDateClear={handleDisplayDateClear}
                  featuredImageUrl={featuredImageUrl}
                  onFeaturedImageChange={handleFeaturedImageChange}
                  launcherUpdates={launcherUpdates}
                  announceOnLauncher={announceOnLauncher}
                  onAnnounceOnLauncherChange={handleAnnounceChange}
                  emailAudience={emailAudience}
                />
              </div>
            </SheetContent>
          </Sheet>
        </ModalFooter>
      </form>
    </Form>
  )
}
