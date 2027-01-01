import { toast } from '../ui.js';
import { integrationsSection } from '../integrations.js';
import { t } from '../i18n.js';
import { head } from './common.js';

// The Linked apps page (#/integrations): its own sidebar tab, with the
// connected / available apps and connection management that used to sit
// at the top of the API keys page. Same section, same OAuth flows —
// Dropbox and Google callbacks now land here (see the `next` defaults
// in core/dropbox-oauth.mjs / core/google-oauth.mjs).
export default async function integrations() {
  const oauthParams = new URLSearchParams(location.search);
  const dbxMark = oauthParams.get('dbx');
  const gogMark = oauthParams.get('gog'); // "<app>:connected|error" from the Google callback
  if (dbxMark) {
    toast(t(dbxMark === 'connected' ? 'dbx.connectedOk' : 'dbx.connError'), dbxMark !== 'connected');
  }
  if (gogMark) {
    const [appId, result] = gogMark.split(':');
    const appName = { drive: 'Google Drive', youtube: 'YouTube' }[appId] || 'Google';
    toast(result === 'connected' ? t('int.connectedOk', { app: appName }) : t('int.connError'), result !== 'connected');
  }
  if (dbxMark || gogMark) {
    history.replaceState(null, '', `${location.pathname}${location.hash}`);
  }
  return {
    title: t('int.title'),
    el: [
      head(t('int.title'), t('int.sub')),
      integrationsSection(),
    ],
  };
}
