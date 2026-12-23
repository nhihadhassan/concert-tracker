import { useBadges } from './data'

const colors = ['#ef7a55', '#e6b85c', '#7fc4b8', '#b69cf0', '#e98fb0', '#8fb4f0']

export function Avatar({ name }: { name: string }) {
  const code = Array.from(name).reduce((total, letter) => total + letter.charCodeAt(0), 0)
  return <span className="social-avatar" aria-hidden="true" style={{ background: colors[code % colors.length] }}>
    {Array.from(name.trim())[0]?.toLocaleUpperCase() ?? '?'}
  </span>
}

export function SocialTabs({ scope, current, chat }: { scope: string; current: 'friends' | 'messages'; chat: boolean }) {
  const badges = useBadges(scope)
  if (!chat) return null
  return <nav className="social-tabs" aria-label="Friends and messages">
    <a href="/?view=friends" aria-current={current === 'friends' ? 'page' : undefined}>Friends
      {badges.data?.requests ? <i className="social-count">{badges.data.requests}<span className="sr-only"> requests</span></i> : null}</a>
    <a href="/?view=messages" aria-current={current === 'messages' ? 'page' : undefined}>Messages
      {badges.data?.unread ? <i className="social-count">{badges.data.unread}<span className="sr-only"> unread</span></i> : null}</a>
  </nav>
}
