import { useState } from 'react'
import { Heart, MessageCircle, Share2, Trash2 } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { encoreKey, jsonWrite, previewRequest } from './api'

interface Comment {
  id: string
  body: string
  display_name: string
  created_at: string
  can_delete: boolean
}

interface Post {
  id: string
  like_count?: number
  comment_count?: number
  liked?: boolean
}

/** Like, comment and share for one Activity post. Each can earn Aura. */
export function PostReactions({ post, scope, title, startOpen = false }: {
  post: Post
  scope: string
  title: string
  startOpen?: boolean
}) {
  const client = useQueryClient()
  const [open, setOpen] = useState(startOpen)
  const [draft, setDraft] = useState('')
  const [copied, setCopied] = useState(false)
  const path = `/activity/${post.id}`
  const refresh = () => client.invalidateQueries({ queryKey: encoreKey(scope) })
  const comments = useQuery({
    queryKey: [...encoreKey(scope), 'comments', post.id],
    queryFn: ({ signal }) => previewRequest<Comment[]>(scope, `${path}/comments`, { signal }),
    enabled: open,
  })
  const like = useMutation({
    mutationFn: (liked: boolean) => previewRequest(scope, `${path}/like?liked=${liked}`, { method: 'PUT' }),
    onSuccess: refresh,
  })
  const send = useMutation({
    mutationFn: () => previewRequest(scope, `${path}/comments`, jsonWrite('POST', { body: draft })),
    onSuccess: () => { setDraft(''); return refresh() },
  })
  const remove = useMutation({
    mutationFn: (id: string) => previewRequest(scope, `/comments/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  })
  const share = useMutation({
    mutationFn: async () => {
      const url = `${location.origin}/?view=activity&post=${encodeURIComponent(post.id)}`
      if (navigator.share) {
        try {
          await navigator.share({ title, url })
        } catch (error) {
          if ((error as Error).name === 'AbortError') return
          throw error
        }
      } else {
        await navigator.clipboard.writeText(url)
        setCopied(true)
      }
      await previewRequest(scope, `${path}/share`, { method: 'PUT' })
      await refresh()
    },
  })
  const error = like.error || send.error || remove.error || share.error || comments.error

  return (
    <div className="encore-reactions">
      <div className="encore-reaction-bar">
        <button type="button" aria-pressed={Boolean(post.liked)} aria-label={`Like ${title}`}
          disabled={like.isPending} onClick={() => like.mutate(!post.liked)}>
          <Heart size={18} aria-hidden="true" />
          <span>{post.like_count || ''}</span>
        </button>
        <button type="button" aria-expanded={open} aria-label={`Comments on ${title}`} onClick={() => setOpen(!open)}>
          <MessageCircle size={18} aria-hidden="true" />
          <span>{post.comment_count || ''}</span>
        </button>
        <button type="button" aria-label={`Share ${title}`} disabled={share.isPending} onClick={() => share.mutate()}>
          <Share2 size={18} aria-hidden="true" />
        </button>
        {copied ? <small role="status">Link copied</small> : null}
      </div>
      {open ? (
        <div className="encore-comments">
          {comments.data?.length ? (
            <ul>
              {comments.data.map((comment) => (
                <li key={comment.id}>
                  <p><strong>{comment.display_name}</strong> {comment.body}</p>
                  {comment.can_delete ? (
                    <button type="button" aria-label={`Delete comment by ${comment.display_name}`}
                      disabled={remove.isPending} onClick={() => remove.mutate(comment.id)}>
                      <Trash2 size={15} aria-hidden="true" />
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          <form onSubmit={(event) => { event.preventDefault(); if (draft.trim()) send.mutate() }}>
            <input aria-label={`Comment on ${title}`} placeholder="Add a comment" maxLength={500}
              value={draft} onChange={(event) => setDraft(event.target.value)} />
            <button type="submit" disabled={!draft.trim() || send.isPending}>Post</button>
          </form>
        </div>
      ) : null}
      {error ? <p role="alert">{error.message}</p> : null}
    </div>
  )
}
