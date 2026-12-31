import { clean, parseJson, displayText } from './util.js';

// One conversation: what the user wrote, what the chair answered, and the debates and work held in between.

// The first message is the task as the user wrote it.
export function openingText(task) {
  const ar = task.language === 'ar';
  const long = task.description.startsWith(task.title.replace(/…$/, '')) ? task.description : [task.title, task.description].filter(Boolean).join('\n\n');
  return [long, task.constraints && `${ar ? 'القيود' : 'Constraints'}: ${task.constraints}`, task.success && `${ar ? 'معيار النجاح' : 'Success criterion'}: ${task.success}`].filter(Boolean).join('\n\n');
}

// Messages in order, each debate or run right after the message that asked for it.
// Sessions from before 1.4.0 name no message, so their time decides.
export function timeline(db, task) {
  const messages = db.all('SELECT * FROM brief_messages WHERE task_id = ? ORDER BY created_at, rowid', [task.id])
    .map((m) => ({ type: m.author, ...m, content: displayText(m.content), plan: parseJson(m.plan), is_chair: !!m.is_chair, attachments: parseJson(m.attachments, []), browsed: parseJson(m.browsed, []) }));
  if (!messages.length) messages.push({ type: 'user', id: `opening_${task.id}`, author: 'user', content: openingText(task), plan: null, attachments: [], browsed: [], created_at: task.created_at });
  const after = messages.map(() => []);
  for (const run of db.all('SELECT id, number, kind, status, stage, rev, created_at, message_id, plan_message_id FROM meetings WHERE task_id = ? ORDER BY number', [task.id])) {
    let at = messages.findIndex((m) => m.id === (run.plan_message_id || run.message_id));
    if (at < 0) at = Math.max(0, messages.findLastIndex((m) => m.created_at <= run.created_at));
    after[at].push({ type: 'meeting', ...run });
  }
  return messages.flatMap((m, i) => [m, ...after[i]]);
}

const T = {
  ar: { decision: 'قرار المجلس', outcome: { unanimous: 'بالإجماع', majority: 'بالأغلبية', no_consensus: 'دون توافق' }, vote: { approve: 'موافق', reservations: 'موافق بتحفظ', reject: 'رافض' }, why: 'السبب', steps: 'الخطوات', risks: 'المخاطر', votes: 'التصويت', open: 'اعتراضات لم تُحسم', sources: 'المصادر', result: 'نتيجة العمل التي سلّمها المجلس' },
  en: { decision: 'Council decision', outcome: { unanimous: 'unanimous', majority: 'by majority', no_consensus: 'no consensus' }, vote: { approve: 'approves', reservations: 'approves with reservations', reject: 'rejects' }, why: 'Why', steps: 'Steps', risks: 'Risks', votes: 'Votes', open: 'Unsettled objections', sources: 'Sources', result: 'Result of the work the council delivered' },
};
// Source numbers belong to one session. Outside it they would point nowhere, so the addresses are listed instead.
const unnumbered = (s) => String(s || '').replace(/\s*[[(（【]\s*S\d+(?:\s*[,،;؛]\s*S\d+)*\s*[\])）】]/g, '');

// What a finished session concluded, as text the next reply can build on. Null while there is nothing to report.
export function outcome(db, run, lang) {
  const t = T[lang];
  const list = (title, rows) => (rows.length ? `${title}:\n${rows.map((x) => `- ${x}`).join('\n')}` : '');
  const sources = db.all('SELECT title, url FROM sources WHERE meeting_id = ? ORDER BY number LIMIT 6', [run.id]).map((s) => `${s.title.slice(0, 100)} ${s.url}`.trim());
  if (run.kind === 'work') {
    const r = db.get(`SELECT content, data FROM work_replies WHERE meeting_id = ? AND kind = 'result' AND status = 'ok' ORDER BY created_at DESC, rowid DESC LIMIT 1`, [run.id]);
    return r ? unnumbered([`${t.result}: ${parseJson(r.data)?.title || ''}`, r.content, list(t.sources, sources)].filter(Boolean).join('\n')) : null;
  }
  const d = db.get('SELECT * FROM decisions WHERE meeting_id = ? AND is_final = 1', [run.id]);
  if (!d) return null;
  const members = db.all('SELECT * FROM meeting_members WHERE meeting_id = ?', [run.id]);
  const name = (id) => { const m = members.find((x) => x.member_id === id); return (lang === 'ar' ? m?.name_ar : m?.name_en) || ''; };
  return unnumbered([
    `${t.decision} (${t.outcome[d.outcome] || ''}): ${d.title}`, d.summary, d.rationale && `${t.why}: ${d.rationale}`,
    list(t.steps, parseJson(d.actions, []).map((a) => [a.what, a.when, a.measure].filter(Boolean).join(' · '))),
    list(t.risks, parseJson(d.risks, []).map((r) => [r.risk, r.mitigation].filter(Boolean).join(': '))),
    list(t.votes, db.all('SELECT * FROM votes WHERE decision_id = ?', [d.id]).map((v) => `${name(v.member_id)} ${t.vote[v.vote]}${v.reason ? `: ${v.reason}` : ''}`)),
    list(t.open, db.all(`SELECT title, body, from_member_id FROM objections WHERE meeting_id = ? AND status = 'unresolved' ORDER BY number`, [run.id]).map((o) => `${name(o.from_member_id)}: ${o.title}. ${o.body}`)),
    list(t.sources, sources),
  ].filter(Boolean).join('\n'));
}

// The conversation as a model reads it: { author: 'user' | 'chair' | 'council', content }.
export function transcript(db, task, lang, { before = null, results = true } = {}) {
  const out = [];
  for (const x of timeline(db, task)) {
    if (before && x.id === before) break;
    if (x.type !== 'meeting') {
      // File contents are already embedded in the message text by chair.record()
      out.push({ author: x.author, content: x.content, plan: x.plan, name: x.role_key === 'ai' ? x.name_en : null });
      continue;
    }
    if (x.kind === 'work' && !results) continue;
    const text = outcome(db, x, lang);
    if (text) out.push({ author: 'council', content: text });
  }
  return out;
}

// A question asked later in a conversation is debated on its own words, with what came before as background.
export function debatedTask(db, task, meeting) {
  if (meeting.kind !== 'council' || !meeting.message_id) return task;
  const m = db.get('SELECT * FROM brief_messages WHERE id = ?', [meeting.message_id]);
  const first = db.get('SELECT id FROM brief_messages WHERE task_id = ? ORDER BY created_at, rowid LIMIT 1', [task.id]);
  if (!m || first.id === m.id) return task;
  const ar = task.language === 'ar';
  const who = { user: ar ? 'صاحب المهمة' : 'Task owner', chair: ar ? 'رئيس المجلس' : 'Council chair', council: ar ? 'المجلس' : 'The council' };
  const earlier = transcript(db, task, task.language, { before: m.id }).slice(-6).map((x) => `${x.name || who[x.author]}: ${x.content.slice(0, 2500)}`).join('\n\n');
  const { title, description } = titled(m.content);
  return { ...task, title, description: [description, `${ar ? 'ما سبق في المحادثة' : 'Earlier in the conversation'}:\n${earlier}`].filter(Boolean).join('\n\n') };
}

// Long text keeps its first line as the title and goes in full to the details.
export function titled(text) {
  const s = clean(text, 8000);
  const first = s.split('\n')[0].trim();
  if (s.length <= 160 && !s.includes('\n')) return { title: s, description: '' };
  return { title: first.length > 160 ? `${first.slice(0, 157).trim()}…` : first, description: s };
}
