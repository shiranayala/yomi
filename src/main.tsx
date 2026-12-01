import { createRoot } from 'react-dom/client';
import App from './App';

createRoot(document.getElementById('root')!).render(<App />);

// iOS only applies :active (button press feedback) when a touch listener exists
document.addEventListener('touchstart', () => {}, { passive: true });

if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;

  // A newer version was fetched in the background (its files are already cached).
  // Switch only in the first moments after launch, before the user starts using
  // the app; otherwise it simply loads on the next launch.
  let touched = false;
  const markTouched = () => { touched = true; };
  window.addEventListener('pointerdown', markTouched, { once: true, capture: true });
  window.addEventListener('keydown', markTouched, { once: true, capture: true });
  navigator.serviceWorker.addEventListener('message', e => {
    if (e.data?.type === 'yomi-new-version' && !touched && performance.now() < 6000) {
      window.location.reload();
    }
  });

  navigator.serviceWorker.register('/sw.js').then(reg => {
    reg.update();

    reg.addEventListener('updatefound', () => {
      const newSW = reg.installing;
      if (!newSW) return;
      newSW.addEventListener('statechange', () => {
        if (newSW.state === 'activated' && hadController) {
          window.location.reload();
        }
      });
    });
  });
}
