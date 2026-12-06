import { createRoot } from 'react-dom/client';
import { App } from './pages/App';
import './styles/app.css';

const root = document.getElementById('root');
if (!root) throw new Error('TraceMate root element is missing.');

createRoot(root).render(<App />);
