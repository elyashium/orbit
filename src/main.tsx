import { Component, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import "./orbit.css";
import "./kit.css";
import "./workspace.css";
import "./controls.css";

/** A rendering bug shows a message and a way back, instead of a blank page. Work is saved server-side. */
class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="placeholder">
        <h3>Something on this screen broke.</h3>
        <p>Your campaigns and assets are saved. Reload to continue.</p>
        <pre className="mono small">{this.state.error.message}</pre>
        <button className="btn primary" onClick={() => location.reload()}>Reload</button>
      </div>
    );
  }
}

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
