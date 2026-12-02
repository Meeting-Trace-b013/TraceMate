import { createRoot } from 'react-dom/client';
import { HomePage } from './pages/HomePage';
import './styles/app.css';

const root = document.getElementById('root');
if (!root) throw new Error('TraceMate root element is missing.');

createRoot(root).render(<HomePage />);
