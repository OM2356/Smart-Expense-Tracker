import { setBackend } from '../js/ui.js';
import { createBackend } from './backend.js';

setBackend(createBackend(window.claude ?? { use: async () => null }));
await import('../js/main.js');
