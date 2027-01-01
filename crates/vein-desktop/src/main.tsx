import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import OnboardingApp from "./components/Onboarding";
import { installOverlayScrollbars } from "./lib/overlayScrollbars";
import { initLocale, localeFromStorage } from "./i18n";
import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/pages.css";
import "./styles/states.css";
import "./styles/desktop.css";
import "./styles/updates.css";
import "./styles/onboarding.css";
import "./styles/secrets.css";
import "./styles/interaction-states.css";
import "./styles/rich-text.css";
import "./styles/popup-density.css";

const isOnboardingWindow =
  new URLSearchParams(window.location.search).get("window") === "onboarding";

// Runtime settings are the source of truth once bootstrap completes; this
// localStorage mirror keeps the launch screen and first-run onboarding in the
// last chosen language before any backend snapshot is available.
initLocale(localeFromStorage());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isOnboardingWindow ? <OnboardingApp /> : <App />}
  </StrictMode>,
);

// Native scrollbars are hidden in app.css; this projects the global thin
// overlay scrollbars for every scrollable surface (idempotent on re-entry).
installOverlayScrollbars();
