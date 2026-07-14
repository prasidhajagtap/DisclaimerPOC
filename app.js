import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const { SUPABASE_URL, SUPABASE_ANON_KEY } = window.APP_CONFIG;
const db = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// Is this the APK or the website? Used to label who did what.
const SURFACE = window.Capacitor ? 'Android app' : 'Web';

const FIELDS = [
  { key: 'full_name',               label: 'Full name',        type: 'text',  full: true  },
  { key: 'dob',                     label: 'Date of birth',    type: 'date',  full: false },
  { key: 'phone',                   label: 'Phone',            type: 'tel',   full: false },
  { key: 'personal_email',          label: 'Personal email',   type: 'email', full: true  },
  { key: 'address',                 label: 'Address',          type: 'text',  full: true  },
  { key: 'emergency_contact_name',  label: 'Emergency contact',type: 'text',  full: false },
  { key: 'emergency_contact_phone', label: 'Emergency phone',  type: 'tel',   full: false }
];

const HR_FIELDS = [
  ['employee_code', 'Employee code'],
  ['department',    'Department'],
  ['designation',   'Designation'],
  ['date_of_join',  'Date of joining'],
  ['pf_uan_masked', 'PF UAN'],
  ['ctc_band',      'CTC band']
];

const PURPOSES = [
  { key: 'insurance_broker', title: 'Share with our insurance broker',
    desc: 'So they can quote for your group cover.' },
  { key: 'background_check', title: 'Share with a background-check vendor',
    desc: 'Only if a client contract asks for it.' },
  { key: 'marketing_photos', title: 'Use my photo in company marketing',
    desc: 'Website, brochures, social media.' }
];

const $ = id => document.getElementById(id);
let user = null, profile = null, gate = null, channel = null;

// ---------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, 3200);
}

function fmt(v) {
  if (v === null || v === undefined || v === '') return null;
  return String(v);
}

function ledger(el, rows) {
  el.innerHTML = rows.map(([label, value]) => `
    <div class="row">
      <dt>${label}</dt>
      <dd class="${value ? '' : 'empty'}">${value ? escape(value) : 'not filled in'}</dd>
    </div>`).join('');
}

