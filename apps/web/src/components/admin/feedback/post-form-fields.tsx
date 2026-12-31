import { FormattedMessage, useIntl } from 'react-intl'
import { Controller, type UseFormReturn } from 'react-hook-form'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Badge } from '@/components/ui/badge'
import { RichTextEditor, type EditorDocument } from '@/components/ui/rich-text-editor'
import { FormControl, FormField, FormItem, FormMessage } from '@/components/ui/form'
import { FormError } from '@/components/shared/form-error'
import { TitleInput } from '@/components/shared/title-input'
import { usePostMediaUpload } from '@/lib/client/hooks/use-image-upload'
import type { JSONContent } from '@tiptap/react'
import type { Board, PostTag, PostStatusEntity } from '@/lib/shared/db-types'

interface PostFormFieldsProps {
  // oxlint-disable-next-line @typescript-eslint/no-explicit-any
  form: UseFormReturn<any>
  boards: Board[]
  statuses: PostStatusEntity[]
  tags: PostTag[]
  contentJson: JSONContent | null
  onContentChange: (document: EditorDocument) => void
  error?: string
  richMediaEnabled?: boolean
  videoEmbedsEnabled?: boolean
}

export function PostFormFields({
  form,
  boards,
  statuses,
  tags,
  contentJson,
  onContentChange,
  error,
  richMediaEnabled = true,
  videoEmbedsEnabled = true,
}: PostFormFieldsProps) {
  const intl = useIntl()
  const selectedBoard = boards.find((b) => b.id === form.watch('boardId'))
  const selectedStatus = statuses.find((s) => s.id === form.watch('statusId'))
  const { upload: uploadMedia } = usePostMediaUpload()

  return (
    <>
      {/* Header row with board and status selectors */}
      <div className="flex items-center gap-4 pt-3 px-4 sm:px-6">
        <FormField
          control={form.control}
          name="boardId"
          render={({ field }) => (
            <FormItem className="flex items-center gap-1">
              <span className="text-xs text-muted-foreground">
                <FormattedMessage id="admin.feedback.postForm.board" defaultMessage="Board:" />
              </span>
              <Select onValueChange={field.onChange} value={field.value as string}>
                <FormControl>
                  <SelectTrigger
                    size="xs"
                    className="border-0 font-medium text-foreground hover:text-foreground/80 focus-visible:ring-0"
                  >
                    <SelectValue
                      placeholder={intl.formatMessage({
                        id: 'admin.feedback.postForm.selectBoard',
                        defaultMessage: 'Select board',
                      })}
                    >
                      {selectedBoard?.name ||
                        intl.formatMessage({
                          id: 'admin.feedback.postForm.selectBoard',
                          defaultMessage: 'Select board',
                        })}
                    </SelectValue>
                  </SelectTrigger>
                </FormControl>
                <SelectContent align="start">
                  {boards.map((board) => (
                    <SelectItem key={board.id} value={board.id}>
                      {board.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="statusId"
          render={({ field }) => (
            <FormItem className="flex items-center gap-1">
              <span className="text-xs text-muted-foreground">
                <FormattedMessage id="admin.feedback.postForm.status" defaultMessage="Status:" />
              </span>
              <Select onValueChange={field.onChange} value={field.value as string | undefined}>
                <FormControl>
                  <SelectTrigger
                    size="xs"
                    className="border-0 font-medium text-foreground hover:text-foreground/80 focus-visible:ring-0"
                  >
                    <SelectValue>
                      {selectedStatus && (
                        <div className="flex items-center gap-1.5">
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: selectedStatus.color }}
                          />
                          {selectedStatus.name}
                        </div>
                      )}
                    </SelectValue>
                  </SelectTrigger>
                </FormControl>
                <SelectContent align="start">
                  {statuses.map((status) => (
                    <SelectItem key={status.id} value={status.id}>
                      <div className="flex items-center gap-1.5">
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: status.color }}
                        />
                        {status.name}
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FormMessage />
            </FormItem>
          )}
        />
      </div>

      <div className="px-4 sm:px-6 py-4 space-y-2">
        {error && <FormError message={error} className="px-3 py-2 mb-4" />}

        <TitleInput
          control={form.control}
          placeholder={intl.formatMessage({
            id: 'admin.feedback.postForm.whatsTheFeedbackAbout',
            defaultMessage: "What's the feedback about?",
          })}
          autoFocus
        />

        <FormField
          control={form.control}
          name="content"
          render={() => (
            <FormItem>
              <FormControl>
                <RichTextEditor
                  parentHandlesModEnter
                  value={contentJson || ''}
                  onDocumentChange={onContentChange}
                  placeholder={intl.formatMessage({
                    id: 'admin.feedback.postForm.addMoreDetailsType',
                    defaultMessage: 'Add more details… Type / for commands',
                  })}
                  minHeight="200px"
                  borderless
                  toolbarPosition="bottom"
                  features={{
                    headings: true,
                    codeBlocks: true,
                    taskLists: true,
                    blockquotes: true,
                    dividers: true,
                    images: richMediaEnabled,
                    videos: richMediaEnabled,
                    tables: richMediaEnabled,
                    embeds: richMediaEnabled && videoEmbedsEnabled,
                    quackbackEmbeds: true,
                    bubbleMenu: true,
                    slashMenu: true,
                  }}
                  onImageUpload={richMediaEnabled ? uploadMedia : undefined}
                  onVideoUpload={richMediaEnabled ? uploadMedia : undefined}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        {/* Tags */}
        {tags.length > 0 && (
          <Controller
            control={form.control}
            name="tagIds"
            render={({ field }) => {
              const selectedIds = (field.value ?? []) as string[]
              return (
                <div className="flex flex-wrap gap-2 pt-2">
                  {tags.map((tag) => {
                    const isSelected = selectedIds.includes(tag.id)
                    return (
                      <Badge
                        key={tag.id}
                        variant="secondary"
                        className={`cursor-pointer text-xs transition-colors ${isSelected ? 'bg-foreground text-background hover:bg-foreground/90' : 'hover:bg-muted/80'}`}
                        onClick={() => {
                          if (isSelected) {
                            field.onChange(selectedIds.filter((id) => id !== tag.id))
                          } else {
                            field.onChange([...selectedIds, tag.id])
                          }
                        }}
                      >
                        {tag.name}
                      </Badge>
                    )
                  })}
                </div>
              )
            }}
          />
        )}
      </div>
    </>
  )
}
