import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { encoreFetch } from '../../lib/api'
import { Media } from './Media'

vi.mock('../../lib/api', () => ({ encoreFetch: vi.fn() }))
vi.mock('./mediaUpload', async (original) => ({
  ...await original<typeof import('./mediaUpload')>(), preparePhotoUpload: vi.fn(async (file: File) => file),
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
