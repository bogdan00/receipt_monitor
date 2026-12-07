import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { applyThemeToDocument } from './storage/prefs';
import './styles/global.css';
import App from './App';

// Apply saved theme synchronously BEFORE first React paint (zero FOUC)
applyThemeToDocument();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    const swUrl = `${import.meta.env.BASE_URL}sw.js`;
    void navigator.serviceWorker.register(swUrl).catch(() => {
      // Service worker registration is best-effort
    });
  });
}
