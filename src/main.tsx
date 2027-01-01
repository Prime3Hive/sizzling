import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";
import { initSentry } from "./lib/sentry";
import { registerServiceWorker } from "./lib/registerServiceWorker";

initSentry();

// A tab left open across a deploy asks for a chunk the new build no longer
// has. Vite reports that here: reload once to pick up the new build. The
// timestamp stops a loop if the chunk is really missing.
window.addEventListener("vite:preloadError", (event) => {
  const KEY = "preload-reload-at";
  const last = Number(sessionStorage.getItem(KEY) || 0);
  if (Date.now() - last < 60_000) return;
  sessionStorage.setItem(KEY, String(Date.now()));
  event.preventDefault();
  window.location.reload();
});
registerServiceWorker();

createRoot(document.getElementById("root")!).render(<App />);
