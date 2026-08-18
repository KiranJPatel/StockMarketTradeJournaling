import { syncOfflineQueue } from "./reconnect-sync";

/**
 * Registers the service worker and wires the browser's native 'online'
 * event to replay the offline queue — deliberately NOT the Background
 * Sync API (`registration.sync.register(...)`), which has inconsistent
 * browser support (notably absent in Safari as of this writing) and
 * would leave iOS users' queued trades stuck until they happened to
 * reopen the app. The 'online' event is universally supported and fires
 * exactly when it's actually useful to try.
 */
export function registerServiceWorkerAndOfflineSync(): void {
  if (typeof window === "undefined") return;

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch((error) => {
      console.error("Service worker registration failed", error);
    });
  }

  window.addEventListener("online", () => {
    void syncOfflineQueue();
  });

  // Also attempt a sync on load — covers the case where trades were
  // queued in a previous session and the app is reopened already online
  // (no 'online' EVENT fires in that case, since the browser was never
  // observed going offline-then-online within this page's lifetime).
  if (navigator.onLine) {
    void syncOfflineQueue();
  }
}
