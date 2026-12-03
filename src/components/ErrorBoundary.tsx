import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    let displayMsg = error.message;
    try {
      const parsed = JSON.parse(error.message) as { error?: string; operationType?: string; path?: string };
      if (parsed && parsed.error) {
        displayMsg = `Database ${parsed.operationType || 'operation'} issue (${parsed.path || 'record'}): ${parsed.error}`;
      }
    } catch {
      // Plain error message
    }
    return { hasError: true, message: displayMsg };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center p-6 bg-[#faf8f4] dark:bg-[#0d1619]">
          <div className="max-w-lg w-full rounded-2xl border border-red-200 dark:border-red-900/60 bg-white dark:bg-[#142226] p-8 shadow-sm space-y-5">
            <div className="flex items-center gap-3 text-red-600 dark:text-red-400">
              <AlertTriangle className="w-7 h-7 shrink-0" />
              <h2 className="text-xl font-bold font-display">Something went wrong</h2>
            </div>
            <p className="text-base text-slate-700 dark:text-slate-300 leading-relaxed">
              {this.state.message || 'An unexpected error occurred while syncing your care records.'}
            </p>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, message: '' });
                window.location.reload();
              }}
              className="min-h-[48px] px-6 rounded-xl bg-[#0f6b73] text-white font-semibold inline-flex items-center gap-2 hover:bg-[#0c565d] transition-colors"
            >
              <RefreshCw className="w-5 h-5" />
              Reload Application
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
