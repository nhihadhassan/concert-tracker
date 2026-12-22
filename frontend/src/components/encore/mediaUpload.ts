export function formatMediaSize(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${Number((bytes / 1_000_000_000).toFixed(1))} GB`
  if (bytes >= 1_000_000) return `${Number((bytes / 1_000_000).toFixed(1))} MB`
  return `${Math.ceil(bytes / 1000)} KB`
}

/** The largest video that can be picked. It is shrunk before it is uploaded. */
export const CLIP_SOURCE_BYTES = 250_000_000

/** Both save at 30 frames a second. 30 seconds of 1080p stays under the 25 MB upload limit. */
export const CLIP_QUALITIES = {
  '720p': { edge: 1280, bitrate: 2_500_000 },
  '1080p': { edge: 1920, bitrate: 5_000_000 },
} as const
export type ClipQuality = keyof typeof CLIP_QUALITIES

/** Shrinks a photo in the browser, which also turns HEIC into JPEG where the browser can read it. */
export async function preparePhotoUpload(file: File, quality: FormDataEntryValue | null, limit: number) {
  if (file.size > 100_000_000) throw new Error('Choose a photo smaller than 100 MB.')

  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    const readable = await image.decode().then(() => true, () => false)
    if (!readable) {
      // Chrome on a computer cannot open HEIC, but the server can.
      if (file.size <= limit) return file
      throw new Error(`This browser cannot open this photo. Export it as a JPEG, or choose one under ${formatMediaSize(limit)}.`)
    }
    const edge = quality === 'high' ? 2400 : 1600
    const ratio = Math.min(1, edge / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio))
    const context = canvas.getContext('2d', { alpha: false })
    if (!context) throw new Error('This browser could not resize the photo.')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const compressed = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', quality === 'high' ? 0.9 : 0.8),
    )
    if (!compressed || compressed.size > limit) {
      throw new Error('This photo is too large. Choose Compact quality or a smaller image.')
    }
    return new File([compressed], 'photo.jpg', { type: 'image/jpeg' })
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function formatClipTime(seconds: number): string {
  const whole = Math.round(seconds)
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

/** Puts a clip straight into storage. Only XMLHttpRequest reports how much has been sent. */
export function sendClip(url: string, clip: Blob, signal: AbortSignal, onProgress: (portion: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    const stop = () => request.abort()
    request.open('PUT', url)
    request.setRequestHeader('Content-Type', 'video/mp4')
    request.upload.onprogress = ({ loaded, total }) => onProgress(total ? loaded / total : 0)
    request.onload = () => request.status >= 200 && request.status < 300 ? resolve() : reject(new Error('The video could not be uploaded. Try again.'))
    request.onerror = () => reject(new Error('The upload was interrupted. Check your connection and try again.'))
    request.onabort = () => reject(new DOMException('Cancelled', 'AbortError'))
    request.onloadend = () => signal.removeEventListener('abort', stop)
    signal.addEventListener('abort', stop)
    if (signal.aborted) return reject(new DOMException('Cancelled', 'AbortError'))
    request.send(clip)
  })
}
