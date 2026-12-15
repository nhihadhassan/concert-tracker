const APPLE_ARTWORK_SIZE = /\/(\d+)x(\d+)bb\.(?:jpe?g|png|webp)$/i

const isAppleArtworkHost = (hostname: string) => hostname === 'mzstatic.com' || hostname.endsWith('.mzstatic.com')

export const resizeArtwork = (source: string, size: number) => {
  if (!source) return source
  try {
    const url = new URL(source)
    if (!isAppleArtworkHost(url.hostname) || !APPLE_ARTWORK_SIZE.test(url.pathname)) return source
    url.pathname = url.pathname.replace(APPLE_ARTWORK_SIZE, `/${size}x${size}bb.webp`)
    return url.toString()
  } catch {
    return source
  }
}

export const artworkSrcSet = (source: string, sizes: number[]) => {
  const candidates = sizes.map((size) => {
    const resized = resizeArtwork(source, size)
    return resized === source ? null : `${resized} ${size}w`
  }).filter((candidate): candidate is string => Boolean(candidate))
  return candidates.length ? candidates.join(', ') : undefined
}

const ticketmasterFeaturedVariants = [
  [640, 'RETINA_PORTRAIT_16_9'],
  [1024, 'TABLET_LANDSCAPE_16_9'],
  [2048, 'TABLET_LANDSCAPE_LARGE_16_9'],
] as const

export const featuredArtworkSrcSet = (source: string) => {
  let url: URL
  try {
    url = new URL(source)
  } catch {
    return undefined
  }
  if (url.origin === 'https://s1.ticketm.net') {
    const match = /^(\/dam\/[ac]\/[a-f0-9]+\/[a-f0-9-]+(?:_\d+)?_)(SOURCE|RETINA_PORTRAIT_16_9|TABLET_LANDSCAPE(?:_LARGE)?_16_9)(?:\.jpg)?$/i.exec(url.pathname)
    if (match) {
      return ticketmasterFeaturedVariants.map(([width, variant]) => {
        url.pathname = `${match[1]}${variant}.jpg`
        return `${url.href} ${width}w`
      }).join(', ')
    }
  }
  return artworkSrcSet(source, [480, 640, 960])
}
