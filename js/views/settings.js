import { act, confirmBox, field, h, icon, link, saveText, toast } from '../ui.js';
import { get, post, put, setToken } from '../api.js';
import { t } from '../i18n.js';
import { head } from './common.js';

function importButton() {
  const inp = h('input', { type: 'file', accept: 'application/json,.json', hidden: true });
  inp.addEventListener('change', act(async () => {
    const file = inp.files?.[0]; if (!file) return;
    const ok = await confirmBox({ title: t('import.confirm.title'), body: t('import.confirm.body'), action: t('import.confirm.action'), danger: true });
    if (!ok) { inp.value = ''; return; }
    try {
      const json = JSON.parse(await file.text());
      const r = await post('/import', json);
      toast(t('import.done', { n: r.rows }));
      setTimeout(() => location.reload(), 800);
    } catch { toast(t('import.error'), true); }
    inp.value = '';
  }));
  return h('button.btn', { onclick: () => inp.click() }, icon('upload'), t('se.import'));
}

export async function settings({ boot, applySettings, refreshSide }) {
  const s = boot.settings;
  const opt = (v, x) => h('option', { value: v }, x);
  const pick = (key, options) => { const e = h('select', { value: String(s[key]), onchange: act(async () => applySettings(await put('/settings', { [key]: e.value }))) }, options); return e; };
  return {
    title: t('nav.settings'),
    el: [head(t('nav.settings')), h('section.panel', { style: { maxWidth: '640px' } },
      field(t('se.lang'), pick('language', [opt('ar', 'العربية'), opt('en', 'English')])),
      field(t('se.theme'), pick('theme', ['dark', 'light', 'system'].map((x) => opt(x, t(`se.${x}`)))))),
    h('section', { style: { display: 'grid', gap: '10px', justifyItems: 'start' } },
      h('button.btn', { onclick: act(async () => saveText('ai-council-export.json', JSON.stringify(await get('/export'), null, 1), 'application/json')) }, icon('download'), t('se.export')),
      h('p.muted.small', t('se.export.h')),
      importButton(),
      h('p.muted.small', t('se.import.h'))),
    h('p.muted', t(boot.platform === 'web' ? 'se.about.web' : 'se.about', { v: boot.version }))],
  };
}

export function login(done) {
  const code = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 12, dir: 'ltr', autofocus: true });
  return h('main.login', h('form.panel', { onsubmit: act(async () => { const r = await post('/login', { code: code.value }); setToken(r.token); done(); }) },
    h('h1', 'AI Council'), h('p.muted', t('lo.sub')), field(t('lo.title'), code), h('button.btn.primary', { type: 'submit' }, t('lo.go'))));
}
export const nf = () => ({ title: 'AI Council', el: [head(t('nf')), h('p', link('#/', t('chat.new')))] });
