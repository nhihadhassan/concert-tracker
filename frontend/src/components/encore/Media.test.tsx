import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { encoreFetch } from '../../lib/api'
import { Media } from './Media'
import { preparePhotoUpload } from './mediaUpload'

vi.mock('../../lib/api', () => ({ encoreFetch: vi.fn() }))
vi.mock('./mediaUpload', async (original) => ({
  ...await original<typeof import('./mediaUpload')>(), preparePhotoUpload: vi.fn(async (file: File) => file),
}))

const photo = (name: string) => new File(['photo'], name, { type: 'image/jpeg' })
let uploads: string[]
let refuse = ''

beforeEach(() => {
  uploads = []
  refuse = ''
  vi.mocked(encoreFetch).mockImplementation(async (path, options) => {
    if (path.endsWith('/capabilities')) return Response.json({ recaps: true, photo_upload_bytes: 4_000_000, recap_photos: 3,
      concert_bytes: 100_000_000, account_bytes: 2_000_000_000 })
    if (options?.method !== 'POST') return Response.json([])
    const { name } = (options.body as FormData).get('upload') as File
    if (name === refuse) return Response.json({ detail: 'This image could not be processed' }, { status: 415 })
    uploads.push(name)
    return Response.json({ id: name, size_bytes: 5 })
  })
})

async function choose(...files: File[]) {
  render(<QueryClientProvider client={new QueryClient()}><Media scope="member:library" concertId="show" /></QueryClientProvider>)
  const input = await screen.findByLabelText('Photos')
  expect(input).toHaveAttribute('multiple')
  fireEvent.change(input, { target: { files } })
  fireEvent.submit(input.closest('form')!)
}

it('uploads every chosen photo, one request each', async () => {
  await choose(photo('one.jpeg'), photo('two.heic'))
  expect(await screen.findByText('Added 2 photos.')).toBeInTheDocument()
  expect(uploads).toEqual(['one.jpeg', 'two.heic'])
  expect(preparePhotoUpload).toHaveBeenCalledTimes(2)
})

it('names a refused photo and still saves the rest', async () => {
  refuse = 'bad.jpeg'
  await choose(photo('bad.jpeg'), photo('good.jpeg'))
  expect(await screen.findByRole('alert')).toHaveTextContent('Not added: bad.jpeg (This image could not be processed)')
  expect(screen.getByText('Added 1 photo.')).toBeInTheDocument()
  expect(uploads).toEqual(['good.jpeg'])
})

it('says how much room is left before uploading anything', async () => {
  await choose(...['1', '2', '3', '4'].map((name) => photo(`${name}.jpeg`)))
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('You can add 3 more photos to this show.'))
  expect(uploads).toEqual([])
})
