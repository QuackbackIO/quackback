/**
 * One language's version of a changelog entry in the editor: its own title
 * and body with its own draft or published state. A language with no version
 * yet offers "Translate with AI" (a draft for review) or a start from the
 * entry's own text. A published version whose entry's text changed since
 * shows "Needs update" until a person marks it up to date.
 */
import { useEffect, useState } from 'react'
import { FormattedMessage, useIntl } from 'react-intl'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import type { JSONContent } from '@tiptap/react'
import type { ChangelogId } from '@quackback/ids'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { RichTextEditor, type EditorDocument } from '@/components/ui/rich-text-editor'
import { FormError } from '@/components/shared/form-error'
import { useImageUpload } from '@/lib/client/hooks/use-image-upload'
import { errorText } from '@/lib/client/error-text'
import type { SupportedLocale } from '@/lib/shared/i18n'
import type { TiptapContent } from '@/lib/shared/db-types'
import {
  deleteChangelogTranslationFn,
  getChangelogTranslationFn,
  markChangelogTranslationCurrentFn,
  saveChangelogTranslationFn,
  setChangelogTranslationStatusFn,
  translateChangelogEntryFn,
} from '@/lib/server/functions/changelog-translations'
import { changelogLanguageName as languageName } from '@/components/shared/changelog-language'
import type { LanguageDotState } from './changelog-language-bar'

export const changelogVersionKeys = {
  languages: (entryId: string) => ['changelog', 'languages', entryId] as const,
  version: (entryId: string, locale: string) => ['changelog', 'version', entryId, locale] as const,
}

interface VersionEditorProps {
  entryId: ChangelogId
  locale: string
  ownLocale: string
  state: LanguageDotState
  aiAvailable: boolean
  /** The entry's own text, to start a version from. */
  own: { title: string; contentJson: JSONContent | null }
  /** Can change the version; false shows it read-only. */
  canEdit: boolean
  /**
   * Hands the modal a way to save the edits on screen (or null when the form
   * goes), so the entry's own save does not drop them. Resolves false when the
   * save failed.
   */
  onSaveEditsChange?: (save: (() => Promise<boolean>) | null) => void
}

export function ChangelogVersionEditor(props: VersionEditorProps) {
  const { entryId, locale } = props
  const { data: version, isLoading } = useQuery({
    queryKey: changelogVersionKeys.version(entryId, locale),
    queryFn: () =>
      getChangelogTranslationFn({ data: { entryId, locale: locale as SupportedLocale } }),
  })
  const [started, setStarted] = useState(false)

  if (isLoading) {
    return (
      <div className="flex flex-1 items-center justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    )
  }
  if (!version && !started) {
    return <MissingVersion {...props} onStart={() => setStarted(true)} />
  }
  return (
    <VersionForm
      key={version?.updatedAt ?? 'new'}
      {...props}
      initial={
        version
          ? {
              title: version.title,
              contentJson: version.contentJson as JSONContent | null,
              status: version.status,
              checkFailed: version.checkResult?.ok === false,
            }
          : { title: props.own.title, contentJson: props.own.contentJson, status: null }
      }
      startedFromOwn={!version}
    />
  )
}

/** Refetch the bar and this version after a change. */
function useRefresh(entryId: string, locale: string) {
  const queryClient = useQueryClient()
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: changelogVersionKeys.languages(entryId) }),
      queryClient.invalidateQueries({ queryKey: changelogVersionKeys.version(entryId, locale) }),
    ])
}

