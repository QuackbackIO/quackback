/**
 * The conversation's files, each with a tick, for the convert-to-post dialog.
 * None is ticked until the agent ticks it: a post can be public, and each
 * file is a choice. Loaded with the dialog's first file list, so the inbox
 * does not carry it.
 */
import { useIntl } from 'react-intl'
import { Checkbox } from '@/components/ui/checkbox'
import { FileBadge } from '@/components/shared/files/file-badge'
import { formatBytes, type FileFamily } from '@/lib/shared/files/file-types'

export interface ConvertibleFile {
  fileId: string
  name: string
  size: number
  family: FileFamily
}

export default function ConvertToPostFiles({
  files,
  ticked,
  onToggle,
  disabled,
  atCap,
}: {
  files: readonly ConvertibleFile[]
  ticked: ReadonlySet<string>
  /** As many are ticked as a post takes: only untick from here. */
  atCap?: boolean
  onToggle: (fileId: string, on: boolean) => void
  disabled?: boolean
}) {
  const intl = useIntl()
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-sm font-medium">
        {intl.formatMessage({
          id: 'admin.inbox.convertToPostDialog.files',
          defaultMessage: 'Add files to the post',
        })}
      </legend>
      <ul className="max-h-40 space-y-0.5 overflow-y-auto">
        {files.map((file) => {
          const id = `convert-file-${file.fileId}`
          return (
            <li
              key={file.fileId}
              className="flex items-center gap-2.5 rounded-md px-1.5 py-1 hover:bg-muted/60"
            >
              <Checkbox
                id={id}
                checked={ticked.has(file.fileId)}
                disabled={disabled || (atCap && !ticked.has(file.fileId))}
                onCheckedChange={(on) => onToggle(file.fileId, on === true)}
              />
              <label
                htmlFor={id}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5"
              >
                <FileBadge name={file.name} family={file.family} />
                <span className="min-w-0 flex-1 truncate text-sm">{file.name}</span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {formatBytes(file.size)}
                </span>
              </label>
            </li>
          )
        })}
      </ul>
    </fieldset>
  )
}
