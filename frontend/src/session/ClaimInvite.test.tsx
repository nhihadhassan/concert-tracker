import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { ClaimInvite } from './ClaimInvite'

const request = vi.hoisted(() => vi.fn())
vi.mock('../lib/api', () => ({ apiRequest: request }))

it('explains a refused link, then sends the sign-up email and allows a correction', async () => {
  request.mockRejectedValueOnce(new Error('This invite link is no longer valid')).mockResolvedValue({ ok: true })
  render(<ClaimInvite token="secret" />)
  fireEvent.change(screen.getByLabelText('Email address'), { target: { value: ' ryan@example.invalid ' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send my sign-up email' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('no longer valid')
  fireEvent.click(screen.getByRole('button', { name: 'Send my sign-up email' }))
  expect(await screen.findByRole('heading', { name: 'Check your email' })).toBeInTheDocument()
  expect(JSON.parse(request.mock.lastCall![1].body)).toEqual({ token: 'secret', email: 'ryan@example.invalid' })
  fireEvent.click(screen.getByRole('button', { name: 'Use a different email' }))
  expect(screen.getByLabelText('Email address')).toBeInTheDocument()
})
