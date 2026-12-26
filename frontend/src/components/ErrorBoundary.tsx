import { Component, type ErrorInfo, type ReactNode } from "react";

const RELOADED_KEY = "zodo-reloaded-for-new-version";
/** A second failure this soon after a reload is not an old-version problem. */
const RELOAD_AGAIN_MS = 60_000;

/** A page file that no longer exists on the server: a new version was released while this tab was open. */
export function isOldVersionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /dynamically imported module|importing a module script failed|unable to preload css|loading (css )?chunk/i.test(message);
}

/** Reloads once to pick up the new version. Returns false when that was already tried just now. */
function reloadForNewVersion(): boolean {
  try {
    const last = Number(window.sessionStorage.getItem(RELOADED_KEY)) || 0;
    if (Date.now() - last < RELOAD_AGAIN_MS) return false;
    window.sessionStorage.setItem(RELOADED_KEY, String(Date.now()));
  } catch {
    return false; // Without storage we cannot tell a loop from a first try, so show the message instead.
  }
  window.location.reload();
  return true;
}

interface Props {
  children: ReactNode;
  /** The error is cleared when this changes, so moving to another page always works. */
  resetKey?: string;
  /** "page" keeps the menu around it; "app" fills the window;
   *  "silent" just drops an optional extra that failed. */
  scope?: "page" | "app" | "silent";
}

interface State {
  error: unknown;
  failed: boolean;
  reloading: boolean;
}

/** Keeps one broken screen from taking down the whole app. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, failed: false, reloading: false };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error, failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("Screen crashed:", error, info.componentStack);
    if (this.props.scope !== "silent" && isOldVersionError(error) && reloadForNewVersion()) this.setState({ reloading: true });
  }

  componentDidUpdate(previous: Props) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) this.retry();
  }

  retry = () => {
    // A page file that failed to load stays failed in this tab, so only a reload can help.
    if (isOldVersionError(this.state.error)) {
      window.location.reload();
      return;
    }
    this.setState({ error: null, failed: false, reloading: false });
  };

  render() {
    if (!this.state.failed) return this.props.children;
    if (this.state.reloading || this.props.scope === "silent") return null;
    const wholeApp = this.props.scope === "app";
    return (
      <div className={`flex items-center justify-center p-6 ${wholeApp ? "min-h-screen bg-background" : "min-h-[320px]"}`}>
        <div role="alert" className="w-full max-w-md rounded-card border border-border bg-card p-8 text-center">
          <h1 className="text-lg font-semibold text-foreground">This page ran into a problem</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Your saved work is safe. Try again, or go back to the dashboard.
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <button
              type="button"
              onClick={this.retry}
              className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition active:scale-[0.97]"
            >
              Try again
            </button>
            <a
              href="/dashboard"
              className="rounded-md border border-border px-4 py-2 text-sm font-medium text-foreground transition active:scale-[0.97]"
            >
              Go to dashboard
            </a>
          </div>
        </div>
      </div>
    );
  }
}
