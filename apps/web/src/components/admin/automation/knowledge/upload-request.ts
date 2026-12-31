/**
 * Send one file's bytes with upload progress. fetch cannot report how much
 * of a request body has gone, so this is XMLHttpRequest.
 */
export interface UploadRequest {
  method: 'PUT' | 'POST'
  url: string
  body: Blob
  contentType: string
  onProgress?: (fraction: number) => void
}

export interface UploadResponse {
  status: number
  /** The response body, parsed when it is JSON. */
  json: unknown
}

export function sendUploadRequest(request: UploadRequest): Promise<UploadResponse> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open(request.method, request.url)
    xhr.setRequestHeader('Content-Type', request.contentType)
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        request.onProgress?.(event.loaded / event.total)
      }
    }
    xhr.onload = () => {
      let json: unknown = null
      try {
        json = xhr.responseText ? JSON.parse(xhr.responseText) : null
      } catch {
        json = null
      }
      resolve({ status: xhr.status, json })
    }
    xhr.onerror = () => reject(new Error('Upload failed'))
    xhr.onabort = () => reject(new Error('Upload aborted'))
    xhr.send(request.body)
  })
}
