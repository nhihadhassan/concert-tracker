import { useState, type ReactNode } from 'react'
import { Download, Flag, Lock, Trash2, Users } from 'lucide-react'

/** A saved recap photo or video with its actions as quiet icons underneath. */
export function RecapPhoto({ children, caption, url, id, isMine, audience, noun = 'photo', onDownload, onAudienceChange, onRemove, onReport }: {
  children: ReactNode
  caption: string
  url: string
  id: string
  isMine: boolean
  noun?: 'photo' | 'video'
  /** Used instead of `url` when the file has to be fetched first. */
  onDownload?: () => void
  audience: 'private' | 'friends'
  onAudienceChange?: (audience: 'private' | 'friends') => void
  onRemove: () => void
  onReport: () => void
}) {
  const [asking, setAsking] = useState(false)
  const shared = audience === 'friends'
  return (
    <>
      <div className="recap-photo-frame">{children}</div>
      {caption ? <p className="recap-photo-caption">{caption}</p> : null}
      {asking ? (
        <div className="recap-photo-actions">
          <button type="button" className="recap-photo-confirm" onClick={onRemove}>Remove</button>
          <button type="button" onClick={() => setAsking(false)}>Keep</button>
        </div>
      ) : (
        <div className="recap-photo-actions">
          {isMine && onAudienceChange ? (
            <button type="button" aria-pressed={shared} title={shared ? 'Make private' : 'Share with Friends'}
              aria-label="Share with Friends" onClick={() => onAudienceChange(shared ? 'private' : 'friends')}>
              {shared ? <Users size={17} aria-hidden="true" /> : <Lock size={17} aria-hidden="true" />}
              <span>{shared ? 'Friends' : 'Only me'}</span>
            </button>
          ) : null}
          <span className="recap-photo-tools">
            {url ? <a href={url} download={`encore-${id}.jpg`} aria-label={`Download ${noun}`} title="Download"><Download size={17} aria-hidden="true" /></a>
              : onDownload ? <button type="button" aria-label={`Download ${noun}`} title="Download" onClick={onDownload}><Download size={17} aria-hidden="true" /></button> : null}
            {isMine
              ? <button type="button" aria-label={`Remove ${noun}`} title="Remove" onClick={() => setAsking(true)}><Trash2 size={17} aria-hidden="true" /></button>
              : <button type="button" aria-label={`Report ${noun}`} title="Report" onClick={onReport}><Flag size={17} aria-hidden="true" /></button>}
          </span>
        </div>
      )}
    </>
  )
}
