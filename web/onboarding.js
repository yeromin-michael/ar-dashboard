/* Company setup form. Builds a company profile (see ar/profile.py) and downloads it as a file.
   Nothing is sent anywhere and nothing is stored in the browser: no fetch, no cookies, no localStorage. */
(function () {
  'use strict';
  const S = window.PROFILE_SCHEMA, O = window.Onboarding;
  const $ = id => document.getElementById(id);
  const form = $('ob-form');
  if (!S || !O) {
    form.innerHTML = '<div class="ob-card"><p>The form could not load its settings (profile-schema.js). Open it from the dashboard site, or run <code>python build.py</code> and open <code>dist/onboarding.html</code>.</p></div>';
    return;
  }
  const D = S.defaults;
  const clone = v => JSON.parse(JSON.stringify(v));
  const META = ['_filled_by', '_role', '_filled_on', '_notes'];

  const COMMON_CURRENCIES = ['USD', 'EUR', 'GBP', 'ILS', 'CAD', 'AUD', 'CHF', 'JPY'];
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const REVENUE_TYPE = {
    over_time: ['Earned over time', 'Subscriptions, support, a licence for a term, data access'],
    point_in_time: ['Earned at a point in time', 'A device delivered, a one-off service or setup fee, a credit'],
  };
  const BILLING = {
    upfront: 'Billed upfront for the whole term', monthly: 'Monthly', quarterly: 'Quarterly', annual: 'Annually',
    usage: 'By usage (metered)', milestone: 'By milestone', one_off: 'One-off',
  };
  const MODULE = {
    revenue_recognition: ['Revenue Rec page', 'Recognized revenue by customer and month, split over time / point in time'],
    dunning: ['Dunning page', 'Overdue accounts and ready-to-send reminder drafts'],
    whats_next: ['Up Next page', 'A prioritized list of collection actions for the team'],
    usage_billing: ['Usage on customer pages', 'Metered usage batches, if you bill by usage'],
    serials: ['Device serials on customer pages', 'Serial numbers of devices sold to each customer'],
  };
  const SYSTEMS = ['QuickBooks Online', 'Xero', 'NetSuite', 'SAP Business One', 'Priority', 'Microsoft Dynamics', 'Sage', 'Excel / Google Sheets'];

  let P, meta, dirty = false;
  let showAll = false;              // after a download attempt or an opened file: show every problem
  const touched = new Set();         // fields the client has edited

  /* ---------- small DOM helpers ---------- */
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k in el && k !== 'list') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid.nodeType ? kid : String(kid));
    return el;
  }
  let uid = 0;
  const nid = () => 'f' + (++uid);

  // A question: label, control, help text, and a slot for its error. path = the profile field it sets.
  function q(label, control, help, path, optional) {
    const id = control.id || (control.id = nid());
    if (path) { control.dataset.path = path; control.dataset.label = label; }
    return h('div', { class: 'q' },
      h('label', { htmlFor: id }, label, optional ? h('span', { class: 'optional' }, ' (optional)') : null),
      control,
      help ? h('span', { class: 'help' }, help) : null,
      path ? h('span', { class: 'err', hidden: true, 'data-err-for': path }) : null);
  }
  function group(label, control, help, path) {     // radio / checkbox groups
    if (path) { control.dataset.path = path; control.dataset.label = label; }
    return h('div', { class: 'q', role: 'group', 'aria-label': label },
      h('div', { class: 'label' }, label), control,
      help ? h('span', { class: 'help' }, help) : null,
      path ? h('span', { class: 'err', hidden: true, 'data-err-for': path }) : null);
  }
  const text = (value, on, attrs) => h('input', { type: 'text', value: value == null ? '' : value, oninput: e => { on(e.target.value); changed(); }, ...attrs });
  const number = (value, on, attrs) => h('input', { type: 'number', value: value == null ? '' : value, inputMode: 'numeric',
    oninput: e => { on(e.target.value === '' ? null : Number(e.target.value)); changed(); }, ...attrs });
  function select(options, value, on) {
    return h('select', { onchange: e => { on(e.target.value); changed(); } },
      options.map(([v, label]) => h('option', { value: v, selected: v === value }, label)));
  }
  function radios(name, options, value, on) {
    return h('div', { class: 'choices' }, options.map(([v, label, sub]) => h('label', { class: 'choice' },
      h('input', { type: 'radio', name, value: v, checked: v === value, onchange: () => { on(v); changed(); } }),
      h('span', {}, label, sub ? h('small', {}, sub) : null))));
  }
  const numList = s => String(s).split(/[\s,;]+/).filter(Boolean).map(x => /^\d+$/.test(x) ? Number(x) : NaN);
  const listText = a => (a || []).join(', ');
  function card(n, title, why, ...body) {
    return h('section', { class: 'ob-card', id: 'sec-' + n, 'data-title': title },
      h('h2', {}, h('span', { class: 'n' }, String(n).padStart(2, '0')), title), why ? h('p', { class: 'why' }, why) : null, body);
  }

  /* ---------- sections ---------- */
  function secCompany() {
    const co = P.company;
    return card(1, 'Your company', 'Used for the dashboard title and for questions about your financial year.',
      q('Company name', text(co.name, v => { co.name = v; }, { placeholder: 'e.g. Acme Ltd' }), 'Shown at the top of the dashboard.', 'company.name'),
      q('Financial year starts in', select(MONTHS.map((m, i) => [String(i + 1), m]), String(co.fiscal_year_start_month), v => { co.fiscal_year_start_month = Number(v); }),
        null, 'company.fiscal_year_start_month'));
  }

  function secCurrencies() {
    const wrap = h('div');
    const paint = () => {
      const others = P.currencies.filter(c => !COMMON_CURRENCIES.includes(c));
      const box = h('div', { class: 'choices inline' }, COMMON_CURRENCIES.map(c => h('label', { class: 'choice' },
        h('input', { type: 'checkbox', checked: P.currencies.includes(c), onchange: e => {
          P.currencies = e.target.checked ? [...P.currencies, c] : P.currencies.filter(x => x !== c);
          if (!P.currencies.includes(P.company.reporting_currency) && P.currencies.length) P.company.reporting_currency = P.currencies.includes('USD') ? 'USD' : P.currencies[0];
          changed(); paint(); repaint('entities');
        } }), c)));
      const other = text(listText(others), v => {
        const typed = v.toUpperCase().split(/[\s,;]+/).filter(Boolean);
        P.currencies = [...P.currencies.filter(c => COMMON_CURRENCIES.includes(c)), ...typed];
      }, { placeholder: 'e.g. SEK, PLN', onchange: () => { paint(); repaint('entities'); } });
      const rep = select(P.currencies.map(c => [c, c]), P.company.reporting_currency, v => { P.company.reporting_currency = v; });
      wrap.replaceChildren(
        group('Currencies you invoice in', box, 'Tick every currency that appears on an invoice. Balances are shown per currency and never added together without conversion.', 'currencies'),
        q('Other currencies', other, '3-letter codes, separated by commas.', null, true),
        q('Reporting currency', rep, 'The currency for company-wide totals. The dashboard reports in USD for now; if yours is different, choose it and we will discuss.', 'company.reporting_currency'));
      validateNow();
    };
    paint();
    return card(2, 'Currencies', null, wrap);
  }

  const lists = {};
  function repaint(name) { if (lists[name]) lists[name](); }

  function secEntities() {
    const rows = h('div', { class: 'rows' });
    const paint = () => {
      rows.replaceChildren(...P.entities.map((e, i) => h('div', { class: 'row' },
        q('Code in your export', text(e.code, v => { e.code = v; }, { placeholder: 'e.g. Inc' }), 'Exactly as it appears in the entity or company column.', `entities[${i}].code`),
        q('Legal name', text(e.name, v => { e.name = v; }, { placeholder: 'e.g. Acme Inc.' }), null, null, true),
        q('Main currency', select(P.currencies.map(c => [c, c]).concat(P.currencies.includes(e.currency) ? [] : [[e.currency || '', e.currency || '-']]), e.currency, v => { e.currency = v; }), null, `entities[${i}].currency`),
        h('div', { class: 'row-end' }, h('button', { type: 'button', class: 'btn small danger', onclick: () => { P.entities.splice(i, 1); changed(); paint(); } }, 'Remove')))));
      validateNow();
    };
    lists.entities = paint;
    paint();
    return card(3, 'Legal entities', 'If you invoice from more than one legal entity (for example a US Inc and a local Ltd), list each one. With a single entity, leave this empty.',
      rows, h('button', { type: 'button', class: 'btn', onclick: () => {
        P.entities.push({ code: '', name: '', currency: P.company.reporting_currency }); changed(); paint();
      } }, '+ Add an entity'));
  }

  function secStreams() {
    const rows = h('div', { class: 'rows' });
    const paint = () => {
      rows.replaceChildren(...P.revenue_streams.map((s, i) => {
        const keyNote = h('span', { class: 'key' }, s.key ? 'matches: ' + s.key : '');
        const exportName = text(s._export != null ? s._export : s.key, v => {
          s._export = v; s.key = O.slugKey(v); keyNote.textContent = s.key ? 'matches: ' + s.key : '';
          if (!s._labelTouched) { s.label = v; labelInput.value = v; }
        }, { placeholder: 'e.g. Subscription' });
        const labelInput = text(s.label, v => { s.label = v; s._labelTouched = true; }, { placeholder: 'e.g. Platform subscription' });
        const exportQ = q('Category in your export', exportName, null, `revenue_streams[${i}].key`);
        exportQ.querySelector('label').after(keyNote);
        return h('div', { class: 'row' },
          exportQ,
          q('Name on the dashboard', labelInput, null, `revenue_streams[${i}].label`),
          q('How it is earned', select(Object.entries(REVENUE_TYPE).map(([v, [l]]) => [v, l]), s.revenue_type, v => { s.revenue_type = v; }),
            REVENUE_TYPE[s.revenue_type] ? REVENUE_TYPE[s.revenue_type][1] : null, `revenue_streams[${i}].revenue_type`),
          q('How it is billed', select(Object.entries(BILLING), s.billing_model, v => { s.billing_model = v; }), null, `revenue_streams[${i}].billing_model`),
          h('div', { class: 'row-end' }, h('button', { type: 'button', class: 'btn small danger', onclick: () => { P.revenue_streams.splice(i, 1); changed(); paint(); } }, 'Remove')));
      }));
      // help under "how it is earned" follows the choice
      rows.querySelectorAll('select').forEach(sel => sel.addEventListener('change', () => paint()));
      validateNow();
    };
    lists.streams = paint;
    paint();
    return card(4, 'What you sell', 'One line per kind of revenue, in the order you want them on the dashboard (the first six get their own color; the rest are grouped as Other). "How it is earned" decides whether revenue is spread over the service period or taken at delivery (ASC 606 / IFRS 15). If unsure, describe it in the notes.',
      rows, h('button', { type: 'button', class: 'btn', onclick: () => {
        P.revenue_streams.push({ key: '', label: '', revenue_type: 'over_time', billing_model: 'monthly' }); changed(); paint();
      } }, '+ Add a revenue type'));
  }

  function secTerms() {
    const t = P.payment_terms;
    return card(5, 'Payment terms', 'Used only when an invoice in the export has neither a due date nor its own terms.',
      q('Usual payment terms, in days', number(t.default_days, v => { t.default_days = v; }, { min: 0, max: 365 }), 'For "Net 30", enter 30. For "due on receipt", enter 0.', 'payment_terms.default_days'),
      group('Counted from', radios('terms-basis', [['net', 'The invoice date', 'Net 30: due 30 days after the invoice'], ['eom', 'The end of the invoice month', 'EOM + 30: an invoice from 10 March is due 30 April']], t.basis, v => { t.basis = v; }), null, 'payment_terms.basis'));
  }

  function secAging() {
    const a = P.aging;
    const prev = h('div', { class: 'preview', 'aria-label': 'Buckets' });
    const paintPrev = () => {
      const b = a.bucket_boundaries;
      const ok = Array.isArray(b) && b.length && b.every(Number.isInteger) && b.every((v, i) => !i || b[i - 1] < v);
      prev.replaceChildren(...(ok ? O.bucketKeys(b, a.basis).map(k => h('span', {}, k === 'current' ? 'Current' : k + ' days')) : []));
    };
    paintPrev();
    const bounds = text(listText(a.bucket_boundaries), v => { a.bucket_boundaries = numList(v); paintPrev(); }, { placeholder: '30, 60, 90', inputMode: 'numeric' });
    return card(6, 'Aging', 'How old balances are grouped on the aging report.',
      q('Bucket edges, in days', bounds, `Up to ${S.max_bucket_boundaries} numbers, smallest first. "30, 60, 90" gives the buckets below.`, 'aging.bucket_boundaries'),
      prev,
      h('div', { style: 'height:14px' }),
      group('Count age from', radios('aging-basis', [['due_date', 'The due date', 'Most common: an invoice is "1-30" once it is 1 to 30 days late'], ['invoice_date', 'The invoice date', 'Age since the invoice was issued, whether due or not']], a.basis, v => { a.basis = v; paintPrev(); }), null, 'aging.basis'),
      q('Grace days', number(a.grace_days, v => { a.grace_days = v; }, { min: 0, max: 60 }), 'Days after the due date before an invoice counts as overdue, for example to allow for bank transfer time. Usually 0.', 'aging.grace_days'));
  }

  function secCollections() {
    const c = P.collections;
    return card(7, 'Collections', 'When reminders go out and when an account is escalated.',
      q('Send a reminder at these days overdue', text(listText(c.reminder_thresholds_days), v => { c.reminder_thresholds_days = numList(v); }, { placeholder: '1, 30, 60, 90' }), 'Smallest first, separated by commas.', 'collections.reminder_thresholds_days'),
      q('Escalate after, in days overdue', number(c.escalate_after_days, v => { c.escalate_after_days = v; }, { min: 1 }), 'Past this, the account is flagged for a call or a manager.', 'collections.escalate_after_days'),
      q('Reminder emails are signed by', text(c.sender_name, v => { c.sender_name = v; }, { placeholder: 'e.g. Accounts Receivable team' }), null, 'collections.sender_name'));
  }

  function secModules() {
    const box = h('div', { class: 'choices' }, S.modules.map(m => h('label', { class: 'choice' },
      h('input', { type: 'checkbox', checked: P.modules[m] !== false, onchange: e => { P.modules[m] = e.target.checked; changed(); } }),
      h('span', {}, (MODULE[m] || [m])[0], h('small', {}, (MODULE[m] || [, ''])[1])))));
    return card(8, 'Dashboard pages', 'Untick what you do not need. Overview, Invoices, Receivables and Collection are always shown.', group('Show', box));
  }

  function secTargets() {
    const t = P.targets;
    return card(9, 'Targets', 'Optional. When set, the overview marks each figure as met or missed.',
      q('DSO target, in days', number(t.dso_days, v => { t.dso_days = v; }, { min: 1, max: 365, step: 'any' }), 'Days sales outstanding: on average, how many days of sales are still unpaid.', 'targets.dso_days', true),
      q('Past-due target, % of receivables', number(t.past_due_pct, v => { t.past_due_pct = v; }, { min: 0, max: 100, step: 'any' }), 'The most you want overdue at any time, e.g. 15.', 'targets.past_due_pct', true));
  }

  function secSource() {
    const ds = P.data_source;
    const known = SYSTEMS.includes(ds.system);
    const other = text(known ? '' : ds.system, v => { ds.system = v; }, { placeholder: 'System name' });
    other.hidden = known || !ds.system;
    const sel = select([['', 'Choose…'], ...SYSTEMS.map(s => [s, s]), ['__other', 'Other']], known ? ds.system : (ds.system ? '__other' : ''), v => {
      if (v === '__other') { other.hidden = false; ds.system = other.value; other.focus(); } else { other.hidden = true; ds.system = v; }
    });
    return card(10, 'Where the data comes from', 'Helps us map the columns in your export.',
      q('Accounting or billing system', sel, null, 'data_source.system'), other,
      q('Column mapping file', text(ds.mapping, v => { ds.mapping = v; }, { placeholder: 'Filled in by your dashboard contact' }), 'Leave empty: we prepare this from your export.', 'data_source.mapping', true));
  }

  function secNotes() {
    if (!meta._filled_on) meta._filled_on = new Date().toISOString().slice(0, 10);
    return card(11, 'Notes and sign-off', 'Anything the questions above did not cover: special terms for large customers, intercompany invoices, partial payments, how disputes are tracked.',
      q('Your name', text(meta._filled_by, v => { meta._filled_by = v; }), null, null, true),
      q('Your role', text(meta._role, v => { meta._role = v; }, { placeholder: 'e.g. Finance Manager' }), null, null, true),
      q('Notes', h('textarea', { value: meta._notes || '', oninput: e => { meta._notes = e.target.value; changed(); } }), 'Saved in the file. The dashboard ignores them.', null, true));
  }

  /* ---------- validation ---------- */
  function output() {
    const out = {};
    for (const k of META) if (meta[k]) out[k] = meta[k];
    const prof = clone(P);
    prof.revenue_streams = prof.revenue_streams.map(({ key, label, revenue_type, billing_model }) => ({ key, label, revenue_type, billing_model }));
    prof.entities = prof.entities.map(e => {
      const r = { code: (e.code || '').trim(), currency: e.currency };
      if (e.name && e.name.trim()) r.name = e.name.trim();
      return r;
    });
    prof.company.name = (prof.company.name || '').trim();
    return Object.assign(out, prof);
  }

  function sectionOf(el) { const s = el && el.closest('section'); return s ? s.dataset.title : ''; }

  function validateNow() {
    const errs = O.validate(O.merge(output(), D), S);
    form.querySelectorAll('.invalid').forEach(el => el.classList.remove('invalid'));
    form.querySelectorAll('[data-err-for]').forEach(el => { el.hidden = true; el.textContent = ''; });
    const items = errs.map(e => {
      const i = e.indexOf(': '), path = e.slice(0, i);
      const field = form.querySelector(`[data-path="${CSS.escape(path)}"]`);
      const slot = form.querySelector(`[data-err-for="${CSS.escape(path)}"]`);
      const empty = field && 'value' in field && !String(field.value).trim();
      const msg = empty ? 'required' : e.slice(i + 2);
      return { field, slot, msg, show: showAll || !field || touched.has(path), text: field ? `${sectionOf(field)} › ${field.dataset.label}: ${msg}` : e };
    });
    for (const it of items.filter(x => x.show)) {
      const { field, slot, msg } = it;
      if (field) field.classList.add('invalid');
      if (slot) { slot.hidden = false; slot.textContent = msg; }
    }
    const shown = showAll ? items : [];
    const status = $('ob-status'), list = $('ob-errors');
    status.className = 'ob-status ' + (!items.length ? 'good' : showAll ? 'bad' : '');
    status.textContent = !items.length ? 'Ready to download.'
      : `${items.length} answer${items.length > 1 ? 's' : ''} ${showAll ? 'to fix' : 'still needed'} before downloading`;
    list.replaceChildren(...shown.map(it => h('li', {}, it.field
      ? h('a', { href: '#', onclick: ev => { ev.preventDefault(); it.field.focus(); it.field.scrollIntoView({ block: 'center' }); } }, it.text)
      : it.text)));
    list.hidden = !shown.length;
    return errs;
  }

  let timer = 0;
  function changed() {
    const f = document.activeElement;
    if (f && f.dataset && f.dataset.path) touched.add(f.dataset.path);
    dirty = true; clearTimeout(timer); timer = setTimeout(validateNow, 150); }

  /* ---------- load, reset, download ---------- */
  function render() {
    uid = 0;
    form.replaceChildren(secCompany(), secCurrencies(), secEntities(), secStreams(), secTerms(), secAging(),
      secCollections(), secModules(), secTargets(), secSource(), secNotes());
    validateNow();
  }

  function start(raw) {
    meta = {};
    const notes = [];
    for (const k of META) if (raw && typeof raw[k] === 'string') meta[k] = raw[k];
    P = O.merge(raw || {}, D);
    // keep only what this form can show; say what was dropped
    for (const k of Object.keys(P)) if (!(k in D)) { notes.push(k); delete P[k]; }
    for (const [k, v] of Object.entries(D)) {
      const isO = x => x && typeof x === 'object' && !Array.isArray(x);
      if (isO(v) ? !isO(P[k]) : (Array.isArray(v) && !Array.isArray(P[k]))) { notes.push(k + ' (not readable, reset)'); P[k] = clone(v); continue; }
      if (isO(v)) for (const kk of Object.keys(P[k])) if (!(kk in v)) { notes.push(`${k}.${kk}`); delete P[k][kk]; }
    }
    const pick = (o, keys) => Object.fromEntries(keys.map(k => [k, o && typeof o === 'object' ? o[k] : undefined]));
    P.entities = P.entities.map(e => pick(e, ['code', 'name', 'currency']));
    P.revenue_streams = P.revenue_streams.map(s => Object.assign(pick(s, ['key', 'label', 'revenue_type', 'billing_model']), { _labelTouched: true }));
    P.profile_version = S.profile_version;
    // a new form starts from the client's own answers: one empty revenue line, only the reporting currency
    if (!raw) {
      P.revenue_streams = [{ key: '', label: '', revenue_type: 'over_time', billing_model: 'monthly' }];
      P.currencies = [P.company.reporting_currency];
    }
    dirty = false;
    showAll = !!raw;
    touched.clear();
    render();
    return notes;
  }

  $('open-file').addEventListener('change', e => {
    const f = e.target.files[0], msg = $('open-msg');
    e.target.value = '';
    if (!f) return;
    if (dirty && !confirm('Replace your current answers with the file?')) return;
    const r = new FileReader();
    r.onload = () => {
      let raw;
      try { raw = JSON.parse(r.result); } catch (err) { msg.className = 'ob-msg bad'; msg.textContent = `${f.name} is not a profile file (not valid JSON).`; return; }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { msg.className = 'ob-msg bad'; msg.textContent = `${f.name} is not a profile file.`; return; }
      const dropped = start(raw);
      msg.className = 'ob-msg';
      msg.textContent = `Opened ${f.name}.` + (dropped.length ? ` Ignored fields this form does not know: ${dropped.join(', ')}.` : '');
    };
    r.readAsText(f);
  });

  $('reset-btn').addEventListener('click', () => {
    if (dirty && !confirm('Clear all answers and start again?')) return;
    start(null); $('open-msg').textContent = ''; window.scrollTo(0, 0);
  });

  $('download-btn').addEventListener('click', () => {
    showAll = true;
    if (validateNow().length) { $('ob-errors').querySelector('a')?.click(); return; }
    const out = output();
    const body = JSON.stringify(out, null, 2) + '\n';
    const name = `profile-${O.slugKey(out.company.name).replace(/_/g, '-') || 'company'}.json`;
    const url = URL.createObjectURL(new Blob([body], { type: 'application/json' }));
    const a = h('a', { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    dirty = false;
    const status = $('ob-status');
    status.className = 'ob-status good';
    status.textContent = `Downloaded ${name}. Send it with your data export.`;
  });

  window.addEventListener('beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

  // theme: follows the system; the button switches it for this visit only (not remembered)
  $('theme-btn').addEventListener('click', () => {
    const root = document.documentElement, cur = root.getAttribute('data-theme');
    const dark = cur === 'dark' || (!cur && matchMedia('(prefers-color-scheme: dark)').matches);
    root.setAttribute('data-theme', dark ? 'light' : 'dark');
  });

  start(null);
})();
