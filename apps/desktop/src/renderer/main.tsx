import { createRoot } from 'react-dom/client';
// Global styles load first so feature styles can build on them.
import './styles/tokens.css';
import './styles/app.css';
import './styles/primitives.css';
import { App } from './pages/App';

const root = document.getElementById('root');
if (!root) throw new Error('TraceMate root element is missing.');

const renderer = createRoot(root);
if (import.meta.env.DEV && import.meta.env.VITE_TRACEMATE_SHOWCASE === '1') {
  void import('./showcase/DesignSystemShowcase').then(
    ({ DesignSystemShowcase }) => {
      renderer.render(<DesignSystemShowcase />);
    },
  );
} else {
  renderer.render(<App />);
}
