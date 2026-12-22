import { ALL_FORMATS, BlobSource, BufferTarget, CanvasSink, Conversion, ConversionCanceledError, Input, Mp4OutputFormat, Output, Quality } from 'mediabunny'
import { CLIP_QUALITIES, type ClipQuality } from './mediaUpload'

// Loaded only when someone picks a video, because the converter is large.
const unreadable = 'This browser cannot open this video. Try again on your phone, or update its software.'

const open = (file: File) => new Input({ source: new BlobSource(file), formats: ALL_FORMATS })

export type ClipDetails = { duration: number; strip: string; width: number; height: number; fps: number }
type Options = { start: number; quality: ClipQuality; seconds: number; signal: AbortSignal; onProgress: (portion: number) => void }

/** Reads the length, size and frame rate of a video, and a strip of `count` small frames to trim against. */
export async function readClip(file: File, count = 8): Promise<ClipDetails> {
  const input = open(file)
  try {
    const track = await input.getPrimaryVideoTrack().catch(() => null)
    if (!track || !await track.canDecode()) throw new Error(unreadable)
    const [duration, sourceWidth, sourceHeight, packets] = await Promise.all([
      input.computeDuration(), track.getDisplayWidth(), track.getDisplayHeight(), track.computePacketStats(120),
    ])
    const [width, height] = [90, 120]
    const strip = document.createElement('canvas')
    strip.width = width * count
    strip.height = height
    const context = strip.getContext('2d')
    const times = Array.from({ length: count }, (_, index) => duration * (index + 0.5) / count)
    let index = 0
    for await (const frame of new CanvasSink(track, { width, height, fit: 'cover' }).canvasesAtTimestamps(times)) {
      if (frame) context?.drawImage(frame.canvas, index * width, 0)
      index++
    }
    return {
      duration, strip: strip.toDataURL('image/jpeg', 0.7),
      width: sourceWidth, height: sourceHeight, fps: Math.round(packets.averagePacketRate),
    }
  } finally {
    input.dispose()
  }
}

/** Makes a 720p or 1080p MP4 at 30 frames a second that plays everywhere, without the location and camera details of the original. */
export async function convertClip(file: File, options: Options): Promise<Blob> {
  const input = open(file)
  try {
    return await convert(input, options)
  } finally {
    input.dispose()
  }
}

async function convert(input: Input, { start, seconds, quality, signal, onProgress }: Options): Promise<Blob> {
  const { edge, bitrate } = CLIP_QUALITIES[quality]
  const track = await input.getPrimaryVideoTrack()
  if (!track) throw new Error(unreadable)
  const [width, height, duration] = await Promise.all([track.getDisplayWidth(), track.getDisplayHeight(), input.computeDuration()])
  const ratio = Math.min(1, edge / Math.max(width, height))
  const even = (value: number) => Math.max(2, Math.round(value * ratio / 2) * 2)
  const target = new BufferTarget()
  const conversion = await Conversion.init({
    input,
    output: new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target }),
    tracks: 'primary',
    trim: { start, end: Math.min(duration, start + seconds) },
    video: {
      codec: 'avc', width: even(width), height: even(height), fit: 'fill', frameRate: 30,
      quality: new Quality({ bitrate }), keyFrameInterval: 2, allowTransformationMetadata: false, forceTranscode: true,
    },
    audio: { codec: 'aac' },
    // iPhones before iOS 26 cannot re-encode sound, but can keep it as it is.
    copy: { shiftTolerance: 0.05, boundaryPolicy: 'shrink', boundaryTolerance: 0.1 },
    tags: {},
    showWarnings: false,
  })
  const lost = conversion.discardedTracks.map(({ track: { type } }) => type)
  if (lost.includes('audio')) throw new Error('This browser cannot keep the sound of this video. Update your phone, or try another browser.')
  if (lost.includes('video') || !conversion.isValid) throw new Error('This browser cannot convert video. Update it, or try another browser.')
  conversion.onProgress = onProgress
  const cancel = () => void conversion.cancel()
  signal.addEventListener('abort', cancel)
  try {
    signal.throwIfAborted()
    await conversion.execute()
  } catch (reason) {
    if (signal.aborted || reason instanceof ConversionCanceledError) throw new DOMException('Cancelled', 'AbortError')
    throw new Error('This video could not be converted. Try another one.', { cause: reason })
  } finally {
    signal.removeEventListener('abort', cancel)
  }
  return new Blob([target.buffer!], { type: 'video/mp4' })
}
