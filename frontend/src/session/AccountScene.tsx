import { Fragment, type ReactNode } from 'react'
import { ShowScene, Ticket } from '../components/show/ShowScene'
import './account.css'

/** The signed-out screen: the venue, a ticket, and the form beside them. */
export function AccountScene({ invite, children }: { invite: boolean; children: ReactNode }) {
  return (
    <ShowScene>
      <main className="encore-account-screen" aria-label="Sign in to Encore">
        <div className="encore-account-intro">
          <a className="encore-account-wordmark" href="/" aria-label="Encore">
            <img src="/favicon.svg" width="56" height="56" alt="" />
            <span>ENCORE<span>.</span></span>
          </a>
          <p>
            {(invite ? 'Your seat is saved' : 'Your concert and album journal').split(' ').map((word, index) => (
              <Fragment key={index}><span style={{ animationDelay: `${0.35 + index * 0.11}s` }}>{word}</span>{' '}</Fragment>
            ))}
          </p>
          <Ticket line={invite ? 'You’re invited' : 'Welcome back'} name={invite ? 'Guest' : 'Encore'} />
        </div>
        <div className="encore-account-form">{children}</div>
      </main>
    </ShowScene>
  )
}
