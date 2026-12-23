import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SiteFooter } from './SiteFooter'

const member = {
  hasDiscover: true, classic: false, darkMode: true,
  onNavigate: vi.fn(), onSearch: vi.fn(), onThemeToggle: vi.fn(),
}

describe('SiteFooter', () => {
  it.each([['signed out', undefined], ['signed in', member]])('credits the maker and lists the other projects when %s', (_, value) => {
    render(<SiteFooter member={value} />)
    const footer = screen.getByRole('contentinfo')
    expect(within(footer).getByRole('link', { name: 'Made by Nhihad Hassan, Toronto photographer' }))
      .toHaveAttribute('href', 'https://www.nhihadhassan.ca')
    const projects = within(within(footer).getByRole('list', { name: 'More projects' })).getAllByRole('link')
    expect(projects.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Reel Talk, film diary', 'https://reeltalk.nhihadhassan.ca'],
      ['GeoMaster, geography game', 'https://geomaster.nhihadhassan.ca'],
      ['Bhalo, language lessons', 'https://bhalo.nhihadhassan.ca'],
    ])
  })
})
