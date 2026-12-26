import { MessageCircle, SendHorizontal, X } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { apiRequest } from '../lib/api'
import './HelpChat.css'

type Turn = { role: 'user' | 'assistant'; content: string }
type Tab = 'ask' | 'feedback' | 'inbox'
type Note = { id: string; kind: string; message: string; page: string; created_at: string; display_name: string }

// Used when the assistant is not switched on, so the chat still answers the common questions.
const TOPICS = [
  { question: 'How do I add a show?', words: ['add', 'new', 'log'], answer: 'Use “Add concert” at the top. For a record, open Albums and choose “Find album”.' },
  { question: 'How are ratings worked out?', words: ['rating', 'score', 'weigh'], answer: 'Enjoyment counts for half. Stage, setlist and seat count for one sixth each. Missing parts are left out.' },
  { question: 'Who can see my library?', words: ['see', 'private', 'privacy', 'share', 'friend'], answer: 'Friends see the shows you went to and your ratings and reviews of them. You can switch either off in Profile preferences.' },
  { question: 'How do I export or close my account?', words: ['export', 'download', 'delete', 'close'], answer: 'Open your Profile settings to download your data or request closure.' },
]

function builtIn(question: string) {
  const text = question.toLowerCase()
  return TOPICS.find((topic) => topic.words.some((word) => new RegExp(`\\b${word}`).test(text)))?.answer
    ?? 'I don’t have an answer for that yet. Send it from the Feedback tab and you’ll reach a person.'
}

const failure = (reason: unknown) => reason instanceof Error ? reason.message : 'That did not go through.'

export function HelpChat() {
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<Tab>('ask')
  const [service, setService] = useState({ ai: false, inbox: false })
  const [log, setLog] = useState<Turn[]>([])
  const [question, setQuestion] = useState('')
  const [pending, setPending] = useState('')
  const [kind, setKind] = useState('idea')
  const [message, setMessage] = useState('')
  const [notes, setNotes] = useState<Note[] | null>(null)
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const launcher = useRef<HTMLButtonElement>(null)
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null)
  const thread = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    let active = true
    apiRequest<{ ai: boolean; inbox: boolean }>('/v1/help')
      .then((value) => { if (active) setService(value) })
      .catch(() => undefined)
    return () => { active = false }
  }, [open])

  useEffect(() => { if (open) field.current?.focus() }, [open, tab])
  useEffect(() => { thread.current?.scrollTo({ top: thread.current.scrollHeight }) }, [log, pending, open, tab])

  const close = () => {
    setOpen(false)
    launcher.current?.focus()
  }

  const choose = (next: Tab) => {
    setTab(next)
    setStatus('')
    if (next === 'inbox') {
      apiRequest<Note[]>('/v1/help/feedback').then(setNotes).catch((reason) => setStatus(failure(reason)))
    }
  }

  const ask = async (text: string) => {
    const content = text.trim()
    if (!content || busy) return
    const asked: Turn = { role: 'user', content }
    setStatus('')
    setQuestion('')
    if (!service.ai) {
      setLog((turns) => [...turns, asked, { role: 'assistant', content: builtIn(content) }])
      return
    }
    setBusy(true)
    setPending(content)
    try {
      const { answer } = await apiRequest<{ answer: string }>('/v1/help/ask', {
        method: 'POST',
        // An odd slice of alternating turns always starts with a question.
        body: JSON.stringify({ messages: [...log, asked].slice(-11) }),
      })
      setLog((turns) => [...turns, asked, { role: 'assistant', content: answer.slice(0, 4000) }])
    } catch (reason) {
      setQuestion(content)
      setStatus(failure(reason))
    } finally {
      setPending('')
      setBusy(false)
    }
  }

  const send = async (event: FormEvent) => {
    event.preventDefault()
    if (!message.trim() || busy) return
    setBusy(true)
    setStatus('')
    try {
      await apiRequest('/v1/help/feedback', {
        method: 'POST',
        body: JSON.stringify({ kind, message: message.trim(), page: window.location.search.slice(0, 120) }),
      })
      setMessage('')
      setStatus('Sent. Thank you.')
    } catch (reason) {
      setStatus(failure(reason))
    } finally {
      setBusy(false)
    }
  }

  const tabs: [Tab, string][] = [['ask', 'Ask'], ['feedback', 'Feedback']]
  if (service.inbox) tabs.push(['inbox', 'Inbox'])

  return (
    <div className="help-chat" onKeyDown={(event) => { if (event.key === 'Escape' && open) close() }}>
      {open ? (
        <section className="help-chat-panel" id="help-chat-panel" role="dialog" aria-label="Help and feedback">
          <header>
            <div role="group" aria-label="Help sections">
              {tabs.map(([id, label]) => <button key={id} type="button" aria-pressed={tab === id} onClick={() => choose(id)}>{label}</button>)}
            </div>
            <button type="button" aria-label="Close help" onClick={close}><X size={18} aria-hidden="true" /></button>
          </header>
          {tab === 'ask' ? <>
            <div className="help-chat-thread" ref={thread} role="log" aria-live="polite">
              {log.length === 0 && !pending ? <div className="help-chat-topics">
                <p>What can I help with?</p>
                {TOPICS.map((topic) => <button key={topic.question} type="button" onClick={() => void ask(topic.question)}>{topic.question}</button>)}
              </div> : null}
              {log.map((turn, index) => <p key={index} className={`help-chat-${turn.role}`}>{turn.content}</p>)}
              {pending ? <><p className="help-chat-user">{pending}</p><p className="help-chat-assistant">Thinking…</p></> : null}
            </div>
            <form className="help-chat-ask" onSubmit={(event) => { event.preventDefault(); void ask(question) }}>
              <input ref={field} aria-label="Your question" placeholder="Ask a question" maxLength={500} value={question} onChange={(event) => setQuestion(event.target.value)} />
              <button type="submit" aria-label="Send question" disabled={busy || !question.trim()}><SendHorizontal size={18} aria-hidden="true" /></button>
            </form>
            {service.ai ? <small>Google AI can be wrong. Don’t share personal details. <a href="/privacy.html">Privacy</a></small> : null}
          </> : tab === 'feedback' ? <form className="help-chat-feedback" onSubmit={(event) => void send(event)}>
            <label>Type<select value={kind} onChange={(event) => setKind(event.target.value)}>
              <option value="idea">Idea</option>
              <option value="problem">Problem</option>
              <option value="other">Something else</option>
            </select></label>
            <label>Your feedback<textarea ref={field} rows={5} maxLength={1000} required value={message} onChange={(event) => setMessage(event.target.value)} /></label>
            <button type="submit" disabled={busy || !message.trim()}>Send feedback</button>
          </form> : <div className="help-chat-thread">
            {notes?.length === 0 ? <p>No feedback yet.</p> : null}
            {notes?.map((note) => <article key={note.id}>
              <strong>{note.display_name} · {note.kind}</strong>
              <p>{note.message}</p>
              <time dateTime={note.created_at}>{new Date(note.created_at).toLocaleDateString()}</time>
            </article>)}
          </div>}
          {status ? <p className="help-chat-status" role="status">{status}</p> : null}
        </section>
      ) : null}
      <button ref={launcher} className="help-chat-launcher" type="button" aria-label="Help and feedback" aria-expanded={open} aria-controls="help-chat-panel" onClick={() => setOpen(!open)}>
        <MessageCircle size={20} aria-hidden="true" />
      </button>
    </div>
  )
}
