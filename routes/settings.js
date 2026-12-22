'use strict';
const express = require('express');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { getDb, closeDb, openDb, DB_PATH, audit } = require('../db');
const { esc, nowISO, fmtDT, fmtD } = require('../lib/util');
const { page, info, icon, avatar, pageHead, emptyState } = require('../lib/layout');
const { requireAuth, requireRole } = require('../lib/auth');
const { currentSub, daysLeft, userCount, leadCount } = require('../lib/plans');
const { getSetting, setSetting, getToken, maskToken } = require('../lib/rmdialer-sync');

const r = express.Router();
const admin = requireRole('admin');

// Settings sub-navigation (same destinations as the old "Admin Sections" card).
function settingsTabs(active) {
  const tabs = [
    ['overview', '/settings', 'Overview'],
    ['statuses', '/settings/statuses', 'Lead Statuses'],
    ['fields', '/settings/fields', 'Custom Fields'],
    ['users', '/settings/users', 'Users (Team)'],
    ['templates', '/templates', 'WA Templates'],
  ];
  return `<nav class="tabs">${tabs.map(([k, href, label]) => `<a href="${href}" class="${active === k ? 'on' : ''}">${label}</a>`).join('')}</nav>`;
}

r.get('/settings', requireAuth, admin, (req, res) => {
  const d = getDb(); const u = req.user;
  const ws = d.prepare('SELECT * FROM workspaces WHERE id=?').get(u.workspace_id);
  const sub = currentSub(d, u.workspace_id);
  const dl = daysLeft(sub);
  const ucnt = userCount(d, u.workspace_id);
  const lcnt = leadCount(d, u.workspace_id);
  const usageBar = (used, max) => (max
    ? `<div class="progress" style="max-width:280px;margin-top:6px"><i style="width:${Math.min(100, Math.round((used / max) * 100))}%"></i></div>`
    : '');
  const planCard = sub ? `<div class="card flush">
  <div class="card-head"><h3>My Plan ${info('This card shows your current plan, when it expires, and how much of your team and lead limits you have used. When a limit is reached, new users or leads cannot be added until you upgrade. To change or renew your plan, please contact support — this card is view-only.')}</h3>
  <span class="chip" style="background:${dl !== null && dl < 0 ? '#dc2626' : '#059669'}">${esc(sub.plan_name)}</span>
  <span class="tag">₹${sub.plan_price}</span></div>
  <div class="card-body">
  <dl class="kv">
    <dt>Plan</dt><dd><b>${esc(sub.plan_name)}</b> (₹${sub.plan_price})</dd>
    <dt>Expiry</dt><dd>${sub.expires_at ? fmtD(sub.expires_at) + (dl !== null ? ` — <b class="${dl < 0 ? 'overdue' : dl <= 3 ? 'due-today' : ''}">${dl < 0 ? 'expired' : dl + ' days left'}</b>` : '') : 'Never (unlimited plan)'}</dd>
    <dt>Team</dt><dd>${ucnt} users ${sub.max_employees ? `of ${sub.max_employees}` : '(unlimited)'}${usageBar(ucnt, sub.max_employees)}</dd>
    <dt>Leads</dt><dd>${lcnt} leads ${sub.max_leads ? `of ${sub.max_leads}` : '(unlimited)'}${usageBar(lcnt, sub.max_leads)}</dd>
  </dl>
  <p class="small mut" style="margin-bottom:0">To change or renew your plan, please contact support. This information is view-only.</p>
  </div></div>` : '';
  const body = `${pageHead('Settings', 'Workspace, plan, integrations and data — everything for your company in one place.')}
  ${settingsTabs('overview')}
  ${planCard}
  <div class="card"><h3 style="margin-top:0">Company</h3>
  <form method="post" action="/settings">
    <label for="ws_name">Company / Workspace Name</label><input id="ws_name" name="name" value="${esc(ws.name)}">
    <div class="grid2"><div><label for="ws_lost">Lost Lead Days</label><input id="ws_lost" type="number" name="lost_lead_days" min="1" max="90" value="${ws.lost_lead_days}"><p class="hint">Days with no activity before a lead counts as "cold".</p></div>
    <div><label for="ws_redial">Auto-Dialer Redial Attempts</label><input id="ws_redial" type="number" name="redial_attempts" min="0" max="5" value="${ws.redial_attempts}"><p class="hint">Redial attempts per dialer session.</p></div></div>
    <p style="margin-top:14px"><button class="btn" type="submit">${icon('check', 18)} Save Settings</button></p></form></div>
  <div class="card"><h3 style="margin-top:0">Lead Auto-Import API (Phase 3 ready) ${info('Other tools — your website form, ad platforms, Google Sheets — can send leads straight into this CRM using this secret token. Send a POST request to the URL below with the token in the x-api-token header and the lead as JSON. Keep the token private: anyone who has it can add leads. If it leaks, generate a new one — the old token stops working immediately.')}</h3>
  <p class="small mut">Other tools (website forms, ads) can send leads directly using this token. Keep it private — anyone who has it can add leads.</p>
  <p style="background:#f8fafc;border:1px solid var(--line);border-radius:10px;padding:12px 14px"><code style="word-break:break-all;font-size:13px">POST /api/webhook/leads<br>Header: x-api-token: ${esc(ws.api_token || '')}<br>Body (JSON): {"name":"...","mobile":"98XXXXXXXX","city":"...","source":"Website"}</code></p>
  <form method="post" action="/settings/regen-token" onsubmit="return confirm('The old token will stop working. Continue?')"><button class="btn sm ghost" type="submit">Generate New Token</button></form></div>
  ${(() => {
    const token = getToken(d, u.workspace_id);
    const lastAt = getSetting(d, u.workspace_id, 'rmdialer_last_sync_at');
    const lastRes = getSetting(d, u.workspace_id, 'rmdialer_last_sync_result');
    const lastErr = getSetting(d, u.workspace_id, 'rmdialer_last_error');
    const leadsAt = getSetting(d, u.workspace_id, 'rmdialer_leads_last_sync_at');
    const leadsRes = getSetting(d, u.workspace_id, 'rmdialer_leads_last_result');
    const leadsErr = getSetting(d, u.workspace_id, 'rmdialer_leads_last_error');
    return `<div class="card flush">
  <div class="card-head"><h3>RMDialer Sync — Leads + Recordings ${info('If your team works in the RMDialer app, its leads and call recordings can flow into this CRM automatically. Paste your RMDialer API token here (in RMDialer: Setup → Outbound API). All CRM then pulls new leads and recordings every 15 minutes: leads are added only if their number is not already here (your edits are never overwritten), and each recording is matched to a lead by phone number so you can listen from the lead page or the Recordings page. The token is a secret — it is stored on the server only and never shown in full.')}</h3>
  ${token ? '<span class="chip" style="background:#059669">Connected</span>' : '<span class="chip" style="background:#94a3b8">Not set</span>'}</div>
  <div class="card-body">
  <p class="small mut" style="margin-top:0">Leads and call recordings are pulled from RMDialer with one token, automatically every 15 minutes. Get the token in RMDialer under <b>Setup → Outbound API</b> and paste it here.</p>
  <p class="small">Current token: ${token ? `<b>${esc(maskToken(token))}</b> (saved)` : '<b>Not set</b>'}</p>
  <form method="post" action="/settings/rmdialer-token">
    <label for="rm_token">${token ? 'Replace Token' : 'RMDialer API Token'}</label>
    <div class="rowflex"><input id="rm_token" type="password" name="rmdialer_token" placeholder="Paste the RMDialer Outbound API token" autocomplete="off" style="flex:1;min-width:220px">
    <button class="btn" type="submit">Save Token</button></div></form>
  <div class="grid2" style="gap:14px;margin-top:16px">
    <div style="border:1px solid var(--line);border-radius:12px;padding:14px">
      <b>Leads</b>
      ${leadsAt ? `<p class="small" style="margin:6px 0 0">Last lead sync: <b>${fmtDT(leadsAt)}</b>${leadsRes ? ' — ' + esc(leadsRes) : ''}</p>` : '<p class="small mut" style="margin:6px 0 0">No lead sync has run yet.</p>'}
      ${leadsErr ? `<p class="small" style="color:#991b1b;margin:6px 0 0"><b>Last lead sync error:</b> ${esc(leadsErr)}</p>` : ''}
    </div>
    <div style="border:1px solid var(--line);border-radius:12px;padding:14px">
      <b>Recordings</b>
      ${lastAt ? `<p class="small" style="margin:6px 0 0">Last recording sync: <b>${fmtDT(lastAt)}</b>${lastRes ? ' — ' + esc(lastRes) : ''}</p>` : '<p class="small mut" style="margin:6px 0 0">No recording sync has run yet.</p>'}
      ${lastErr ? `<p class="small" style="color:#991b1b;margin:6px 0 0"><b>Last recording sync error:</b> ${esc(lastErr)}</p>` : ''}
    </div>
  </div>
  <div class="rowflex" style="margin-top:16px">
    <form method="post" action="/recordings/sync-leads" style="margin:0"><button class="btn sm blue" type="submit" ${token ? '' : 'disabled'}>Sync Leads Now</button></form>
    <form method="post" action="/recordings/sync" style="margin:0"><button class="btn sm blue" type="submit" ${token ? '' : 'disabled'}>Sync Recordings Now</button></form>
    <a class="btn sm ghost" href="/recordings">${icon('recordings', 16)} View Recordings</a>
    ${token ? `<form method="post" action="/settings/rmdialer-token/remove" style="margin:0" onsubmit="return confirm('Remove the RMDialer token? Lead and recording sync will stop.')"><button class="btn sm danger-ghost" type="submit">Remove Token</button></form>` : ''}
  </div></div></div>`;
  })()}
  <div class="card"><h3 style="margin-top:0">Data Backup ${info('Download Backup saves your entire database (leads, users, calls, settings) as one file — keep it somewhere safe. Restore replaces ALL current data with the backup file you choose, and everyone is logged out. Only restore a backup when you are sure, for example after a serious mistake.')}</h3>
  <div class="grid2" style="gap:14px">
    <div style="border:1px solid var(--line);border-radius:12px;padding:16px">
      <b>Download Backup</b>
      <p class="small mut">Save the entire database (leads, users, calls, settings) as a single file and keep it somewhere safe.</p>
      <a class="btn blue" href="/settings/backup">${icon('import', 17)} Download Backup</a>
    </div>
    <div style="border:1px solid #fecaca;border-radius:12px;padding:16px">
      <b style="color:var(--red)">Restore Backup</b>
      <p class="small mut">Restoring replaces <b>all</b> current data with the backup file, and everyone is logged out. Only restore when you are sure.</p>
      <label for="rst_file" style="margin-top:0">Backup file (.db)</label>
      <input type="file" id="rst_file" accept=".db">
      <p style="margin-bottom:0"><button class="btn red" type="button" onclick="doRestore()">Restore (use with care!)</button></p>
    </div>
  </div>
  <script>function doRestore(){var f=document.getElementById('rst_file').files[0];if(!f){alert('Please choose a .db file first');return}if(!confirm('Are you sure you want to restore? Current data will be replaced by the backup.'))return;var rd=new FileReader();rd.onload=function(){fetch('/settings/restore',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({data_base64:String(rd.result).split(',')[1]})}).then(function(r){return r.json()}).then(function(j){alert(j.msg||j.error);if(j.ok)location.href='/login'})};rd.readAsDataURL(f)}</script></div>`;
  res.send(page(req, { title: 'Settings', body, active: 'settings' }));
});

