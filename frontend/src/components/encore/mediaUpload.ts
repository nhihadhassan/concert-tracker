export function formatMediaSize(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${Number((bytes / 1_000_000_000).toFixed(1))} GB`
  if (bytes >= 1_000_000) return `${Number((bytes / 1_000_000).toFixed(1))} MB`
  return `${Math.ceil(bytes / 1000)} KB`
}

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
