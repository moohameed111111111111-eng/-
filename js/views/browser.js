// The council's browser as its own page (#/browser). The same widget is
// embedded as a collapsible panel inside Work (see js/views/chat.js), so
// browsing here and browsing next to a task share tabs/history/bookmarks.
import { t } from '../i18n.js';
import { head } from './common.js';
import { createBrowser } from '../browser-widget.js';

export default function browser({ go, query = {} }) {
  const w = createBrowser({ go, query });
  return {
    title: t('nav.browser'), kind: 'browser',
    el: [head(t('nav.browser'), t('br.sub')), ...w.el],
    ready: () => w.readyStart(),
  };
}
