import { concertRatingScale, type ConcertRatingScale } from './concertRating'

export interface ShowShareCardData {
  artist: string
  date: string
  rating: number
  ratingScale?: ConcertRatingScale
  image: string | null
  scope: 'personal' | 'shared'
}

const width = 1080
const height = 1920

const wrapText = (context: CanvasRenderingContext2D, text: string, maxWidth: number) => {
  const lines: string[] = []
  let line = ''
  for (const word of text.trim().split(/\s+/)) {
    const candidate = line ? `${line} ${word}` : word
    if (line && context.measureText(candidate).width > maxWidth) {
      lines.push(line)
      line = word
    } else {
      line = candidate
    }
  }
  if (line) lines.push(line)
  return lines
}

const loadArtwork = async (source: string | null) => {
  if (!source) return null
  const image = new Image()
  image.crossOrigin = 'anonymous'
  image.src = source
  try {
    await image.decode()
    return image
  } catch {
    return null
  }
}

const drawArtwork = async (
  context: CanvasRenderingContext2D,
  source: string | null,
  { x, y, size } = { x: 170, y: 320, size: 740 },
) => {
  const image = await loadArtwork(source)
  const centerX = x + size / 2
  const centerY = y + size / 2
  if (image) {
    const crop = Math.min(image.naturalWidth, image.naturalHeight)
    const sx = (image.naturalWidth - crop) / 2
    const sy = (image.naturalHeight - crop) / 2
    context.drawImage(image, sx, sy, crop, crop, x, y, size, size)
  } else {
    const glow = context.createRadialGradient(centerX, centerY, 20, centerX, centerY, size * 0.65)
    glow.addColorStop(0, '#ffb58f44')
    glow.addColorStop(1, '#ffb58f00')
    context.fillStyle = glow
    context.fillRect(x, y, size, size)
    context.strokeStyle = '#ffcfac66'
    context.lineWidth = 3
    for (const radius of [175, 220, 265]) {
      context.beginPath()
      context.arc(centerX, centerY, radius, 0, Math.PI * 2)
      context.stroke()
    }
    context.fillStyle = '#f5eee7'
    context.textAlign = 'center'
    context.font = '900 210px "Stage Condensed", "Arial Narrow", sans-serif'
    context.fillText('E', centerX, centerY + 75)
    context.textAlign = 'left'
  }
  context.strokeStyle = '#ffffff38'
  context.lineWidth = 2
  context.strokeRect(x, y, size, size)
}

export async function createShowShareCard(data: ShowShareCardData): Promise<Blob> {
  await document.fonts?.ready
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('This browser cannot create share images.')

  const background = context.createLinearGradient(0, 0, width, height)
  background.addColorStop(0, '#100c10')
  background.addColorStop(0.55, '#0b0a0e')
  background.addColorStop(1, '#1c1215')
  context.fillStyle = background
  context.fillRect(0, 0, width, height)

  const glow = context.createRadialGradient(840, 300, 0, 840, 300, 680)
  glow.addColorStop(0, '#9b503522')
  glow.addColorStop(1, '#9b503500')
  context.fillStyle = glow
  context.fillRect(0, 0, width, 1080)

  context.strokeStyle = '#ffffff29'
  context.lineWidth = 2
  context.strokeRect(48, 48, width - 96, height - 96)

  context.fillStyle = '#f5eee7'
  context.font = '900 48px "Stage Condensed", "Arial Narrow", sans-serif'
  context.fillText('ENCORE.', 88, 138)
  context.fillStyle = '#ffb58f'
  context.font = '600 21px "DM Mono", monospace'
  context.textAlign = 'right'
  context.fillText(data.scope === 'personal' ? 'MY LIVE RATING' : 'LIVE RATING', width - 88, 132)
  context.textAlign = 'left'

  context.strokeStyle = '#ffffff29'
  context.beginPath()
  context.moveTo(88, 184)
  context.lineTo(width - 88, 184)
  context.stroke()

  await drawArtwork(context, data.image)

  context.strokeStyle = '#ffffff29'
  context.beginPath()
  context.moveTo(88, 1150)
  context.lineTo(width - 88, 1150)
  context.stroke()

  const artist = data.artist.toLocaleUpperCase()
  let artistFontSize = 112
  let artistLines: string[] = []
  do {
    context.font = `900 ${artistFontSize}px "Stage Condensed", "Arial Narrow", sans-serif`
    artistLines = wrapText(context, artist, width - 176)
    if (artistLines.length > 2) artistFontSize -= 8
  } while (artistLines.length > 2 && artistFontSize > 64)
  context.fillStyle = '#f5eee7'
  artistLines.slice(0, 3).forEach((line, index) => context.fillText(line, 88, 1290 + index * (artistFontSize + 8)))

  const date = new Intl.DateTimeFormat('en-CA', { month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(`${data.date}T12:00:00`))
  const detailsY = artistLines.length > 2 ? 1550 : artistLines.length > 1 ? 1480 : 1400
  context.fillStyle = '#b2a3b1'
  context.font = '600 28px "DM Mono", monospace'
  context.fillText(date.toUpperCase(), 88, detailsY)

  context.fillStyle = '#ffcfac'
  context.font = '900 310px "Stage Condensed", "Arial Narrow", sans-serif'
  const rating = concertRatingScale(data.ratingScale ?? 100)
  const formattedRating = rating.format(data.rating)
  context.fillText(formattedRating, 76, 1740)
  const scoreWidth = context.measureText(formattedRating).width
  context.fillStyle = '#f5eee7'
  context.font = '700 44px "DM Mono", monospace'
  context.fillText(rating.suffix, 95 + scoreWidth, 1730)

  context.strokeStyle = '#ffffff29'
  context.beginPath()
  context.moveTo(88, 1800)
  context.lineTo(width - 88, 1800)
  context.stroke()
  context.fillStyle = '#b2a3b1'
  context.font = '500 20px "DM Mono", monospace'
  context.fillText('A NIGHT FROM YOUR LIVE ARCHIVE', 88, 1850)

  return encodePng(canvas)
}

const encodePng = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('The share image could not be created.')), 'image/png')
  })

