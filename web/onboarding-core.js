/* Onboarding form: profile rules shared by the page and the tests.
   Mirrors ar/profile.py (merge, validate, slug_key) and ar/aging.py (bucket_keys).
   tests/test_onboarding.py runs these under Node and checks them against the Python code,
   so a rule changed on one side and not the other fails CI. No DOM, no storage. */
(function (root) {
  'use strict';

  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const clone = v => JSON.parse(JSON.stringify(v));
  const isStr = v => typeof v === 'string';

  // Python repr() of the values that appear in messages (strings, null, numbers)
  function repr(v) {
    if (v === null || v === undefined) return 'None';
    if (isStr(v)) return v.includes("'") && !v.includes('"') ? `"${v}"` : `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
    if (typeof v === 'boolean') return v ? 'True' : 'False';
    return String(v);
  }

  // "Platform Subscription" -> "platform_subscription" (same as profile.slug_key)
  function slugKey(text) {
    let k = String(text == null ? '' : text).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (k && !/^[a-z]/.test(k)) k = 'c_' + k;
    return k.slice(0, 32).replace(/_+$/, '');
  }

  function bucketKeys(b, basis) {
    const first = basis === 'due_date' ? ['current', `1-${b[0]}`] : [`0-${b[0]}`];
    const mid = b.slice(1).map((hi, i) => `${b[i] + 1}-${hi}`);
    return first.concat(mid, [`${b[b.length - 1]}+`]);
  }

  // DEFAULTS overlaid with a partial profile; object sections merge key by key, lists replace.
  // "_" keys (notes, who filled it in) are dropped, as profile.load does.
  function merge(partial, defaults) {
    const out = clone(defaults);
    for (const [k, v] of Object.entries(partial || {})) {
      if (k.startsWith('_')) continue;
      if (isObj(v) && isObj(out[k])) Object.assign(out[k], clone(v));
      else out[k] = clone(v);
    }
    return out;
  }

  function num(v, lo, hi, integer = true) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return false;
    if (integer && !Number.isInteger(v)) return false;
    return lo <= v && v <= hi;
  }
  const increasing = (vals, lo, hi) => Array.isArray(vals) && vals.length > 0 &&
    vals.every(v => num(v, lo, hi)) && vals.every((v, i) => i === 0 || vals[i - 1] < v);

  // Same messages, in the same order, as profile.validate
  function validate(p, S) {
    const D = S.defaults, errs = [];
    const keyRe = new RegExp(S.key_pattern), curRe = /^[A-Z]{3}$/;
    const unknown = (section, obj, allowed) => {
      const ok = Array.isArray(allowed) ? allowed : Object.keys(allowed);
      for (const k of Object.keys(obj)) if (!ok.includes(k)) errs.push(`${section}.${k}: unknown field`);
    };
    unknown('profile', p, D);
    for (const [k, v] of Object.entries(D)) {
      if (k in p && k !== 'profile_version' && (isObj(v) ? !isObj(p[k]) : !Array.isArray(p[k])))
        errs.push(`${k}: must be ${isObj(v) ? 'an object' : 'a list'}`);
    }
    if (errs.length) return errs;
    for (const [k, v] of Object.entries(D)) if (isObj(v)) unknown(k, p[k], v);

    if (p.profile_version !== S.profile_version) errs.push(`profile_version: must be ${S.profile_version}`);

    const curs = p.currencies;
    if (!curs.length || !curs.every(c => isStr(c) && curRe.test(c))) errs.push('currencies: list of 3-letter codes such as USD, EUR, ILS');
    else if (new Set(curs).size !== curs.length) errs.push('currencies: duplicates');

    const co = p.company;
    if (!isStr(co.name)) errs.push('company.name: must be text');
    if (!curs.includes(co.reporting_currency)) errs.push(`company.reporting_currency: ${repr(co.reporting_currency)} is not in currencies`);
    if (!num(co.fiscal_year_start_month, 1, 12)) errs.push('company.fiscal_year_start_month: 1-12');

    let seen = new Set();
    p.entities.forEach((e, i) => {
      const where = `entities[${i}]`;
      if (!isObj(e)) { errs.push(`${where}: must be an object`); return; }
      unknown(where, e, ['code', 'name', 'currency']);
      const code = e.code;
      if (!isStr(code) || !code.trim()) errs.push(`${where}.code: required`);
      else if (seen.has(code)) errs.push(`${where}.code: duplicate ${repr(code)}`);
      seen.add(code);
      if (!curs.includes(e.currency)) errs.push(`${where}.currency: ${repr(e.currency)} is not in currencies`);
    });

    seen = new Set();
    if (!p.revenue_streams.length) errs.push('revenue_streams: at least one is required');
    p.revenue_streams.forEach((s, i) => {
      const where = `revenue_streams[${i}]`;
      if (!isObj(s)) { errs.push(`${where}: must be an object`); return; }
      unknown(where, s, ['key', 'label', 'revenue_type', 'billing_model']);
      const key = s.key;
      if (!isStr(key) || !keyRe.test(key)) errs.push(`${where}.key: lowercase letters, digits and _ (e.g. 'subscription')`);
      else if (seen.has(key)) errs.push(`${where}.key: duplicate ${repr(key)}`);
      seen.add(key);
      if (!isStr(s.label) || !s.label.trim()) errs.push(`${where}.label: required`);
      if (!S.revenue_types.includes(s.revenue_type)) errs.push(`${where}.revenue_type: one of ${S.revenue_types.join(', ')}`);
      if (!S.billing_models.includes(s.billing_model)) errs.push(`${where}.billing_model: one of ${S.billing_models.join(', ')}`);
    });

    const t = p.payment_terms;
    if (!num(t.default_days, 0, 365)) errs.push('payment_terms.default_days: whole number of days, 0-365');
    if (!S.terms_bases.includes(t.basis)) errs.push(`payment_terms.basis: one of ${S.terms_bases.join(', ')}`);

    const a = p.aging, max = S.max_bucket_boundaries;
    if (!increasing(a.bucket_boundaries, 1, 3650) || a.bucket_boundaries.length > max)
      errs.push(`aging.bucket_boundaries: 1-${max} increasing day counts, e.g. [30, 60, 90]`);
    if (!S.aging_bases.includes(a.basis)) errs.push(`aging.basis: one of ${S.aging_bases.join(', ')}`);
    if (!num(a.grace_days, 0, 60)) errs.push('aging.grace_days: whole number of days, 0-60');

    const c = p.collections;
    if (!increasing(c.reminder_thresholds_days, 1, 3650)) errs.push('collections.reminder_thresholds_days: increasing day counts, e.g. [1, 30, 60, 90]');
    if (!num(c.escalate_after_days, 1, 3650)) errs.push('collections.escalate_after_days: whole number of days, 1-3650');
    if (!isStr(c.sender_name) || !c.sender_name.trim()) errs.push('collections.sender_name: required');

    for (const [k, v] of Object.entries(p.modules)) if (typeof v !== 'boolean') errs.push(`modules.${k}: true or false`);

    const tg = p.targets;
    if (tg.dso_days !== null && !num(tg.dso_days, 1, 365, false)) errs.push('targets.dso_days: 1-365 days, or null');
    if (tg.past_due_pct !== null && !num(tg.past_due_pct, 0, 100, false)) errs.push('targets.past_due_pct: 0-100, or null');

    for (const k of ['system', 'mapping']) if (!isStr(p.data_source[k])) errs.push(`data_source.${k}: must be text`);
    return errs;
  }

  const api = { slugKey, bucketKeys, merge, validate, repr };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Onboarding = api;
})(this);
