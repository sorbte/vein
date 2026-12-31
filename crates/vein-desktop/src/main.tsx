import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import OnboardingApp from "./components/Onboarding";
import { installOverlayScrollbars } from "./lib/overlayScrollbars";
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

const isOnboardingWindow =
  new URLSearchParams(window.location.search).get("window") === "onboarding";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isOnboardingWindow ? <OnboardingApp /> : <App />}
  </StrictMode>,
);

// Native scrollbars are hidden in app.css; this projects the global thin
// overlay scrollbars for every scrollable surface (idempotent on re-entry).
installOverlayScrollbars();
