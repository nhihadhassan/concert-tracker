import { Moon, Search, Sun } from 'lucide-react'
import type { MouseEvent } from 'react'
import './SiteFooter.css'

type FooterLink = { label: string; href: string }

const concertArchive = { label: 'Concert archive', href: '/' }
const exploreLinks = [
  { label: 'Home', href: '/?view=home' },
  concertArchive,
  { label: 'Find concerts', href: '/?view=discover' },
  { label: 'Release calendar', href: '/?view=discover&section=releases' },
]
const libraryLinks = [
  { label: 'Album journal', href: '/?view=albums' },
  { label: 'Concert stats', href: '/?view=stats' },
  { label: 'Live Recap', href: '/?view=wrapped' },
]
// Encore has no link: it is listed as the site you are on.
const projects: { label: string; href?: string }[] = [
  { label: 'Reel Talk, film diary', href: 'https://reeltalk.nhihadhassan.ca' },
  { label: 'GeoMaster, geography game', href: 'https://geomaster.nhihadhassan.ca' },
  { label: 'Bhalo, language lessons', href: 'https://bhalo.nhihadhassan.ca' },
  { label: 'Encore, concert journal' },
  { label: 'FairShare, shared expenses', href: 'https://fairshare.nhihadhassan.ca' },
  { label: 'BudgetBuddy, spending tracker', href: 'https://budgetbuddy.nhihadhassan.ca' },
]

interface MemberFooter {
  hasDiscover: boolean
  classic: boolean
  darkMode: boolean
  onNavigate: (event: MouseEvent<HTMLAnchorElement>) => void
  onSearch: (query: string) => void
  onThemeToggle: () => void
}

type SiteFooterProps = { member: MemberFooter } | { member?: undefined }

export function SiteFooter(props: SiteFooterProps) {
  const { member } = props
  const themeLabel = member?.darkMode ? 'Switch to daylight mode' : 'Switch to dark mode'
  const linkList = (links: FooterLink[]) => (
    <ul>
      {links.map(({ href, label }) => (
        <li key={href}><a href={href} onClick={member?.onNavigate}>{label}</a></li>
      ))}
    </ul>
  )

  return (
    <footer className={`encore-site-footer${member ? ' encore-site-footer-member' : ''}${member && !member.darkMode ? ' encore-site-footer-daylight' : ''}`}>
      <div className="encore-footer-inner">
        <div className="encore-footer-grid">
          <div className="encore-footer-identity">
            <a className="encore-footer-brand" href="/" onClick={member?.onNavigate} aria-label="Encore concert archive">
              <img src="/favicon.svg" width="42" height="42" alt="" />
              <span>ENCORE<span>.</span></span>
            </a>
            <p>Your concert and album journal.</p>
          </div>
          {member ? (
            <>
              <nav aria-labelledby="encore-footer-explore">
                <h2 id="encore-footer-explore">Explore</h2>
                {linkList(member.hasDiscover ? exploreLinks : [concertArchive])}
              </nav>
              <nav aria-labelledby="encore-footer-library">
                <h2 id="encore-footer-library">Your library</h2>
                {linkList(libraryLinks)}
              </nav>
              <form action="/" role="search" aria-labelledby="encore-footer-search-heading" onSubmit={(event) => {
                event.preventDefault()
                const query = String(new FormData(event.currentTarget).get('q') ?? '').trim()
                if (query) member.onSearch(query)
              }}>
                <h2 id="encore-footer-search-heading"><label htmlFor="encore-footer-search">Search concerts</label></h2>
                <div className="encore-footer-search">
                  <input id="encore-footer-search" name="q" type="search" placeholder="Artist or venue" required maxLength={120} />
                  <button type="submit" aria-label="Search"><Search size={18} aria-hidden="true" /></button>
                </div>
              </form>
            </>
          ) : null}
        </div>
        <div className="encore-footer-made">
          <a className="encore-footer-maker" href="https://www.nhihadhassan.ca">Made by Nhihad Hassan, Toronto photographer</a>
          <div className="encore-footer-projects">
            <p id="encore-footer-projects">Projects</p>
            <ul aria-labelledby="encore-footer-projects">
              {projects.map(({ href, label }) => (
                <li key={label}>{href ? <a href={href}>{label}</a> : <span aria-current="true">{label}</span>}</li>
              ))}
            </ul>
          </div>
        </div>
        <div className="encore-footer-utility">
          <small>© {new Date().getFullYear()} Encore</small>
          <nav aria-label="Site footer">
            <a href="/privacy.html">Privacy &amp; support</a>
            <a href="/terms.html">Terms</a>
            {member ? (
              <>
                <a href="/?view=classic" aria-current={member.classic ? 'page' : undefined} onClick={member.onNavigate}>Classic view</a>
                <button type="button" className="encore-footer-theme" onClick={member.onThemeToggle} aria-label={themeLabel}>
                  {member.darkMode ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
                  {member.darkMode ? 'Daylight' : 'Dark mode'}
                </button>
              </>
            ) : null}
          </nav>
        </div>
      </div>
    </footer>
  )
}
