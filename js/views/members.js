import { act, briefOf, confirmBox, errText, field, h, icon, nameOf, toast } from '../ui.js';
import { buildCharacter } from '../character.js';
import { get, post, put } from '../api.js';
import { t } from '../i18n.js';
import { head } from './common.js';

export default async function members({ reload }) {
  const [list, all] = await Promise.all([get('/members'), get('/providers')]);
  const providers = all.filter((p) => p.kind === 'chat');
  const anyKey = providers.some((p) => p.hasKey && p.freeGeneration);
  return {
    title: t('nav.members'),
    el: [
      head(t('nav.members'), t('mb.sub'), anyKey && h('button.btn', { onclick: act(async () => { await post('/members/auto-assign'); toast(t('mb.auto.ok')); reload(); }) }, t('mb.auto'))),
      h('div.cards', list.map((m) => card(m, providers, reload))),
    ],
  };
}

function card(m, providers, reload) {
  const ar = h('input', { type: 'text', maxlength: 60, value: m.name_ar, dir: 'rtl' });
  const en = h('input', { type: 'text', maxlength: 60, value: m.name_en, dir: 'ltr' });
  const prov = h('select', { value: m.provider_id }, providers.map((p) => h('option', { value: p.id, disabled: !p.freeGeneration }, p.freeGeneration ? p.name : `${p.name} (${t('mb.nofree')})`)));
  const model = h('select.ltr');
  const persona = h('textarea', { maxlength: 1500, value: m.persona, placeholder: t('mb.persona.ph') });
  persona.style.minHeight = '84px';
  const on = h('input', { type: 'checkbox', checked: m.enabled });
  const chair = h('input', { type: 'checkbox', checked: m.is_chair });
  const hint = h('small', { hidden: true }, t('mb.nomodels'));
  const fill = () => {
    const p = providers.find((x) => x.id === prov.value);
    const ids = p.models.map((x) => x.id);
    // Before OpenRouter's price list has been read the current choice is still shown; the gateway checks it before use.
    const now = m.provider_id === prov.value ? m.model : p.model;
    if (!ids.includes(now) && now) ids.unshift(now);
    model.replaceChildren(...ids.map((x) => h('option', { value: x }, x)));
    model.value = now;
    hint.hidden = p.models.length > 0;
  };
  prov.addEventListener('change', fill); fill();
  const save = act(async () => {
    await put(`/members/${m.id}`, { name_ar: ar.value, name_en: en.value, provider_id: prov.value, model: model.value, persona: persona.value, enabled: on.checked, is_chair: chair.checked });
    toast(t('saved')); reload();
  });
  return h('form.panel', { class: `s-${m.role_key}`, onsubmit: save, novalidate: true },
    h('div.card-head', h('span.disc.char-disc', buildCharacter(m).wrap), h('div', h('h2.name', nameOf(m)))),
    h('p.state', { class: m.blocker ? 'warn' : 'ok' }, m.blocker ? errText(m.blocker) : t('mb.ready')),
    h('div.split', field(t('mb.name.ar'), ar), field(t('mb.name.en'), en)),
    h('div.split', field(t('mb.prov'), prov), h('div.field', field(t('mb.model'), model), hint)),
    field(t('mb.persona'), persona),
    h('div', h('label.checkbox', on, h('span', t('mb.on'))), h('label.checkbox', chair, h('span', t('mb.chair')))),
    h('div.row', h('button.btn.primary', { type: 'submit', 'aria-label': `${t('act.save')}: ${nameOf(m)}` }, t('act.save')),
      h('button.btn.quiet', { type: 'button', onclick: act(async () => { if (await confirmBox({ title: t('mb.reset.q'), body: t('mb.reset.b'), action: t('mb.reset') })) { await post(`/members/${m.id}/reset`); toast(t('saved')); reload(); } }) }, t('mb.reset'))));
}
