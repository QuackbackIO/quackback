/**
 * The widget's post and comment file tray: the shared tray, uploading
 * through the widget's own endpoint and session. Loaded only once someone
 * picks a file.
 *
 * The upload is built here rather than taken from the messenger's
 * use-widget-file-upload: reaching that module from this chunk would split it
 * out of the messenger's chunk, one more request on every widget load. Only an
 * identified visitor attaches here, so the messenger's client-side refusal of
 * risky files for unverified visitors does not apply (the server checks
 * regardless).
 */
import { useCallback } from 'react'
import {
  OwnerAttachmentsTray,
  type OwnerAttachmentsFieldProps,
} from '@/components/shared/files/owner-attachments-field'
import { useFileUpload, type FileUploadCallOptions } from '@/lib/client/hooks/use-file-upload'
import { getWidgetAuthHeaders } from '@/lib/client/widget-auth'
import { useWidgetAuth } from './widget-auth-provider'
import { WidgetSessionError } from './use-widget-image-upload'

export function WidgetOwnerAttachmentsField(props: OwnerAttachmentsFieldProps) {
  const { ensureSession } = useWidgetAuth()
  const { upload: uploadToWidget } = useFileUpload({
    endpoint: '/api/widget/files',
    headers: getWidgetAuthHeaders,
  })
  const upload = useCallback(
    async (file: File, opts: FileUploadCallOptions = {}) => {
      if (!(await ensureSession())) throw new WidgetSessionError()
      return uploadToWidget(file, opts)
    },
    [ensureSession, uploadToWidget]
  )
  return <OwnerAttachmentsTray upload={upload} {...props} />
}
