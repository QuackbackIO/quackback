/**
 * The widget's post and comment file tray: the shared tray, uploading
 * through the widget's own endpoint and session. Loaded only once someone
 * picks a file.
 */
import {
  OwnerAttachmentsTray,
  type OwnerAttachmentsFieldProps,
} from '@/components/shared/files/owner-attachments-field'
import { useWidgetFileUpload } from './use-widget-file-upload'

export function WidgetOwnerAttachmentsField(props: OwnerAttachmentsFieldProps) {
  const { upload } = useWidgetFileUpload()
  return <OwnerAttachmentsTray upload={upload} {...props} />
}