function escape(s) {
  return String(s).replace(/[&<>"']/g, c =>
    ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}

// ---------------------------------------------------------------
// auth
// ---------------------------------------------------------------
$('signin').onclick = async () => {
  const { error } = await db.auth.signInWithPassword({
    email: $('email').value.trim(), password: $('password').value
  });
  if (error) $('auth-msg').textContent = error.message;
};

$('signup').onclick = async () => {
  const { error } = await db.auth.signUp({
    email: $('email').value.trim(), password: $('password').value
  });
  $('auth-msg').className = error ? 'msg' : 'msg ok';
  $('auth-msg').textContent = error ? error.message : 'Account created. Signing you in…';
};

$('signout').onclick = () => db.auth.signOut();

db.auth.onAuthStateChange((_e, session) => {
  user = session?.user ?? null;
  if (user) start(); else stop();
});

// ---------------------------------------------------------------
// session start / stop
// ---------------------------------------------------------------
async function start() {
  $('auth').hidden = true;
  $('bar').hidden = false;
  $('surface-tag').textContent = SURFACE;

  await loadNotice();
  await refresh();
  subscribe();
}

function stop() {
  if (channel) { db.removeChannel(channel); channel = null; }
  $('auth').hidden = false;
  $('bar').hidden = true;
  $('app').hidden = true;
  ['gate-notice','gate-declare','gate-edit'].forEach(id => $(id).hidden = true);
}

// ---------------------------------------------------------------
// realtime — this is what makes web and app talk to each other
// ---------------------------------------------------------------
function subscribe() {
  channel = db.channel('gate:' + user.id)
    .on('postgres_changes',
        { event: '*', schema: 'public', table: 'gate_state', filter: `user_id=eq.${user.id}` },
        async () => { await refresh(); toast('Updated on your other device.'); })
    .on('postgres_changes',
        { event: '*', schema: 'public', table: 'profiles', filter: `id=eq.${user.id}` },
        () => refresh())
    .subscribe(status => {
      const on = status === 'SUBSCRIBED';
      $('live').classList.toggle('on', on);
      $('live-text').textContent = on ? 'live' : 'connecting';
    });
}

// ---------------------------------------------------------------
// load + render
// ---------------------------------------------------------------
async function loadNotice() {
  const { data } = await db.from('notices').select('*').order('version', { ascending: false }).limit(1);
  const n = data?.[0];
  if (!n) return;
  $('notice-title').textContent = n.title;
  $('notice-body').textContent = n.body;
}

async function refresh() {
  const [p, g] = await Promise.all([
    db.from('profiles').select('*').eq('id', user.id).single(),
    db.from('gate_state').select('*').eq('user_id', user.id).single()
  ]);
  profile = p.data;
  gate = g.data;
  if (!profile || !gate) return;

  render();
}

function render() {
  const notice   = $('gate-notice');
  const declare  = $('gate-declare');
  const editOpen = !$('gate-edit').hidden;

  // Gate step 1: notice not acknowledged
  if (!gate.notice_ok) {
    notice.hidden = false; declare.hidden = true; $('app').hidden = true;
    return;
  }
  notice.hidden = true;

  // Gate step 2: profile incomplete OR declaration stale
  if (!gate.can_enter) {
    if (!editOpen) {
      declare.hidden = false;
      $('app').hidden = true;
      $('declare-version').textContent = profile.data_version;
      $('incomplete-warn').hidden = gate.profile_complete;
      $('declare-yes').disabled = !gate.profile_complete;
      ledger($('declare-ledger'), FIELDS.map(f => [f.label, fmt(profile[f.key])]));
    }
    return;
  }

  // Gate open
  declare.hidden = true;
  $('app').hidden = false;
  renderApp();
}

async function renderApp() {
  ledger($('my-ledger'), FIELDS.map(f => [f.label, fmt(profile[f.key])]));

  // This query returns rows ONLY because can_enter() is true in the RLS policy.
  const { data: hr } = await db.from('hr_records').select('*').eq('user_id', user.id).single();
  ledger($('hr-ledger'), hr
    ? HR_FIELDS.map(([k, l]) => [l, fmt(hr[k])])
    : [['Locked', null]]);

  renderConsents();
  renderTrail();
}

// ---------------------------------------------------------------
// gate: notice
// ---------------------------------------------------------------
$('notice-check').onchange = e => { $('notice-continue').disabled = !e.target.checked; };

$('notice-continue').onclick = async () => {
  $('notice-continue').disabled = true;
  const { data: n } = await db.from('notices').select('version').order('version', { ascending: false }).limit(1);
  await db.from('notice_acks').insert({
    user_id: user.id, notice_version: n[0].version, device: SURFACE
  });
  await refresh();
};

// ---------------------------------------------------------------
// gate: declaration
// ---------------------------------------------------------------
$('declare-yes').onclick = async () => {
  $('declare-yes').disabled = true;
  await db.from('declarations').insert({
    user_id: user.id,
    data_version: profile.data_version,
    declared_accurate: true,
    device: SURFACE
  });
  await refresh();
};

$('declare-no').onclick = () => openEdit();
$('open-edit').onclick  = () => openEdit();

// ---------------------------------------------------------------
// pop-up 2: the update form
// ---------------------------------------------------------------
function openEdit() {
  $('edit-form').innerHTML = FIELDS.map(f => `
    <label class="field ${f.full ? 'full' : ''}">
      <span>${f.label}</span>
      <input id="in-${f.key}" type="${f.type}" value="${escape(profile[f.key] ?? '')}" />
    </label>`).join('');
  $('edit-msg').textContent = '';
  $('gate-edit').hidden = false;
  $('gate-declare').hidden = true;
}

$('edit-cancel').onclick = () => { $('gate-edit').hidden = true; render(); };

$('edit-save').onclick = async () => {
  const patch = {};
  FIELDS.forEach(f => {
    const v = $('in-' + f.key).value.trim();
    patch[f.key] = v === '' ? null : v;
  });

  const { error } = await db.from('profiles').update(patch).eq('id', user.id);
  if (error) { $('edit-msg').textContent = error.message; return; }

  $('gate-edit').hidden = true;
  await refresh();          // data_version went up -> old declaration is now stale
  toast('Saved. Sign it off again.');
};

// ---------------------------------------------------------------
// optional consents (append-only; latest row per purpose wins)
// ---------------------------------------------------------------
async function renderConsents() {
  const { data } = await db.from('optional_consents')
    .select('*').eq('user_id', user.id).order('acted_at', { ascending: false });

  const latest = {};
  (data ?? []).forEach(r => { if (!latest[r.purpose]) latest[r.purpose] = r.action; });

  $('consents').innerHTML = PURPOSES.map(p => `
    <div class="consent">
      <div class="consent-txt">
        <strong>${p.title}</strong>
        <span>${p.desc}</span>
      </div>
      <button class="switch ${latest[p.key] === 'granted' ? 'on' : ''}"
              data-p="${p.key}" data-on="${latest[p.key] === 'granted'}"
              role="switch" aria-checked="${latest[p.key] === 'granted'}"
              aria-label="${p.title}"><i></i></button>
    </div>`).join('');

  $('consents').querySelectorAll('.switch').forEach(btn => {
    btn.onclick = async () => {
      const on = btn.dataset.on === 'true';
      await db.from('optional_consents').insert({
        user_id: user.id,
        purpose: btn.dataset.p,
        action: on ? 'withdrawn' : 'granted',
        device: SURFACE
      });
      toast(on ? 'Switched off. Nothing deleted — the withdrawal is logged.' : 'Switched on.');
      renderConsents();
      renderTrail();
    };
  });
}

// ---------------------------------------------------------------
// audit trail
// ---------------------------------------------------------------
async function renderTrail() {
  const [acks, decls, cons, changes] = await Promise.all([
    db.from('notice_acks').select('*').eq('user_id', user.id),
    db.from('declarations').select('*').eq('user_id', user.id),
    db.from('optional_consents').select('*').eq('user_id', user.id),
    db.from('change_log').select('*').eq('user_id', user.id)
  ]);

  const events = [
    ...(acks.data ?? []).map(r => ({
      at: r.acknowledged_at,
      text: `Read notice v${r.notice_version}`, dev: r.device })),
    ...(decls.data ?? []).map(r => ({
      at: r.declared_at,
      text: `Declared record v${r.data_version} correct`, dev: r.device })),
    ...(cons.data ?? []).map(r => ({
      at: r.acted_at,
      text: `${r.action === 'granted' ? 'Allowed' : 'Withdrew'} — ${r.purpose.replace(/_/g,' ')}`,
      dev: r.device })),
    ...(changes.data ?? []).map(r => ({
      at: r.changed_at,
      text: `Changed ${r.field.replace(/_/g,' ')}: ${r.old_value ?? 'blank'} → ${r.new_value ?? 'blank'}`,
      dev: null }))
  ].sort((a, b) => new Date(b.at) - new Date(a.at));

  $('trail').innerHTML = events.length
    ? events.map(e => `
        <li><b>${escape(e.text)}</b>
          <time>${new Date(e.at).toLocaleString()}${e.dev ? ' · ' + escape(e.dev) : ''}</time>
        </li>`).join('')
    : '<li class="none">Nothing yet.</li>';
}
