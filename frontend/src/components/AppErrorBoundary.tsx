import { Component, type ErrorInfo, type ReactNode } from 'react'
import { RefreshCw } from 'lucide-react'
import { EncoreStatus } from './EncoreStatus'

interface AppErrorBoundaryProps {
  children: ReactNode
}

interface AppErrorBoundaryState {
  failed: boolean
}

export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = { failed: false }

  static getDerivedStateFromError(): AppErrorBoundaryState {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Encore view failed', error, info.componentStack)
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <EncoreStatus title="Encore hit a bad note"
        message="This view couldn’t load. Reload Encore to try again." alert>
        <button className="button button-primary" type="button" onClick={() => window.location.reload()}>
          <RefreshCw size={17} aria-hidden="true" />Reload Encore
        </button>
      </EncoreStatus>
    )
  }
}
