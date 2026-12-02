import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App.tsx";
import { useListStore } from "./store/useListStore.ts";

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Root element not found");

const root = createRoot(rootElement);

root.render(<output>Loading tasks...</output>);

function renderApp() {
  root.render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}

try {
  await useListStore.persist.rehydrate();
  renderApp();
} catch (error: unknown) {
  console.error("Could not rehydrate list store", error);
  root.render(
    <p role="alert">Could not load tasks. Please reload the page.</p>
  );
}
