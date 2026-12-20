import { useEffect, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { previewRequest } from './api'
import { photoPath, profilePhotosKey, type PhotoSlots } from './useProfilePhotos'

type PhotoSlot = 'avatar' | 'banner'
const labels = { avatar: 'Profile photo', banner: 'Banner' } as const
const dimensions = { avatar: [384, 384], banner: [1440, 600] } as const
async function cropPhoto(source: string, slot: PhotoSlot, horizontal: number, vertical: number) {
  const image = new Image()
  image.src = source
  await image.decode().catch(() => { throw new Error('Choose a JPEG, PNG, or WebP that this browser can open.') })
  const [width, height] = dimensions[slot]
  const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight)
  const cropWidth = width / scale
  const cropHeight = height / scale
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { alpha: false })
  if (!context) throw new Error('This browser could not crop the photo.')
  context.drawImage(image,
    (image.naturalWidth - cropWidth) * horizontal / 100,
    (image.naturalHeight - cropHeight) * vertical / 100,
    cropWidth, cropHeight, 0, 0, width, height)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.84))
  if (!blob) throw new Error('The photo could not be prepared.')
  return blob
}

function ProfilePhotoEditor({ slot, scope, saved }: { slot: PhotoSlot; scope: string; saved: boolean }) {
  const client = useQueryClient()
  const [chosen, setChosen] = useState<File>()
  const [preview, setPreview] = useState('')
  const [horizontal, setHorizontal] = useState(50)
  const [vertical, setVertical] = useState(50)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [inputKey, setInputKey] = useState(0)
  const label = labels[slot]
  useEffect(() => {
    if (!chosen) return
    const url = URL.createObjectURL(chosen)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [chosen])

  const save = useMutation({
    mutationFn: async (remove: boolean) => {
      if (remove) return previewRequest(scope, `${photoPath}/${slot}`, { method: 'DELETE' })
      const body = new FormData()
      body.set('upload', await cropPhoto(preview, slot, horizontal, vertical), `${slot}.jpg`)
      return previewRequest(scope, `${photoPath}/${slot}`, { method: 'POST', body })
    },
    onSuccess: async (_, removed) => {
      setChosen(undefined)
      setInputKey((key) => key + 1)
      setNotice(removed ? `${label} reset.` : `${label} saved.`)
      await client.invalidateQueries({ queryKey: profilePhotosKey(scope) })
    },
  })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (chosen && preview) save.mutate(false)
  }

  return (
    <form className="encore-profile-photo-editor" onSubmit={submit}>
      <h4>{label}</h4>
      <label>
        Choose {label.toLowerCase()}
        <input key={inputKey} type="file" accept="image/jpeg,image/png,image/webp" disabled={save.isPending} onChange={(event) => {
          const file = event.target.files?.[0]
          setError('')
          setNotice('')
          save.reset()
          setPreview('')
          setHorizontal(50)
          setVertical(50)
          if (file && file.size > 30_000_000) {
            setChosen(undefined)
            setError('Choose a photo smaller than 30 MB.')
            return
          }
          setChosen(file)
        }} />
      </label>
      {chosen && preview ? (
        <>
          <img className={`encore-photo-crop encore-photo-crop-${slot}`} src={preview} alt={`${label} crop preview`}
            style={{ objectPosition: `${horizontal}% ${vertical}%` }}
            onError={() => { setError('This photo could not be opened.'); setPreview('') }} />
          <div className="encore-photo-position">
            <label>Horizontal position<input type="range" min="0" max="100" value={horizontal} disabled={save.isPending} onChange={(event) => setHorizontal(Number(event.target.value))} /></label>
            <label>Vertical position<input type="range" min="0" max="100" value={vertical} disabled={save.isPending} onChange={(event) => setVertical(Number(event.target.value))} /></label>
          </div>
        </>
      ) : null}
      <div className="encore-actions">
        <button type="submit" className="button button-primary" disabled={!chosen || !preview || save.isPending}>
          {save.isPending && !save.variables ? 'Saving…' : `Save ${label.toLowerCase()}`}
        </button>
        {saved ? <button type="button" className="button button-secondary" disabled={save.isPending} onClick={() => save.mutate(true)}>
          {save.isPending && save.variables ? 'Resetting…' : `Reset ${label.toLowerCase()}`}
        </button> : null}
      </div>
      {error || save.error ? <p role="alert">{error || save.error?.message}</p> : null}
      {notice ? <p role="status">{notice}</p> : null}
    </form>
  )
}

export function ProfilePhotoSettings({ scope, photos }: { scope: string; photos: PhotoSlots }) {
  if (!photos.available) return <p>Profile photo uploads are unavailable right now.</p>
  return (
    <section aria-labelledby="encore-profile-photos">
      <h3 id="encore-profile-photos">Profile photos</h3>
      <p>Only you can see these photos.</p>
      <div className="encore-profile-photo-grid">
        <ProfilePhotoEditor slot="avatar" scope={scope} saved={Boolean(photos.avatar)} />
        <ProfilePhotoEditor slot="banner" scope={scope} saved={Boolean(photos.banner)} />
      </div>
    </section>
  )
}
