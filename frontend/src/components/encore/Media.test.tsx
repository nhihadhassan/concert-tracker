import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { encoreFetch } from '../../lib/api'
import { convertClip, readClip } from './clipConvert'
import { sendClip } from './mediaUpload'
import { Media } from './Media'

vi.mock('../../lib/api', () => ({ encoreFetch: vi.fn() }))
vi.mock('./mediaUpload', async (original) => ({
  ...await original<typeof import('./mediaUpload')>(), preparePhotoUpload: vi.fn(async (file: File) => file), sendClip: vi.fn(async () => undefined),
}))
vi.mock('./clipConvert', () => ({
  readClip: vi.fn(async () => ({ duration: 95, strip: 'data:image/jpeg;base64,', width: 2160, height: 3840, fps: 60 })),
  convertClip: vi.fn(async () => new Blob(['clip'], { type: 'video/mp4' })),
}))

const photo = (name: string) => new File(['photo'], name, { type: 'image/jpeg' })
let uploads: string[]
let refuse = ''

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:photo')
  URL.revokeObjectURL = vi.fn()
  uploads = []
  refuse = ''
  vi.mocked(encoreFetch).mockImplementation(async (path, options) => {
    if (path.endsWith('/capabilities')) return Response.json({ recaps: true, photo_upload_bytes: 4_000_000, recap_photos: 3,
      concert_bytes: 100_000_000, account_bytes: 1_000_000_000 })
    if (options?.method !== 'POST') return Response.json([])
    const { name } = (options.body as FormData).get('upload') as File
    if (name === refuse) return Response.json({ detail: 'This image could not be processed' }, { status: 415 })
    uploads.push(name)
    return Response.json({ id: name, size_bytes: 5 })
  })
})

async function choose(...files: File[]) {
  render(<QueryClientProvider client={new QueryClient()}><Media scope="member:library" concertId="show" /></QueryClientProvider>)
  const input = await screen.findByLabelText('Choose photos')
  expect(input).toHaveAttribute('multiple')
  fireEvent.change(input, { target: { files } })
}
const submit = (name: string) => fireEvent.submit(screen.getByRole('button', { name }).closest('form')!)

it('uploads every chosen photo, one request each', async () => {
  await choose(photo('one.jpeg'), photo('two.heic'), photo('three.jpeg'))
  fireEvent.click(screen.getByRole('button', { name: 'Take out three.jpeg' }))
  submit('Add 2 photos')
  expect(await screen.findByText('Added 2 photos.')).toBeInTheDocument()
  expect(uploads).toEqual(['one.jpeg', 'two.heic'])
  expect(vi.mocked(encoreFetch).mock.calls.find(([, options]) => options?.method === 'POST')![1]!.body)
    .toSatisfy((body: FormData) => body.get('concert_id') === 'show' && body.get('audience') === 'private' && body.get('quality') === 'compact')
})

it('keeps only a refused photo so trying again adds no duplicates', async () => {
  refuse = 'bad.jpeg'
  await choose(photo('bad.jpeg'), photo('good.jpeg'))
  submit('Add 2 photos')
  expect(await screen.findByRole('alert')).toHaveTextContent('bad.jpeg This image could not be processed')
  expect(await screen.findByText('Added 1 photo.')).toBeInTheDocument()
  refuse = ''
  submit('Try 1 photo again')
  await waitFor(() => expect(uploads).toEqual(['good.jpeg', 'bad.jpeg']))
})

it('takes only as many photos as the show has room for', async () => {
  await choose(...['1', '2', '3', '4'].map((name) => photo(`${name}.jpeg`)))
  expect(screen.getByRole('alert')).toHaveTextContent('This show has room for 3 more photos, so 1 was left out.')
  expect(screen.getByRole('button', { name: 'Add 3 photos' })).toBeInTheDocument()
})

const videos = { clips: true, recap_clips: 3, clip_seconds: 30, clip_upload_bytes: 25_000_000 }
let steps: string[]
function serveVideos(saved: object[] = []) {
  steps = []
  HTMLMediaElement.prototype.pause = vi.fn()
  vi.mocked(sendClip).mockReset().mockResolvedValue(undefined)
  vi.mocked(convertClip).mockClear()
  vi.mocked(encoreFetch).mockImplementation(async (path, options) => {
    if (path.endsWith('/capabilities')) return Response.json(videos)
    if (path.endsWith('/playback')) return Response.json({ url: 'https://storage.test/clip', download_url: 'https://storage.test/save' })
    if (!options?.method) return Response.json(saved)
    steps.push(`${options.method} ${path.replace('/v1/encore/media', '')}`)
    return Response.json({ id: 'v1', upload_url: 'https://storage.test/put' })
  })
}
async function chooseVideo() {
  render(<QueryClientProvider client={new QueryClient()}><Media scope="member:library" concertId="show" /></QueryClientProvider>)
  fireEvent.change(await screen.findByLabelText('Choose a video'), { target: { files: [new File(['video'], 'IMG.mov', { type: 'video/quicktime' })] } })
}