r.post('/settings', requireAuth, admin, (req, res) => {
  const d = getDb();
  d.prepare('UPDATE workspaces SET name=?, lost_lead_days=?, redial_attempts=? WHERE id=?')
    .run(String(req.body.name || 'All CRM').trim(), Math.min(90, Math.max(1, parseInt(req.body.lost_lead_days, 10) || 7)), Math.min(5, Math.max(0, parseInt(req.body.redial_attempts, 10) || 0)), req.user.workspace_id);
  req.session.flash = { type: 'ok', msg: 'Settings saved ✅' };
  res.redirect('/settings');
});

r.post('/settings/regen-token', requireAuth, admin, (req, res) => {
  getDb().prepare('UPDATE workspaces SET api_token=? WHERE id=?').run(crypto.randomBytes(20).toString('hex'), req.user.workspace_id);
  req.session.flash = { type: 'ok', msg: 'New API token generated.' };
  res.redirect('/settings');
});

// ---------- RMDialer Recording Sync token ----------
r.post('/settings/rmdialer-token', requireAuth, admin, (req, res) => {
  const d = getDb();
  const token = String(req.body.rmdialer_token || '').trim();
  if (!token) { req.session.flash = { type: 'err', msg: 'Please paste the RMDialer API token first.' }; return res.redirect('/settings'); }
  setSetting(d, req.user.workspace_id, 'rmdialer_token', token);
  audit(d, req.user.workspace_id, req.user.id, 'rmdialer_token', 'RMDialer API token saved (value not logged)');
  req.session.flash = { type: 'ok', msg: 'RMDialer token saved ✅ Lead + recording sync is on — use the Sync buttons below or wait for the automatic sync.' };
  res.redirect('/settings');
});
r.post('/settings/rmdialer-token/remove', requireAuth, admin, (req, res) => {
  const d = getDb();
  setSetting(d, req.user.workspace_id, 'rmdialer_token', '');
  audit(d, req.user.workspace_id, req.user.id, 'rmdialer_token', 'RMDialer API token removed');
  req.session.flash = { type: 'ok', msg: 'RMDialer token removed. Lead and recording sync is off.' };
  res.redirect('/settings');
});

