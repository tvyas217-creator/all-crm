'use strict';
const express = require('express');
const { getDb } = require('../db');
const { esc, paginate, qs, fmtDT } = require('../lib/util');
const { page, info, icon, avatar, pageHead, emptyState } = require('../lib/layout');
const { requireAuth, requireRole } = require('../lib/auth');
const { syncWorkspace, syncLeads } = require('../lib/rmdialer-sync');

const r = express.Router();

function fmtDur(sec) {
  if (sec == null) return '—';
  const s = Math.max(0, Math.round(Number(sec) || 0));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

// ---------------- LIST ----------------
// Admins & managers see every recording in the workspace. An employee sees
// only recordings matched to a lead assigned to them; recordings that could
// not be matched to any lead are visible to admins/managers only.
r.get('/recordings', requireAuth, (req, res) => {
  const d = getDb(); const u = req.user;
  const isEmp = u.role === 'employee';
  const conds = ['cr.workspace_id=?'];
  const args = [u.workspace_id];
  if (isEmp) conds.push('l.assigned_to=?'), args.push(u.id);
  const q = (req.query.q || '').trim();
  if (q) { conds.push('(cr.phone LIKE ? OR cr.contact_name LIKE ? OR l.name LIKE ?)'); args.push('%' + q + '%', '%' + q + '%', '%' + q + '%'); }
  if (req.query.from) { conds.push('substr(cr.recorded_at,1,10)>=?'); args.push(req.query.from); }
  if (req.query.to) { conds.push('substr(cr.recorded_at,1,10)<=?'); args.push(req.query.to); }
  const join = isEmp ? 'JOIN leads l ON l.id=cr.lead_id' : 'LEFT JOIN leads l ON l.id=cr.lead_id';
  const where = conds.join(' AND ');
  const total = d.prepare(`SELECT COUNT(*) c FROM call_recordings cr ${join} WHERE ${where}`).get(...args).c;
  const pg = paginate(req, total, 20);
  const rows = d.prepare(`SELECT cr.*, l.name AS lead_name FROM call_recordings cr ${join} WHERE ${where}
    ORDER BY cr.recorded_at DESC, cr.id DESC LIMIT ? OFFSET ?`).all(...args, pg.perPage, pg.offset);
  const f = req.query;
  const syncActions = u.role === 'admin' ? `
    <form method="post" action="/recordings/sync-leads" style="margin:0"><button class="btn ghost" type="submit">${icon('leads', 18)} Sync Leads</button></form>
    <form method="post" action="/recordings/sync" style="margin:0"><button class="btn ghost" type="submit">${icon('recordings', 18)} Sync Recordings</button></form>
    <a class="btn ghost" href="/settings">${icon('settings', 18)} Sync Settings</a>` : '';
  const body = `${pageHead(`Call Recordings ${info('These recordings are pulled automatically from RMDialer and matched to your leads by phone number. Press play to listen. A recording whose number does not match any lead is shown to admins and managers only, with the phone number instead of a lead name.')}`,
    `${total} recording${total === 1 ? '' : 's'} synced from RMDialer${isEmp ? ' for your leads' : ''}. Press play to listen.`, syncActions)}
  <form method="get" class="toolbar">
    <div class="grow"><input type="search" name="q" value="${esc(f.q || '')}" placeholder="Search by phone or name…" aria-label="Search recordings"></div>
    <label style="margin:0" for="rec_from">From</label><input id="rec_from" type="date" name="from" value="${esc(f.from || '')}" style="max-width:175px">
    <label style="margin:0" for="rec_to">To</label><input id="rec_to" type="date" name="to" value="${esc(f.to || '')}" style="max-width:175px">
    <button class="btn" type="submit">Filter</button>
    ${(f.q || f.from || f.to) ? '<a class="btn ghost" href="/recordings">Clear</a>' : ''}
  </form>
  <div class="card flush">
    <div class="card-head"><h3>Recordings</h3><span class="tag">${total} total</span><span class="mut small">Page ${pg.page} of ${pg.pages}</span></div>
    ${rows.length ? `<div class="tblwrap"><table>
    <thead><tr><th>Lead / Number</th><th>Recording</th><th>Employee</th><th>Duration</th><th>Date</th></tr></thead><tbody>
    ${rows.map((rec) => `<tr>
      <td><div class="rowflex" style="flex-wrap:nowrap">${avatar(rec.lead_name || rec.contact_name || rec.phone || '?', 'sm')}<div>${rec.lead_id ? `<a href="/leads/${rec.lead_id}"><b>${esc(rec.lead_name || rec.contact_name || rec.phone || '')}</b></a>` : `<b>${esc(rec.contact_name || 'No matching lead')}</b>`}<div class="mut small">${esc(rec.phone || '')}</div></div></div></td>
      <td>${rec.recording_url ? `<audio controls preload="none" src="${esc(rec.recording_url)}" style="width:230px;max-width:100%;height:38px;vertical-align:middle"></audio>` : '<span class="mut">No audio file</span>'}</td>
      <td>${esc(rec.recorded_by_name || '—')}</td>
      <td><span class="tag">${fmtDur(rec.duration_seconds)}</span></td>
      <td class="mut" style="white-space:nowrap">${fmtDT(rec.recorded_at)}</td>
    </tr>`).join('')}
    </tbody></table></div>`
    : emptyState('recordings', 'No recordings found', (f.q || f.from || f.to)
        ? 'No recordings match your filters. Try clearing them to see everything.'
        : 'Recordings appear here automatically after a sync from RMDialer.',
        (f.q || f.from || f.to) ? '<a class="btn ghost" href="/recordings">Clear Filters</a>' : (u.role === 'admin' ? '<a class="btn" href="/settings">Open Sync Settings</a>' : ''))}
  </div>
  <div class="pager">${pg.page > 1 ? `<a href="/recordings${qs({ ...f, page: pg.page - 1 })}">← Previous</a>` : ''}<span class="cur">${pg.page} / ${pg.pages}</span>${pg.page < pg.pages ? `<a href="/recordings${qs({ ...f, page: pg.page + 1 })}">Next →</a>` : ''}</div>`;
  res.send(page(req, { title: 'Recordings', body, active: 'recordings' }));
});

// ---------------- SYNC NOW (admin) ----------------
r.post('/recordings/sync', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const out = await syncWorkspace(req.user.workspace_id, req.user.id);
    if (out.skipped) req.session.flash = { type: 'err', msg: out.reason || 'Sync skipped.' };
    else if (out.ok) req.session.flash = { type: 'ok', msg: 'RMDialer sync complete ✅ ' + out.result + '.' };
    else req.session.flash = { type: 'err', msg: out.error || 'Sync failed.' };
  } catch (e) {
    req.session.flash = { type: 'err', msg: 'Sync failed unexpectedly. Please try again.' };
  }
  res.redirect('/settings');
});

// ---------------- SYNC LEADS NOW (admin) ----------------
r.post('/recordings/sync-leads', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const out = await syncLeads(req.user.workspace_id, req.user.id);
    if (out.skipped) req.session.flash = { type: 'err', msg: out.reason || 'Lead sync skipped.' };
    else if (out.ok) req.session.flash = { type: 'ok', msg: 'RMDialer lead sync complete ✅ ' + out.result + '.' };
    else req.session.flash = { type: 'err', msg: out.error || 'Lead sync failed.' };
  } catch (e) {
    req.session.flash = { type: 'err', msg: 'Lead sync failed unexpectedly. Please try again.' };
  }
  res.redirect('/settings');
});

module.exports = r;
