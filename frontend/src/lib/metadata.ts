import { useEffect } from 'react'
import type { Album, Concert } from '../types'

const SITE_URL = 'https://concert-tracker-sepia.vercel.app'

export const previewViews = ['home', 'activity', 'diary', 'discover', 'groups', 'messages', 'media', 'profile', 'taste'] as const
export type PreviewView = typeof previewViews[number]

export type MetadataView = PreviewView | 'concerts' | 'stage' | 'albums' | 'album-detail' | 'stats' | 'recap' | 'scrapbook' | 'settings' | 'detail' | 'friends' | 'not-found'

interface MetadataInput {
  album?: Album | null
  concert?: Concert | null
  missing?: boolean
  privateLibrary?: boolean
  view: MetadataView
}

interface PageMetadata {
  canonical: string | null
  description: string
  noindex?: boolean
  title: string
}

const cleanVenue = (venue: string) => venue.replace(/\s*\([^)]*\)\s*$/, '').trim()
const absoluteUrl = (path: string) => `${SITE_URL}${path}`

const PAGE_NAMES: Record<string, string> = {
  stage: 'Concerts', concerts: 'Concerts', albums: 'Albums', stats: 'Stats', recap: 'Wrapped',
  scrapbook: 'Scrapbook', settings: 'Settings', friends: 'Friends', 'not-found': 'Page not found',
}

/** Private pages are never indexed, so the title only has to tell tabs and history apart. */
function privateTitle(view: string, artist?: string, album?: string) {
  const name = view === 'detail' ? artist : view === 'album-detail' ? album : PAGE_NAMES[view]
  return name ? `${name} · Encore` : 'Encore'
}

export function buildPageMetadata({ album, concert, missing = false, privateLibrary = false, view }: MetadataInput): PageMetadata {
  if (previewViews.some((item) => item === view)) return {
    title: `${view.charAt(0).toUpperCase()}${view.slice(1)} · Encore`,
    description: 'Sign in to access Encore.', canonical: null, noindex: true,
  }
  if (view === 'friends' || privateLibrary) return {
    title: privateTitle(view, concert?.artist, album?.title),
    description: 'Sign in to access your Encore library.', canonical: null, noindex: true,
  }
  if (view === 'not-found') return {
    canonical: null,
    description: 'The requested Encore page could not be found.',
    noindex: true,
    title: 'Encore | Page Not Found',
  }
  if (view === 'detail') {
    if (missing) return {
      canonical: null,
      description: 'This concert is not available in the Encore archive.',
      noindex: true,
      title: 'Encore | Concert Not Found',
    }
    if (concert) {
      const venue = cleanVenue(concert.venue)
      return {
        canonical: absoluteUrl(`/?concert=${encodeURIComponent(concert.id)}`),
        description: `A concert memory for ${concert.artist} at ${venue} on ${concert.date}.`,
        title: `${concert.artist} at ${venue} | Encore`,
      }
    }
    return { canonical: absoluteUrl(`/?concert=${encodeURIComponent(new URLSearchParams(location.search).get('concert') ?? '')}`), description: 'Open a saved concert memory in Encore.', title: 'Encore | Concert Memory' }
  }
  if (view === 'album-detail') {
    if (missing) return {
      canonical: null,
      description: 'This album is not available in the Encore journal.',
      noindex: true,
      title: 'Encore | Album Not Found',
    }
    if (album) return {
      canonical: absoluteUrl(`/?album=${encodeURIComponent(album.id)}`),
      description: `Review, track notes, and rankings for ${album.title} by ${album.artist}.`,
      title: `${album.title} by ${album.artist} | Encore`,
    }
    return { canonical: absoluteUrl(`/?album=${encodeURIComponent(new URLSearchParams(location.search).get('album') ?? '')}`), description: 'Open a saved album review in Encore.', title: 'Encore | Album Review' }
  }
  if (view === 'stage') return { canonical: absoluteUrl('/'), description: 'Explore your concert archive, upcoming shows, and personal live recaps.', title: 'Encore | Concerts' }
  if (view === 'albums') return { canonical: absoluteUrl('/?view=albums'), description: 'Browse a shared album journal with personal reviews, scores, and track notes.', title: 'Encore | Albums' }
  if (view === 'stats') return { canonical: absoluteUrl('/?view=stats'), description: 'Explore concert attendance, ratings, venues, archive stories, and listening insights.', title: 'Encore | Stats' }
  if (view === 'settings') return { canonical: absoluteUrl('/?view=settings'), noindex: true, description: 'Choose how Encore displays concert ratings.', title: 'Encore | Settings' }
  if (view === 'scrapbook') return { canonical: absoluteUrl('/?view=scrapbook'), noindex: true, description: 'Browse your yearly concert scrapbook.', title: 'Encore | Recap Scrapbook' }
  if (view === 'recap') return { canonical: absoluteUrl('/?view=recap'), description: 'Revisit attended concerts through a personal live-music recap.', title: 'Encore | Live Recap' }
  return { canonical: absoluteUrl('/?view=classic'), noindex: true, description: 'Encore turns a personal concert archive into memories, insights, and yearly live recaps.', title: 'Encore | Concerts Classic' }
}

const setMeta = (selector: string, attribute: 'name' | 'property', key: string, content: string) => {
  let element = document.head.querySelector<HTMLMetaElement>(selector)
  if (!element) {
    element = document.createElement('meta')
    element.setAttribute(attribute, key)
    document.head.append(element)
  }
  element.content = content
}

export function usePageMetadata(metadata: PageMetadata) {
  useEffect(() => {
    document.title = metadata.title
    setMeta('meta[name="description"]', 'name', 'description', metadata.description)
    setMeta('meta[property="og:title"]', 'property', 'og:title', metadata.title)
    setMeta('meta[property="og:description"]', 'property', 'og:description', metadata.description)
    setMeta('meta[name="twitter:title"]', 'name', 'twitter:title', metadata.title)
    setMeta('meta[name="twitter:description"]', 'name', 'twitter:description', metadata.description)

    let canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]')
    if (metadata.canonical) {
      if (!canonical) {
        canonical = document.createElement('link')
        canonical.rel = 'canonical'
        document.head.append(canonical)
      }
      canonical.href = metadata.canonical
      setMeta('meta[property="og:url"]', 'property', 'og:url', metadata.canonical)
    } else {
      canonical?.remove()
      document.head.querySelector('meta[property="og:url"]')?.remove()
    }

    const robots = document.head.querySelector<HTMLMetaElement>('meta[name="robots"]')
    if (metadata.noindex) {
      setMeta('meta[name="robots"]', 'name', 'robots', 'noindex')
    } else if (robots?.content === 'noindex') {
      robots.remove()
    }
  }, [metadata.canonical, metadata.description, metadata.noindex, metadata.title])
}
