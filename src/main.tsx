import './polyfills';
import { Component, StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App';
import './ui/styles.css';

/** Last-resort screen: a crash in one coin screen must show an error, never a black panel. */
class Safe extends Component<{ children: ReactNode }, { err: string | null }> {
  state = { err: null as string | null };
  static getDerivedStateFromError(e: unknown) {
    return { err: String((e as Error)?.message ?? e) };
  }
  render() {
    if (!this.state.err) return this.props.children;
    return (
      <div className="screen">
        <main className="content">
          <h2>Something went wrong</h2>
          <p className="small muted center">{this.state.err}</p>
          <button className="primary" onClick={() => location.reload()}>
            Reload
          </button>
        </main>
      </div>
    );
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Safe>
      <App />
    </Safe>
  </StrictMode>,
);