interface ConcertReviewCardData extends Omit<ShowShareCardData, 'scope' | 'rating'> {
  rating: number | null
  venue: string
  reviewLine: string
}

export async function createConcertReviewCard(data: ConcertReviewCardData): Promise<Blob> {
  await document.fonts?.load('900 100px "Stage Condensed"').catch(() => undefined)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('This browser cannot create share images.')

  const stage = context.createLinearGradient(0, 0, width, height)
  stage.addColorStop(0, '#311924')
  stage.addColorStop(0.43, '#0d1019')
  stage.addColorStop(1, '#1c1017')
  context.fillStyle = stage
  context.fillRect(0, 0, width, height)

  const light = context.createRadialGradient(900, 450, 40, 900, 450, 900)
  light.addColorStop(0, '#a54c3a')
  light.addColorStop(1, '#a54c3a00')
  context.fillStyle = light
  context.fillRect(0, 0, width, height)

  context.fillStyle = '#0c0b10'
  context.strokeStyle = '#775763'
  context.lineWidth = 2
  context.beginPath()
  context.roundRect(86, 225, 908, 1462, 22)
  context.fill()
  context.stroke()

  const left = 112
  const right = 968
  const usable = right - left
  context.fillStyle = '#ff936e'
  context.font = '900 62px "Stage Condensed", sans-serif'
  context.fillText('ENCORE', left, 303)
  context.fillStyle = '#e1c0c7'
  context.font = '600 24px monospace'
  context.textAlign = 'right'
  context.fillText('CONCERT REVIEW', right, 300)
  context.textAlign = 'left'

  await drawArtwork(context, data.image, { x: left, y: 332, size: usable })

  const artist = data.artist.toLocaleUpperCase()
  let size = 108
  context.font = `900 ${size}px "Stage Condensed", sans-serif`
  while (size > 64 && context.measureText(artist).width > usable) {
    size -= 4
    context.font = `900 ${size}px "Stage Condensed", sans-serif`
  }
  context.fillStyle = '#f5eee7'
  context.fillText(artist, left, 1307, usable)

  const date = new Intl.DateTimeFormat('en-CA', { month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(`${data.date}T12:00:00`))
  const place = data.venue.split(' (')[0].trim()
  const placeWidth = data.rating === null ? usable : 474
  context.fillStyle = '#f5eee7'
  context.font = '700 36px sans-serif'
  if (place) context.fillText(place, left, 1390, placeWidth)
  context.fillStyle = '#cbb9c3'
  context.font = '500 24px monospace'
  context.fillText(date, left, place ? 1430 : 1390, placeWidth)

  if (data.rating !== null) {
    const score = concertRatingScale(data.ratingScale ?? 100)
    context.fillStyle = '#ffad87'
    context.textAlign = 'right'
    context.font = '900 104px "Stage Condensed", sans-serif'
    context.fillText(score.format(data.rating), right - 70, 1432, 260)
    context.font = '700 24px sans-serif'
    context.fillText(score.suffix, right, 1429, 67)
    context.textAlign = 'left'
  }

  context.strokeStyle = '#60424b'
  context.beginPath()
  context.setLineDash([10, 8])
  context.moveTo(86, 1482)
  context.lineTo(994, 1482)
  context.stroke()
  context.setLineDash([])

  const quote = data.reviewLine.trim()
  if (quote) {
    context.fillStyle = '#f5eee7'
    context.font = 'italic 34px sans-serif'
    const lines = wrapText(context, `“${quote}”`, usable).slice(0, 3)
    lines.forEach((line, index) => context.fillText(line, left, 1538 + index * 44, usable))
  }

  context.fillStyle = '#dbb9c3'
  context.font = '500 21px monospace'
  context.fillText('ENCORE.NHIHADHASSAN.CA', left, 1654)
  return encodePng(canvas)
}
