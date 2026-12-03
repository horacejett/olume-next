import { loadWords } from './locale.js';

const words = await loadWords();
document.getElementById('settings-message').textContent = words.desktopSettings;
