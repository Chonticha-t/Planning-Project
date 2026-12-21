import React from "react";
import { AlertTriangle, RefreshCw, RotateCcw } from "lucide-react";

interface ErrorBoundaryProps {
  children: React.ReactNode;
  /** Changing this value (e.g. route pathname) automatically clears a previous error. */
  resetKey?: string;
  fallbackTitle?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
}

const isChunkLoadError = (error: Error): boolean => {
  const text = `${error.name} ${error.message}`;
  return (
    text.includes("Failed to fetch dynamically imported module") ||
    text.includes("Importing a module script failed") ||
    text.includes("ChunkLoadError") ||
    text.includes("Loading chunk")
  );
};

class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error("Unhandled UI error:", error, info.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  handleRetry = () => {
    this.setState({ error: null });
  };

  handleReload = () => {
    window.location.reload();
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    const chunkError = isChunkLoadError(error);
    const title =
      this.props.fallbackTitle ||
      (chunkError ? "A newer version of this page is available" : "Something went wrong on this page");
    const description = chunkError
      ? "This page could not load an updated script file. Reloading will fetch the latest version."
      : "An unexpected error occurred while rendering. You can try again or reload the page.";

    return (
      <div
        role="alert"
        className="flex min-h-[320px] w-full items-center justify-center p-6"
      >
        <div className="w-full max-w-md rounded-2xl border border-base-300 bg-base-100 p-6 shadow-sm">
          <div className="flex items-start gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-error/10 text-error">
              <AlertTriangle size={20} />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-bold text-base-content">{title}</h2>
              <p className="mt-1 text-sm text-base-content/70">{description}</p>
              {error.message && !chunkError && (
                <p className="mt-2 truncate rounded-lg bg-base-200/70 px-2.5 py-1.5 font-mono text-xs text-base-content/65">
                  {error.message}
                </p>
              )}
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={this.handleReload}
                  className="btn btn-sm btn-primary gap-1.5 rounded-lg"
                >
                  <RefreshCw size={14} />
                  Reload page
                </button>
                {!chunkError && (
                  <button
                    type="button"
                    onClick={this.handleRetry}
                    className="btn btn-sm btn-ghost gap-1.5 rounded-lg"
                  >
                    <RotateCcw size={14} />
                    Try again
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;