// ---------- Statuses ----------
r.get('/settings/statuses', requireAuth, admin, (req, res) => {
  const d = getDb(); const u = req.user;
  const rows = d.prepare('SELECT s.*, (SELECT COUNT(*) FROM leads l WHERE l.status_id=s.id) used FROM statuses s WHERE s.workspace_id=? ORDER BY s.sort').all(u.workspace_id);
  const body = `${pageHead(`Lead Statuses ${info('Statuses are the stages a lead moves through — New, Interested, Converted, and so on. Employees pick one after every call. Tick "Counts as Connected" for statuses that mean you actually spoke to the customer (like Interested or Call Back); these power the Connected counts in reports. The number sets the display order. A status used by leads cannot be deleted — rename it instead.')}`,
    'The stages a lead moves through. Employees pick one after every call.')}
  ${settingsTabs('statuses')}
  <div class="card flush">
    <div class="card-head"><h3>Statuses</h3><span class="tag">${rows.length} statuses</span><span class="mut small">Order number sets the display order</span></div>
    <div class="card-body" style="padding-top:6px;padding-bottom:6px">
    ${rows.map((s) => `<form method="post" action="/settings/statuses/${s.id}" class="rowflex" style="padding:12px 0;border-bottom:1px solid var(--line2)">
      <span class="chip" style="background:${esc(s.color)};min-width:104px;text-align:center">${esc(s.name)}</span>
      <input type="color" name="color" value="${esc(s.color)}" style="width:52px;min-height:44px;padding:2px" title="Status colour" aria-label="Status colour">
      <input name="name" value="${esc(s.name)}" style="flex:1;min-width:140px" required aria-label="Status name">
      <label style="margin:0"><input type="checkbox" name="counts_connected" ${s.counts_connected ? 'checked' : ''}> Counts as Connected</label>
      <input type="number" name="sort" value="${s.sort}" style="width:76px" title="Order" aria-label="Display order">
      <button class="btn sm" type="submit">Save</button>
      ${s.used ? `<span class="tag">Used by ${s.used} leads</span>` : `<button class="btn sm danger-ghost" formaction="/settings/statuses/${s.id}/delete" type="submit" onclick="return confirm('Delete this status?')">Delete</button>`}
    </form>`).join('')}
    </div>
  </div>
  <div class="card"><h3 style="margin-top:0">New Status</h3>
  <form method="post" action="/settings/statuses" class="rowflex">
  <input name="name" required placeholder="Status name" style="flex:1;min-width:160px" aria-label="New status name">
  <input type="color" name="color" value="#0e9f6e" style="width:52px;min-height:44px;padding:2px" title="Status colour" aria-label="Status colour">
  <label style="margin:0"><input type="checkbox" name="counts_connected"> Counts as Connected</label>
  <button class="btn" type="submit">${icon('plus', 18)} Add Status</button></form></div>`;
  res.send(page(req, { title: 'Statuses', body, active: 'settings' }));
});

