import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";
import { initSentry } from "./lib/sentry";
import { registerServiceWorker } from "./lib/registerServiceWorker";

initSentry();
registerServiceWorker();

createRoot(document.getElementById("root")!).render(<App />);
