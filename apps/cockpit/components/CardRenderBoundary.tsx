"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";

/**
 * One bad card must not take down the Approvals page (T####### object-IRAC
 * crashed the list via Next's route error UI). Isolate the throw site.
 */
export class CardRenderBoundary extends Component<
  { children: ReactNode; fallback?: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("CardRenderBoundary", error.message, info.componentStack);
  }

  render() {
    if (this.state.failed) {
      return (
        this.props.fallback ?? (
          <p className="error">This card could not render.</p>
        )
      );
    }
    return this.props.children;
  }
}