r.post('/settings/statuses', requireAuth, admin, (req, res) => {
  const d = getDb(); const u = req.user;
  const mx = d.prepare('SELECT COALESCE(MAX(sort),0) m FROM statuses WHERE workspace_id=?').get(u.workspace_id).m;
  d.prepare('INSERT INTO statuses (workspace_id, name, color, counts_connected, sort) VALUES (?,?,?,?,?)')
    .run(u.workspace_id, String(req.body.name || '').trim(), req.body.color || '#64748b', req.body.counts_connected ? 1 : 0, mx + 1);
  res.redirect('/settings/statuses');
});
r.post('/settings/statuses/:id', requireAuth, admin, (req, res) => {
  getDb().prepare('UPDATE statuses SET name=?, color=?, counts_connected=?, sort=? WHERE id=? AND workspace_id=?')
    .run(String(req.body.name || '').trim(), req.body.color || '#64748b', req.body.counts_connected ? 1 : 0, parseInt(req.body.sort, 10) || 0, req.params.id, req.user.workspace_id);
  res.redirect('/settings/statuses');
});
r.post('/settings/statuses/:id/delete', requireAuth, admin, (req, res) => {
  const d = getDb();
  const used = d.prepare('SELECT COUNT(*) c FROM leads WHERE status_id=?').get(req.params.id).c;
  if (!used) d.prepare('DELETE FROM statuses WHERE id=? AND workspace_id=?').run(req.params.id, req.user.workspace_id);
  res.redirect('/settings/statuses');
});

