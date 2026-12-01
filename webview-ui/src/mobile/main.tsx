import '../index.css';
import './mobile.css';

import { createRoot } from 'react-dom/client';

import { initPwa } from '../pwa.js';
import { Mobile } from './Mobile.js';

initPwa('mobile-sw.js');
createRoot(document.getElementById('root')!).render(<Mobile />);
