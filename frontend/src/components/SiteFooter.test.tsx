import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SiteFooter } from './SiteFooter'

const member = {
  hasDiscover: true, classic: false, darkMode: true,
  onNavigate: vi.fn(), onSearch: vi.fn(), onThemeToggle: vi.fn(),
}

describe('SiteFooter', () => {
  it.each([['signed out', undefined], ['signed in', member]])('credits the maker and lists every project when %s', (_, value) => {
    render(<SiteFooter member={value} />)
    const footer = screen.getByRole('contentinfo')
    expect(within(footer).getByRole('link', { name: 'Made by Nhihad Hassan, Toronto photographer' }))
      .toHaveAttribute('href', 'https://www.nhihadhassan.ca')
    const projects = within(within(footer).getByRole('list', { name: 'Projects' })).getAllByRole('listitem')
    expect(projects.map((item) => [item.textContent, item.querySelector('a')?.getAttribute('href')])).toEqual([
      ['Reel Talk, film diary', 'https://reeltalk.nhihadhassan.ca'],
      ['GeoMaster, geography game', 'https://geomaster.nhihadhassan.ca'],
      ['Bhalo, language lessons', 'https://bhalo.nhihadhassan.ca'],
      ['Encore, concert journal', undefined],
      ['FairShare, shared expenses', 'https://fairshare.nhihadhassan.ca'],
      ['BudgetBuddy, spending tracker', 'https://budgetbuddy.nhihadhassan.ca'],
    ])
  })
})