// ---------- Custom fields ----------
r.get('/settings/fields', requireAuth, admin, (req, res) => {
  const d = getDb(); const u = req.user;
  const rows = d.prepare('SELECT * FROM custom_fields WHERE workspace_id=? ORDER BY sort, id').all(u.workspace_id);
  const body = `${pageHead(`Custom Fields ${info('Custom fields capture extra details on every lead — for example Area, Budget or Requirement. A field you add here appears on the lead form, the lead page, imports and exports. Match an import column to a field by using the same name as the column header. Deleting a field also deletes its saved values on all leads.')}`,
    'Extra details captured on every lead — they appear on the lead form, lead page, imports and exports.')}
  ${settingsTabs('fields')}
  <div class="card flush">
    <div class="card-head"><h3>Fields</h3><span class="tag">${rows.length} fields</span></div>
    ${rows.length ? `<div class="tblwrap"><table><thead><tr><th>Field</th><th>Type</th><th>Options</th><th class="right">Action</th></tr></thead><tbody>
    ${rows.map((f) => `<tr><td><b>${esc(f.name)}</b></td>
      <td><span class="tag" style="text-transform:capitalize">${esc(f.type)}</span></td>
      <td class="mut">${f.type === 'dropdown' ? esc(f.options || '') : '—'}</td>
      <td class="right"><form method="post" action="/settings/fields/${f.id}/delete" style="margin:0" onsubmit="return confirm('Delete this field? Its saved data will also be removed.')"><button class="btn sm danger-ghost" type="submit">Delete</button></form></td></tr>`).join('')}
    </tbody></table></div>`
    : emptyState('pending', 'No custom fields yet', 'Add a field below — for example Area, Budget or Requirement — to capture it on every lead.')}
  </div>
  <div class="card"><h3 style="margin-top:0">New Field</h3>
  <form method="post" action="/settings/fields">
  <div class="grid2">
    <div><label for="fld_name">Field Name</label><input id="fld_name" name="name" required placeholder="e.g. Area / Requirement"></div>
    <div><label for="fld_type">Type</label><select id="fld_type" name="type"><option value="text">Text</option><option value="number">Number</option><option value="dropdown">Dropdown</option><option value="date">Date</option></select></div>
  </div>
  <label for="fld_options">Dropdown Options</label><input id="fld_options" name="options" placeholder="Option 1, Option 2, Option 3">
  <p class="hint">Comma-separated — for dropdown fields only. To import into this field, name the file column exactly like the field.</p>
  <p style="margin-top:14px"><button class="btn" type="submit">${icon('plus', 18)} Add Field</button></p></form></div>`;
  res.send(page(req, { title: 'Custom Fields', body, active: 'settings' }));
});
r.post('/settings/fields', requireAuth, admin, (req, res) => {
  const d = getDb(); const u = req.user;
  const t = ['text', 'number', 'dropdown', 'date'].includes(req.body.type) ? req.body.type : 'text';
  const mx = d.prepare('SELECT COALESCE(MAX(sort),0) m FROM custom_fields WHERE workspace_id=?').get(u.workspace_id).m;
  d.prepare('INSERT INTO custom_fields (workspace_id, name, type, options, sort) VALUES (?,?,?,?,?)')
    .run(u.workspace_id, String(req.body.name || '').trim(), t, t === 'dropdown' ? String(req.body.options || '') : null, mx + 1);
  res.redirect('/settings/fields');
});
r.post('/settings/fields/:id/delete', requireAuth, admin, (req, res) => {
  getDb().prepare('DELETE FROM custom_fields WHERE id=? AND workspace_id=?').run(req.params.id, req.user.workspace_id);
  res.redirect('/settings/fields');
});

