import { useIntl } from 'react-intl'
import { nameInitial } from '@/lib/shared/utils/initial'
import { useEffect, useRef, useState } from 'react'
import { ArrowPathIcon, CameraIcon } from '@heroicons/react/24/solid'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { ImageCropper } from '@/components/ui/image-cropper'
import { cn } from '@/lib/shared/utils'
import { useSettingsLogo } from '@/lib/client/hooks/use-settings-queries'
import { useUploadWorkspaceLogo, useDeleteWorkspaceLogo } from '@/lib/client/mutations/settings'
import { toastError } from '@/lib/client/error-notice'

const RASTER_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp']

interface LogoUploaderProps {
  workspaceName: string
  onLogoChange?: (url: string | null) => void
  /** Scroll the control into view and highlight it briefly (a deep link to the logo). */
  focus?: boolean
}

export function LogoUploader({ workspaceName, onLogoChange, focus }: LogoUploaderProps) {
  const intl = useIntl()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const uploadButtonRef = useRef<HTMLButtonElement>(null)
  const [highlighted, setHighlighted] = useState(false)
  const [showCropper, setShowCropper] = useState(false)
  const [cropImageSrc, setCropImageSrc] = useState<string | null>(null)

  const { data: logoData } = useSettingsLogo()
  const uploadMutation = useUploadWorkspaceLogo()
  const deleteMutation = useDeleteWorkspaceLogo()

  const logoUrl = logoData?.url ?? null
  const hasCustomLogo = !!logoUrl

  useEffect(() => {
    onLogoChange?.(logoUrl)
  }, [logoUrl, onLogoChange])

  useEffect(() => {
    if (!focus) return
    rootRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    uploadButtonRef.current?.focus({ preventScroll: true })
    setHighlighted(true)
    const timer = window.setTimeout(() => setHighlighted(false), 3000)
    return () => window.clearTimeout(timer)
  }, [focus])

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    if (!RASTER_IMAGE_TYPES.includes(file.type)) {
      toast.error(
        intl.formatMessage({
          id: 'admin.settings.workspace.logoUploader.invalidFileTypeAllowed',
          defaultMessage: 'Invalid file type. Allowed: JPEG, PNG, GIF, WebP',
        })
      )
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error(
        intl.formatMessage({
          id: 'admin.settings.workspace.logoUploader.fileTooLargeMaximum',
          defaultMessage: 'File too large. Maximum size is 5MB',
        })
      )
      return
    }

    setCropImageSrc(URL.createObjectURL(file))
    setShowCropper(true)
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const handleCropComplete = async (croppedBlob: Blob) => {
    if (cropImageSrc) {
      URL.revokeObjectURL(cropImageSrc)
      setCropImageSrc(null)
    }
    uploadMutation.mutate(croppedBlob, {
      onSuccess: () =>
        toast.success(
          intl.formatMessage({
            id: 'admin.settings.workspace.logoUploader.logoUpdated',
            defaultMessage: 'Logo updated',
          })
        ),
      onError: (error) =>
        toastError(
          error,
          intl.formatMessage({
            id: 'admin.settings.workspace.logoUploader.uploadFailed',
            defaultMessage: 'Failed to upload the icon',
          })
        ),
    })
  }

  const handleCropperClose = (open: boolean) => {
    if (!open && cropImageSrc) {
      URL.revokeObjectURL(cropImageSrc)
      setCropImageSrc(null)
    }
    setShowCropper(open)
  }

  return (
    <div
      ref={rootRef}
      data-logo-highlight={highlighted || undefined}
      className={cn(
        'flex shrink-0 flex-col items-center gap-1 rounded-xl p-1.5 transition-shadow duration-500',
        highlighted && 'ring-2 ring-ring ring-offset-2 ring-offset-background'
      )}
    >
      <button
        type="button"
        onClick={() => fileInputRef.current?.click()}
        disabled={uploadMutation.isPending}
        className="relative group cursor-pointer"
        aria-hidden="true"
        tabIndex={-1}
      >
        {logoUrl ? (
          <img
            src={logoUrl}
            alt={workspaceName}
            className="h-14 w-14 rounded-xl object-cover border border-border transition-opacity group-hover:opacity-80"
          />
        ) : (
          <div className="h-14 w-14 rounded-xl bg-primary flex items-center justify-center text-primary-foreground text-xl font-semibold border border-border transition-opacity group-hover:opacity-80">
            {nameInitial(workspaceName) || 'W'}
          </div>
        )}
        {uploadMutation.isPending ? (
          <div className="absolute inset-0 flex items-center justify-center rounded-xl bg-black/50">
            <ArrowPathIcon className="h-5 w-5 animate-spin text-white" />
          </div>
        ) : (
          <div className="absolute inset-0 flex items-center justify-center rounded-xl bg-black/50 opacity-0 transition-opacity group-hover:opacity-100">
            <CameraIcon className="h-5 w-5 text-white" />
          </div>
        )}
      </button>
      <Button
        ref={uploadButtonRef}
        type="button"
        variant="outline"
        size="sm"
        onClick={() => fileInputRef.current?.click()}
        disabled={uploadMutation.isPending}
        aria-label={
          hasCustomLogo
            ? intl.formatMessage({
                id: 'admin.settings.workspace.logoUploader.changeIcon',
                defaultMessage: 'Change icon',
              })
            : intl.formatMessage({
                id: 'admin.settings.workspace.logoUploader.uploadIcon',
                defaultMessage: 'Upload icon',
              })
        }
      >
        {hasCustomLogo
          ? intl.formatMessage({
              id: 'admin.settings.workspace.logoUploader.change',
              defaultMessage: 'Change',
            })
          : intl.formatMessage({
              id: 'admin.settings.workspace.logoUploader.uploadIcon',
              defaultMessage: 'Upload icon',
            })}
      </Button>
      {hasCustomLogo && (
        <button
          type="button"
          onClick={() =>
            deleteMutation.mutate(undefined, {
              onSuccess: () => {
                toast.success(
                  intl.formatMessage({
                    id: 'admin.settings.workspace.logoUploader.logoRemoved',
                    defaultMessage: 'Logo removed',
                  })
                )
                onLogoChange?.(null)
              },
              onError: (error) =>
                toastError(
                  error,
                  intl.formatMessage({
                    id: 'admin.settings.workspace.logoUploader.removeFailed',
                    defaultMessage: 'Failed to remove the icon',
                  })
                ),
            })
          }
          disabled={deleteMutation.isPending}
          className="text-xs text-muted-foreground hover:text-destructive transition-colors"
        >
          {deleteMutation.isPending
            ? intl.formatMessage({
                id: 'admin.settings.workspace.logoUploader.removing',
                defaultMessage: 'Removing…',
              })
            : intl.formatMessage({
                id: 'admin.settings.workspace.logoUploader.remove',
                defaultMessage: 'Remove',
              })}
        </button>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/gif,image/webp"
        onChange={handleFileChange}
        className="hidden"
      />

      {cropImageSrc && (
        <ImageCropper
          imageSrc={cropImageSrc}
          open={showCropper}
          onOpenChange={handleCropperClose}
          onCropComplete={handleCropComplete}
          aspectRatio={1}
          maxOutputSize={512}
          title={intl.formatMessage({
            id: 'admin.settings.workspace.logoUploader.cropYourLogo',
            defaultMessage: 'Crop your logo',
          })}
        />
      )}
    </div>
  )
}
