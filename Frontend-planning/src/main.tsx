import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import toast from "react-hot-toast";
import "./styles/index.css";
import App from "./App.tsx";
import { registerSW } from "virtual:pwa-register";

// Recover once if a lazy route chunk 404s after a new deployment.
const PRELOAD_RELOAD_KEY = "planning_vite_preload_reloaded";
window.addEventListener("vite:preloadError", (event) => {
  event.preventDefault();
  try {
    if (sessionStorage.getItem(PRELOAD_RELOAD_KEY) === window.location.href) {
      return;
    }
    sessionStorage.setItem(PRELOAD_RELOAD_KEY, window.location.href);
  } catch {
    // Ignore storage errors in restricted contexts and still reload once.
  }
  window.location.reload();
});

const updateSW = registerSW({
  onNeedRefresh() {
    toast(
      (t) => (
        <div className="flex items-center gap-3 text-sm">
          <span>A new version is available.</span>
          <button
            type="button"
            className="btn btn-xs btn-primary"
            onClick={() => {
              toast.dismiss(t.id);
              void updateSW(true);
            }}
          >
            Reload
          </button>
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            onClick={() => toast.dismiss(t.id)}
          >
            Later
          </button>
        </div>
      ),
      { id: "pwa-need-refresh", duration: Infinity }
    );
  },
  onOfflineReady() {
    // Ready for offline caching.
  },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