// ---------- Users ----------
r.get('/settings/users', requireAuth, admin, (req, res) => {
  const d = getDb(); const u = req.user;
  const rows = d.prepare('SELECT * FROM users WHERE workspace_id=? ORDER BY role, name').all(u.workspace_id);
  const roleChip = (role) => `<span class="chip" style="background:${role === 'admin' ? '#2563eb' : role === 'manager' ? '#7c3aed' : '#64748b'};text-transform:capitalize">${esc(role)}</span>`;
  const body = `${pageHead(`Users (Team) ${info('Add your team members here. Admins manage everything including Settings; Managers assign leads and see team reports; Employees see only their own leads and calls. Disable a user to block their login without deleting their history. Your plan sets the maximum team size — the account owner counts as one user.')}`,
    'Admins manage everything, Managers assign leads and see reports, Employees see only their own leads and calls.')}
  ${settingsTabs('users')}
  <div class="stats">
    <div class="stat"><span class="ic">${icon('leads')}</span><div class="n">${rows.length}</div><div class="l">Team Members</div></div>
    <div class="stat green"><span class="ic">${icon('check')}</span><div class="n">${rows.filter((x) => x.active).length}</div><div class="l">Active Users</div></div>
    <div class="stat ${rows.some((x) => !x.active) ? 'red' : ''}"><span class="ic">${icon('lost')}</span><div class="n">${rows.filter((x) => !x.active).length}</div><div class="l">Disabled Users</div></div>
  </div>
  <div class="card flush">
    <div class="card-head"><h3>Team</h3><span class="tag">${rows.length} users</span></div>
    <div class="tblwrap"><table><thead><tr><th>User</th><th>Role</th><th>Status</th><th>Last Login</th><th>Actions</th></tr></thead><tbody>
    ${rows.map((x) => `<tr>
      <td><div class="rowflex" style="flex-wrap:nowrap">${avatar(x.name, 'sm')}<div><b>${esc(x.name)}</b>${x.id === u.id ? ' <span class="tag">you</span>' : ''}<div class="mut small">${esc(x.email)}</div></div></div></td>
      <td>${roleChip(x.role)}</td>
      <td>${x.active ? '<span class="chip" style="background:#059669">Active</span>' : '<span class="chip" style="background:#dc2626">Disabled</span>'}</td>
      <td class="mut" style="white-space:nowrap">${fmtDT(x.last_login_at)}</td>
      <td><div class="rowflex" style="flex-wrap:nowrap">
        ${x.id !== u.id ? `<form method="post" action="/settings/users/${x.id}/toggle" style="margin:0"><button class="btn sm ${x.active ? 'danger-ghost' : 'ghost'}" type="submit">${x.active ? 'Disable' : 'Enable'}</button></form>` : ''}
        <form method="post" action="/settings/users/${x.id}/reset" class="rowflex" style="flex-wrap:nowrap;margin:0"><input type="password" name="password" placeholder="New password" required style="min-height:38px;max-width:150px" aria-label="New password for ${esc(x.name)}"><button class="btn sm blue" type="submit">Reset</button></form>
      </div></td></tr>`).join('')}
    </tbody></table></div>
  </div>
  <div class="card"><h3 style="margin-top:0">New User</h3>
  <form method="post" action="/settings/users"><div class="grid2">
  <div><label for="usr_name">Name</label><input id="usr_name" name="name" required placeholder="Full name"></div>
  <div><label for="usr_email">Email</label><input id="usr_email" type="email" name="email" required placeholder="name@company.com"></div>
  <div><label for="usr_pass">Password</label><input id="usr_pass" name="password" required minlength="6" placeholder="At least 6 characters"></div>
  <div><label for="usr_role">Role</label><select id="usr_role" name="role"><option value="employee">Employee</option><option value="manager">Manager</option><option value="admin">Admin</option></select></div></div>
  <p style="margin-top:14px"><button class="btn" type="submit">${icon('plus', 18)} Add User</button></p></form></div>`;
  res.send(page(req, { title: 'Users', body, active: 'settings' }));
});
r.post('/settings/users', requireAuth, admin, (req, res) => {
  const d = getDb(); const u = req.user;
  const email = String(req.body.email || '').trim().toLowerCase();
  if (d.prepare('SELECT id FROM users WHERE email=?').get(email)) { req.session.flash = { type: 'err', msg: 'This email is already in use.' }; return res.redirect('/settings/users'); }
  const subU = currentSub(d, u.workspace_id);
  if (subU && subU.max_employees !== null && userCount(d, u.workspace_id) >= subU.max_employees) {
    req.session.flash = { type: 'err', msg: `Team limit reached — your ${subU.plan_name} plan allows up to ${subU.max_employees} users. For more users, upgrade your plan (please contact support).` };
    return res.redirect('/settings/users');
  }
  const role = ['admin', 'manager', 'employee'].includes(req.body.role) ? req.body.role : 'employee';
  d.prepare('INSERT INTO users (workspace_id, name, email, password_hash, role, created_at) VALUES (?,?,?,?,?,?)')
    .run(u.workspace_id, String(req.body.name || '').trim(), email, bcrypt.hashSync(String(req.body.password || '123456'), 10), role, nowISO());
  req.session.flash = { type: 'ok', msg: 'User added ✅' };
  res.redirect('/settings/users');
});
r.post('/settings/users/:id/toggle', requireAuth, admin, (req, res) => {
  const d = getDb();
  const x = d.prepare('SELECT * FROM users WHERE id=? AND workspace_id=?').get(req.params.id, req.user.workspace_id);
  if (x && x.id !== req.user.id) d.prepare('UPDATE users SET active=? WHERE id=?').run(x.active ? 0 : 1, x.id);
  res.redirect('/settings/users');
});
r.post('/settings/users/:id/reset', requireAuth, admin, (req, res) => {
  const d = getDb();
  d.prepare('UPDATE users SET password_hash=? WHERE id=? AND workspace_id=?')
    .run(bcrypt.hashSync(String(req.body.password || '123456'), 10), req.params.id, req.user.workspace_id);
  req.session.flash = { type: 'ok', msg: 'Password reset ✅' };
  res.redirect('/settings/users');
});