function MissingVersion({
  entryId,
  locale,
  ownLocale,
  aiAvailable,
  canEdit,
  onStart,
}: VersionEditorProps & { onStart: () => void }) {
  const intl = useIntl()
  const refresh = useRefresh(entryId, locale)
  const language = languageName(locale)
  const own = languageName(ownLocale)
  const [notice, setNotice] = useState<string | null>(null)
  const ai = useMutation({
    mutationFn: () =>
      translateChangelogEntryFn({ data: { entryId, locale: locale as SupportedLocale } }),
    onSuccess: async (outcome) => {
      if (outcome.kind === 'paused') {
        setNotice(
          intl.formatMessage({
            id: 'admin.changelog.languages.aiPaused',
            defaultMessage:
              'The AI allowance is used up for now. Try again later, or start from the original text.',
          })
        )
      }
      await refresh()
    },
  })
  return (
    <div className="flex flex-1 flex-col items-center px-6 py-16 text-center">
      <h3 className="text-base font-semibold">
        <FormattedMessage
          id="admin.changelog.languages.notInYet"
          defaultMessage="This entry is not in {language} yet"
          values={{ language }}
        />
      </h3>
      <p className="mt-2 text-sm text-muted-foreground">
        <FormattedMessage
          id="admin.changelog.languages.readersSee"
          defaultMessage="Readers who use {language} see the {own} entry."
          values={{ language, own }}
        />
      </p>
      {canEdit && (
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          {aiAvailable && (
            <Button
              type="button"
              variant="outline"
              disabled={ai.isPending}
              onClick={() => ai.mutate()}
            >
              {ai.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              <FormattedMessage
                id="admin.changelog.languages.translateWithAi"
                defaultMessage="Translate with AI"
              />
            </Button>
          )}
          <Button type="button" variant="outline" disabled={ai.isPending} onClick={onStart}>
            <FormattedMessage
              id="admin.changelog.languages.startFrom"
              defaultMessage="Start from the {own} text"
              values={{ own }}
            />
          </Button>
        </div>
      )}
      {canEdit && aiAvailable && (
        <p className="mt-3 text-xs text-muted-foreground">
          <FormattedMessage
            id="admin.changelog.languages.aiMakesADraft"
            defaultMessage="AI makes a draft. Nothing goes live until you publish it."
          />
        </p>
      )}
      {notice && <p className="mt-3 text-xs text-muted-foreground">{notice}</p>}
      {ai.isError && (
        <p className="mt-3 text-xs text-destructive">
          {errorText(
            ai.error,
            intl.formatMessage({
              id: 'admin.changelog.languages.aiFailed',
              defaultMessage: "Couldn't translate the entry",
            })
          )}
        </p>
      )}
    </div>
  )
}

function VersionForm({
  entryId,
  locale,
  ownLocale,
  state,
  canEdit,
  onSaveEditsChange,
  initial,
  startedFromOwn,
}: VersionEditorProps & {
  initial: {
    title: string
    contentJson: JSONContent | null
    status: 'draft' | 'published' | null
    checkFailed?: boolean
  }
  /** No version is saved yet: the text on screen is a copy of the entry's. */
  startedFromOwn: boolean
}) {
  const intl = useIntl()
  const refresh = useRefresh(entryId, locale)
  const { upload: uploadImage } = useImageUpload({ prefix: 'changelog' })
  const [title, setTitle] = useState(initial.title)
  const [doc, setDoc] = useState<{ json: JSONContent | null; markdown: string | undefined }>({
    json: initial.contentJson,
    markdown: undefined,
  })
  const key = { entryId, locale: locale as SupportedLocale }
  // Edits on screen that are not saved yet: the title, the body, or text
  // copied from the entry for a version not saved before.
  const dirty = startedFromOwn || title !== initial.title || doc.markdown !== undefined
  const saveText = (status?: 'draft' | 'published') =>
    saveChangelogTranslationFn({
      data: {
        ...key,
        title,
        content: doc.markdown,
        contentJson: doc.json as TiptapContent | null,
        ...(status ? { status } : {}),
      },
    })
  const action = useMutation({
    mutationFn: async (kind: 'draft' | 'publish' | 'save' | 'unpublish' | 'delete' | 'current') => {
      if (kind === 'unpublish')
        return setChangelogTranslationStatusFn({ data: { ...key, status: 'draft' } })
      if (kind === 'delete') return deleteChangelogTranslationFn({ data: key })
      if (kind === 'current') {
        // Saves the edits on screen first, so they are what is marked up to
        // date, and the refetch after does not replace them with the old text.
        if (dirty) await saveText()
        return markChangelogTranslationCurrentFn({ data: key })
      }
      return saveText(kind === 'publish' ? 'published' : kind === 'draft' ? 'draft' : undefined)
    },
    onSuccess: refresh,
  })
  // The entry's own save (the modal footer) saves these edits first.
  const saveEdits = async (): Promise<boolean> => {
    if (!dirty || !canEdit) return true
    try {
      await action.mutateAsync('save')
      return true
    } catch {
      return false
    }
  }
  useEffect(() => {
    onSaveEditsChange?.(saveEdits)
  })
  useEffect(() => () => onSaveEditsChange?.(null), [onSaveEditsChange])
  const published = initial.status === 'published'
  const busy = action.isPending
  return (
    <div
      className="flex h-full min-h-0 flex-col gap-3 px-4 py-4 sm:px-6"
      // The entry form saves on Cmd/Ctrl+Enter; that shortcut is not for this version.
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.stopPropagation()
      }}
    >
      {action.isError && (
        <FormError
          className="px-3 py-2"
          message={errorText(
            action.error,
            intl.formatMessage({
              id: 'admin.changelog.languages.saveFailed',
              defaultMessage: "Couldn't save this language",
            })
          )}
        />
      )}
      {state === 'needs_update' && (
        <div
          role="note"
          data-testid="changelog-version-needs-update"
          className="flex flex-wrap items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm"
        >
          <span className="flex-1">
            <FormattedMessage
              id="admin.changelog.languages.needsUpdateNote"
              defaultMessage="The {own} text changed since this version was made."
              values={{ own: languageName(ownLocale) }}
            />
          </span>
          {canEdit && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => action.mutate('current')}
            >
              <FormattedMessage
                id="admin.changelog.languages.markCurrent"
                defaultMessage="Mark as up to date"
              />
            </Button>
          )}
        </div>
      )}
      {initial.checkFailed && (
        <p role="note" className="text-xs text-muted-foreground">
          <FormattedMessage
            id="admin.changelog.languages.checkFailed"
            defaultMessage="Check this draft: some code, links or images did not carry over."
          />
        </p>
      )}
      <Input
        aria-label={intl.formatMessage({
          id: 'admin.changelog.languages.titleLabel',
          defaultMessage: 'Title',
        })}
        lang={locale}
        value={title}
        readOnly={!canEdit}
        maxLength={200}
        // The editor sits inside the entry's form: Enter here must not save
        // the entry and close the editor over this unsaved version.
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.preventDefault()
        }}
        onChange={(e) => setTitle(e.target.value)}
        className="text-lg font-semibold"
      />
      <RichTextEditor
        value={doc.json || ''}
        onDocumentChange={(next: EditorDocument) =>
          setDoc({ json: next.json(), markdown: next.markdown() })
        }
        minHeight="100%"
        fill
        className="min-h-0 flex-1"
        borderless
        toolbarPosition="bottom"
        features={{
          headings: true,
          images: true,
          codeBlocks: true,
          taskLists: true,
          blockquotes: true,
          tables: true,
          dividers: true,
          bubbleMenu: true,
          slashMenu: true,
          embeds: true,
          quackbackEmbeds: true,
        }}
        onImageUpload={uploadImage}
        disabled={!canEdit}
      />
      {canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          {initial.status !== null && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => action.mutate('delete')}
              className="me-auto text-destructive"
            >
              <FormattedMessage id="admin.changelog.languages.delete" defaultMessage="Delete" />
            </Button>
          )}
          {published ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => action.mutate('unpublish')}
              >
                <FormattedMessage
                  id="admin.changelog.languages.unpublish"
                  defaultMessage="Unpublish"
                />
              </Button>
              <Button type="button" size="sm" disabled={busy} onClick={() => action.mutate('save')}>
                <FormattedMessage id="admin.changelog.languages.save" defaultMessage="Save" />
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => action.mutate('draft')}
              >
                <FormattedMessage
                  id="admin.changelog.languages.saveDraft"
                  defaultMessage="Save draft"
                />
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => action.mutate('publish')}
              >
                <FormattedMessage
                  id="admin.changelog.languages.publish"
                  defaultMessage="Publish {language}"
                  values={{ language: languageName(locale) }}
                />
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
