import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { DISPLAY_WINDOW_TITLE } from './lib/displayBrand';
import './tokens.css';
import './styles/themes/denim.css';
import './styles/themes/quartz.css';
import './styles/themes/onyx.css';
import './styles/themes/sber.css';
import './styles/themes/telegram.css';
import './styles/menu.css';
import './styles/bubbles.css';
import './styles/wallpaper-palettes.css';
import './styles/attachments.css';
import './styles/bot.css';
import './styles/message-ident.css';
import './styles.css';
import './styles/zones.css';
import './components/nav/rowLayout.css';
import './styles/topbar-profile.css';
import './styles/settings-modal.css';
import './styles/agent-chat.css';
import { initFirstFrameTheme } from './theme';
import './styles/bubble-density.css';
import './components/nav/rowMeta.css';

initFirstFrameTheme();
document.title = DISPLAY_WINDOW_TITLE;

const container = document.getElementById('root');
if (!container) throw new Error('Не найден корневой контейнер #root');

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
