import "altcha";
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";

/**
 * ALTCHA proof-of-work bot check (https://altcha.org — free, open source,
 * no third-party service). The browser solves a small challenge issued by
 * /api/altcha-challenge; the solution is verified server-side on submit.
 */

export interface AltchaHandle {
  /** Returns the solved payload, starting/finishing verification if needed. */
  getPayload: () => Promise<string | null>;
  /** Discards the current solution and fetches a fresh challenge. */
  reset: () => void;
}

const AltchaField = forwardRef<AltchaHandle>((_props, ref) => {
  const widgetRef = useRef<HTMLElement & AltchaWidgetMethods>(null);
  const payloadRef = useRef<string | null>(null);

  useEffect(() => {
    const el = widgetRef.current;
    if (!el) return;
    const onStateChange = (ev: Event) => {
      const { state, payload } = (ev as AltchaStateChangeEvent).detail;
      payloadRef.current = state === "verified" && payload ? payload : null;
    };
    el.addEventListener("statechange", onStateChange);
    return () => el.removeEventListener("statechange", onStateChange);
  }, []);

  useImperativeHandle(ref, () => ({
    getPayload: async () => {
      if (payloadRef.current) return payloadRef.current;
      const el = widgetRef.current;
      if (!el) return null;
      if (el.getState() !== "verifying") await el.verify();
      else {
        // Already solving — wait for it to finish.
        await new Promise<void>((resolve) => {
          const done = () => {
            if (el.getState() !== "verifying") {
              el.removeEventListener("statechange", done);
              resolve();
            }
          };
          el.addEventListener("statechange", done);
        });
      }
      return payloadRef.current;
    },
    reset: () => {
      payloadRef.current = null;
      widgetRef.current?.reset();
    },
  }));

  return (
    <altcha-widget
      ref={widgetRef}
      challengeurl="/api/altcha-challenge"
      auto="onload"
      hidelogo
      hidefooter
      style={{
        accentColor: "hsl(var(--accent))",
        "--altcha-border-radius": "0",
        "--altcha-color-base": "hsl(var(--card))",
        "--altcha-color-border": "hsl(var(--border))",
        "--altcha-color-text": "hsl(var(--muted-foreground))",
        "--altcha-color-border-focus": "hsl(var(--accent))",
        "--altcha-color-error-text": "hsl(var(--accent))",
        "--altcha-max-width": "100%",
      }}
    />
  );
});

AltchaField.displayName = "AltchaField";

export default AltchaField;
