import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Without a boundary, any render-time exception unmounts the whole React tree
 * and leaves an empty window with no explanation — indistinguishable from the
 * app failing to start. This keeps the failure visible and recoverable.
 */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[study-os] render error:', error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="card" style={{ margin: 24 }}>
        <h1 className="page-title">Something went wrong on this page</h1>
        <p className="page-sub">
          The rest of the app is still running, and nothing you saved has been lost.
        </p>
        <pre
          style={{
            background: 'var(--panel-2)',
            padding: 12,
            borderRadius: 8,
            fontSize: '0.8rem',
            overflowX: 'auto',
            whiteSpace: 'pre-wrap',
          }}
        >
          {error.message}
        </pre>
        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
          <button className="btn" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
          <button
            className="btn secondary"
            onClick={() => {
              window.location.hash = '#/';
              this.setState({ error: null });
            }}
          >
            Back to Today
          </button>
        </div>
      </div>
    );
  }
}