it('trims a long video, sends it to storage, and starts it as private', async () => {
  serveVideos()
  await chooseVideo()
  fireEvent.change(await screen.findByLabelText('Choose 30 seconds'), { target: { value: '12' } })
  expect(screen.getByText('0:12 to 0:42')).toBeInTheDocument()
  submit('Add video')
  expect(await screen.findByText('Added 1 video.')).toBeInTheDocument()
  expect(vi.mocked(convertClip).mock.calls[0][1]).toMatchObject({ start: 12, seconds: 30 })
  expect(vi.mocked(sendClip).mock.calls[0][0]).toBe('https://storage.test/put')
  expect(steps).toEqual(['POST /clips', 'POST /clips/v1/finish'])
  const [, sent] = vi.mocked(encoreFetch).mock.calls.find(([path]) => path.endsWith('/clips'))!
  expect(JSON.parse(String(sent!.body))).toMatchObject({ concert_id: 'show', audience: 'private', size_bytes: 4 })
})

it('gives back the place of a failed upload and tries again without converting twice', async () => {
  serveVideos()
  vi.mocked(sendClip).mockRejectedValueOnce(new Error('The upload was interrupted.'))
  await chooseVideo()
  await screen.findByRole('button', { name: 'Add video' })
  submit('Add video')
  expect(await screen.findByRole('alert')).toHaveTextContent('The upload was interrupted.')
  submit('Try again')
  expect(await screen.findByText('Added 1 video.')).toBeInTheDocument()
  expect(steps).toEqual(['POST /clips', 'DELETE /v1', 'POST /clips', 'POST /clips/v1/finish'])
  expect(convertClip).toHaveBeenCalledTimes(1)
})

it('says what a 4K video becomes and saves it in the chosen quality', async () => {
  serveVideos()
  await chooseVideo()
  expect(await screen.findByText(/Original: 4K, 60 fps/)).toHaveTextContent('Saves at 30 fps, about 9 MB in 720p or 19 MB in 1080p.')
  vi.mocked(sendClip).mockRejectedValueOnce(new Error('The upload was interrupted.'))
  submit('Add video')
  await screen.findByRole('alert')
  fireEvent.click(screen.getByLabelText('1080p'))
  submit('Try again')
  expect(await screen.findByText('Added 1 video.')).toBeInTheDocument()
  expect(vi.mocked(convertClip).mock.calls.map(([, options]) => options.quality)).toEqual(['720p', '1080p'])
})

it('offers no larger size than the original', async () => {
  serveVideos()
  vi.mocked(readClip).mockResolvedValueOnce({ duration: 20, strip: '', width: 1280, height: 720, fps: 30 })
  await chooseVideo()
  expect(await screen.findByText(/Original: 720p, 30 fps/)).toHaveTextContent('Saves at 30 fps, about 6 MB.')
  expect(screen.queryByLabelText('1080p')).not.toBeInTheDocument()
})

it('refuses a file over 250 MB before opening it', async () => {
  serveVideos()
  vi.mocked(readClip).mockClear()
  render(<QueryClientProvider client={new QueryClient()}><Media scope="member:library" concertId="show" /></QueryClientProvider>)
  const file = new File(['video'], 'IMG.mov', { type: 'video/quicktime' })
  Object.defineProperty(file, 'size', { value: 312_000_000 })
  fireEvent.change(await screen.findByLabelText('Choose a video'), { target: { files: [file] } })
  expect(await screen.findByRole('alert')).toHaveTextContent('This video is 312 MB. Choose one up to 250 MB, or trim it in your photo app first.')
  expect(readClip).not.toHaveBeenCalled()
})

it('explains a video this browser cannot open', async () => {
  serveVideos()
  vi.mocked(readClip).mockRejectedValueOnce(new Error('This browser cannot open this video.'))
  await chooseVideo()
  expect(await screen.findByRole('alert')).toHaveTextContent('This browser cannot open this video.')
  expect(screen.getByLabelText('Choose a video')).toBeEnabled()
})

it('counts saved videos toward the limit and shows no uploader without the feature', async () => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  const clip = (id: string) => ({ id, kind: 'clip', audience: 'private', caption: '', status: 'available', is_mine: true })
  serveVideos([clip('a'), clip('b'), clip('c')])
  render(<QueryClientProvider client={new QueryClient()}><Media scope="member:library" concertId="show" /></QueryClientProvider>)
  expect(await screen.findByText('This show has all 3 videos. Remove one to add another.')).toBeInTheDocument()
  expect(screen.getByText('3 videos')).toBeInTheDocument()
  expect(screen.getAllByRole('button', { name: 'Remove video' })).toHaveLength(3)
  vi.unstubAllGlobals()
})
