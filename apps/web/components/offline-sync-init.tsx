"use client";

import { useEffect } from "react";
import { registerServiceWorkerAndOfflineSync } from "@/lib/offline/register-sw";

/** Mounted once in the root layout. Renders nothing — purely a
 * side-effect trigger, kept separate from AuthProvider since offline
 * sync isn't an auth concern (the service worker registers regardless
 * of login state; syncOfflineQueue's own trades.list/trades.create
 * calls will simply fail harmlessly if there's no valid session, same
 * as any other unauthenticated API call). */
export function OfflineSyncInit() {
  useEffect(() => {
    registerServiceWorkerAndOfflineSync();
  }, []);

  return null;
}