// ---------- Backup / restore ----------
r.get('/settings/backup', requireAuth, admin, (req, res) => {
  const d = getDb();
  const tmp = path.join(path.dirname(DB_PATH), 'backup-tmp.db');
  try { fs.existsSync(tmp) && fs.unlinkSync(tmp); } catch (e) {}
  d.prepare('VACUUM INTO ?').run(tmp);
  res.download(tmp, 'allcrm-backup-' + new Date().toISOString().slice(0, 10) + '.db', () => { try { fs.unlinkSync(tmp); } catch (e) {} });
});

r.post('/settings/restore', requireAuth, admin, (req, res) => {
  const buf = Buffer.from(String(req.body.data_base64 || ''), 'base64');
  if (!buf.length) return res.json({ ok: false, error: 'The file is empty' });
  const tmp = path.join(path.dirname(DB_PATH), 'restore-tmp.db');
  fs.writeFileSync(tmp, buf);
  try {
    const Test = require('better-sqlite3');
    const t = new Test(tmp, { readonly: true });
    t.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").get();
    t.close();
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (err) {}
    return res.json({ ok: false, error: 'This does not look like a valid All CRM backup file: ' + e.message });
  }
  closeDb();
  fs.copyFileSync(tmp, DB_PATH);
  try { fs.unlinkSync(tmp + '-wal'); } catch (e) {}
  try { fs.unlinkSync(DB_PATH + '-wal'); } catch (e) {}
  try { fs.unlinkSync(DB_PATH + '-shm'); } catch (e) {}
  openDb();
  try { fs.unlinkSync(tmp); } catch (e) {}
  audit(getDb(), req.user.workspace_id, req.user.id, 'restore', 'Database restored from backup');
  req.session.destroy(() => {});
  res.json({ ok: true, msg: 'Restore complete ✅ Please log in with the accounts from the backup.' });
});

module.exports = r;
