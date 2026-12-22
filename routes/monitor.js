'use strict';
const express = require('express');
const { getDb } = require('../db');
const { esc, istDate, istDayRange, addDaysIST, fmtDT, timeAgo } = require('../lib/util');
const { page, statusChip, info, icon, avatar, pageHead, emptyState } = require('../lib/layout');
const { requireAuth, requireRole } = require('../lib/auth');

const r = express.Router();
const mgr = requireRole('admin', 'manager');

// ---- Live team board ----
r.get('/team', requireAuth, mgr, (req, res) => {
  const d = getDb(); const u = req.user;
  const [t0, t1] = istDayRange(istDate());
  const emps = d.prepare("SELECT * FROM users WHERE workspace_id=? AND role='employee' AND active=1 ORDER BY name").all(u.workspace_id);
  const rowFor = (e) => {
    const calls = d.prepare("SELECT COUNT(*) c FROM calls WHERE user_id=? AND state='completed' AND saved_at>=? AND saved_at<?").get(e.id, t0, t1).c;
    const conn = d.prepare(`SELECT COUNT(*) c FROM calls c JOIN statuses s ON s.id=c.status_id WHERE c.user_id=? AND c.state='completed' AND c.saved_at>=? AND c.saved_at<? AND s.counts_connected=1`).get(e.id, t0, t1).c;
    const open = d.prepare("SELECT COUNT(*) c FROM calls WHERE user_id=? AND state='started'").get(e.id).c;
    const fuDue = d.prepare('SELECT COUNT(*) c FROM follow_ups WHERE user_id=? AND done=0 AND due_at<?').get(e.id, t1).c;
    const last = d.prepare("SELECT MAX(saved_at) m FROM calls WHERE user_id=? AND state='completed'").get(e.id).m;
    return { e, calls, conn, open, fuDue, last };
  };
  const rows = emps.map(rowFor);
  const onCall = rows.filter((x) => x.open).length;
  const totCalls = rows.reduce((s, x) => s + x.calls, 0);
  const totConn = rows.reduce((s, x) => s + x.conn, 0);
  const totFu = rows.reduce((s, x) => s + x.fuDue, 0);
  const body = `${pageHead(`Live Team Board ${info('This board shows each employee\'s calls today, connected calls, pending follow-ups, and last activity, and refreshes automatically. "On a Call" means the employee has started a call and has not yet saved its disposition — in Phase 1 the browser cannot see the actual phone call, so an employee shows as on a call until the disposition is saved.')}`,
    'See who is on a call right now and how the team is performing today. This board refreshes automatically every 30 seconds.',
    '<a class="btn ghost" href="/reports">' + icon('reports', 18) + ' Reports</a>')}
  <div class="stats">
    <div class="stat"><span class="ic">${icon('leads')}</span><div class="n">${rows.length}</div><div class="l">Team Members</div><div class="d">${onCall} on a call now</div></div>
    <div class="stat ${onCall ? 'amber' : 'green'}"><span class="ic">${icon('phone')}</span><div class="n">${onCall}</div><div class="l">On a Call Now</div><div class="d">Disposition still pending</div></div>
    <div class="stat green"><span class="ic">${icon('dialer')}</span><div class="n">${totCalls}</div><div class="l">Calls Today</div><div class="d up">${totConn} connected</div></div>
    <div class="stat ${totFu ? 'red' : ''}"><span class="ic">${icon('followups')}</span><div class="n">${totFu}</div><div class="l">Follow-ups Due</div><div class="d">Due today or overdue</div></div>
  </div>
  <div class="card flush">
    <div class="card-head"><h3>Team Members</h3><span class="tag">${rows.length} employees</span></div>
    ${rows.length ? `<div class="tblwrap"><table><thead><tr><th>Employee</th><th>Status</th><th>Today's Calls</th><th>Connected</th><th>Follow-ups Due</th><th>Last Activity</th></tr></thead><tbody>
  ${rows.map((x) => `<tr><td><div class="rowflex" style="flex-wrap:nowrap">${avatar(x.e.name, 'sm')}<div><b>${esc(x.e.name)}</b><div class="mut small">${esc(x.e.email)}</div></div></div></td>
    <td>${x.open ? '<span class="chip" style="background:#d97706">On a Call</span>' : '<span class="chip" style="background:#94a3b8">Idle</span>'}</td>
    <td><b>${x.calls}</b></td><td>${x.conn}</td>
    <td>${x.fuDue ? `<span class="overdue">${x.fuDue}</span>` : '<span class="mut">0</span>'}</td>
    <td class="mut">${timeAgo(x.last || x.e.last_active_at)}</td></tr>`).join('')}
  </tbody></table></div>` : emptyState('leads', 'No employees yet', 'Add team members from Settings → Users and they will appear here with their live call status.', '<a class="btn" href="/settings/users">Add Users</a>')}
  </div>
  <p class="hint">"On a Call" means the employee has started a call and the disposition is still pending (in Phase 1 the browser cannot see the actual phone call).</p>
  <script>setTimeout(function(){location.reload()},30000)</script>`;
  res.send(page(req, { title: 'Live Team', body, active: 'team' }));
});

// ---- Reports ----
r.get('/reports', requireAuth, mgr, (req, res) => {
  const d = getDb(); const u = req.user;
  const today = istDate();
  const from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? req.query.from : today;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '') ? req.query.to : today;
  const [f0] = istDayRange(from); const [, t1] = istDayRange(to);
  const emps = d.prepare("SELECT * FROM users WHERE workspace_id=? AND role IN ('employee','manager','admin') ORDER BY role, name").all(u.workspace_id);
  const per = emps.map((e) => {
    const att = d.prepare("SELECT COUNT(*) c FROM calls WHERE user_id=? AND state='completed' AND saved_at>=? AND saved_at<?").get(e.id, f0, t1).c;
    const conn = d.prepare(`SELECT COUNT(*) c FROM calls c JOIN statuses s ON s.id=c.status_id WHERE c.user_id=? AND c.state='completed' AND c.saved_at>=? AND c.saved_at<? AND s.counts_connected=1`).get(e.id, f0, t1).c;
    const fus = d.prepare('SELECT COUNT(*) c FROM calls WHERE user_id=? AND state=\'completed\' AND saved_at>=? AND saved_at<? AND follow_up_at IS NOT NULL').get(e.id, f0, t1).c;
    const dur = d.prepare("SELECT COALESCE(SUM(duration_sec),0) s FROM calls WHERE user_id=? AND state='completed' AND saved_at>=? AND saved_at<?").get(e.id, f0, t1).s;
    return { e, att, conn, fus, dur, rate: att ? Math.round((conn / att) * 100) : 0 };
  }).filter((x) => x.att > 0 || x.e.role === 'employee');
  const perStatus = d.prepare(`SELECT s.name, s.color, COUNT(c.id) c FROM calls c JOIN leads l ON l.id=c.lead_id LEFT JOIN statuses s ON s.id=c.status_id
    WHERE l.workspace_id=? AND c.state='completed' AND c.saved_at>=? AND c.saved_at<? GROUP BY s.id ORDER BY c DESC`).all(u.workspace_id, f0, t1);
  // Daily call volume for the 7 IST days ending on the selected "to" date
  // (read-only aggregate, only for the chart below).
  const chartDays = [];
  for (let i = 6; i >= 0; i--) chartDays.push(addDaysIST(to, -i));
  const [c0] = istDayRange(chartDays[0]);
  const dailyRows = d.prepare(`SELECT date(datetime(c.saved_at,'+5 hours','30 minutes')) AS day, COUNT(*) c
    FROM calls c JOIN leads l ON l.id=c.lead_id
    WHERE l.workspace_id=? AND c.state='completed' AND c.saved_at>=? AND c.saved_at<? GROUP BY day`).all(u.workspace_id, c0, t1);
  const daily = chartDays.map((day) => ({ day, c: (dailyRows.find((x) => x.day === day) || {}).c || 0 }));
  const dailyMax = Math.max(1, ...daily.map((x) => x.c));
  const dayLabel = (day) => new Date(day + 'T12:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const totAtt = per.reduce((s, x) => s + x.att, 0);
  const totConn = per.reduce((s, x) => s + x.conn, 0);
  const totRate = totAtt ? Math.round((totConn / totAtt) * 100) : 0;
  const totTalk = Math.round(per.reduce((s, x) => s + x.dur, 0) / 60);
  const statusMax = Math.max(1, ...perStatus.map((s) => s.c));
  const body = `${pageHead('Reports', `Team calling performance from ${esc(from)} to ${esc(to)}.`)}
  <form method="get" class="toolbar">
    <label style="margin:0" for="rep_from">From</label><input id="rep_from" type="date" name="from" value="${from}" style="max-width:180px">
    <label style="margin:0" for="rep_to">To</label><input id="rep_to" type="date" name="to" value="${to}" style="max-width:180px">
    <button class="btn" type="submit">View Report</button>
    <span class="grow"></span><span class="mut small">${esc(from)} → ${esc(to)}</span>
  </form>
  <div class="stats">
    <div class="stat"><span class="ic">${icon('phone')}</span><div class="n">${totAtt}</div><div class="l">Total Calls</div></div>
    <div class="stat green"><span class="ic">${icon('check')}</span><div class="n">${totConn}</div><div class="l">Connected Calls</div></div>
    <div class="stat ${totRate >= 40 ? 'green' : 'amber'}"><span class="ic">${icon('chart')}</span><div class="n">${totRate}%</div><div class="l">Connect Rate</div></div>
    <div class="stat"><span class="ic">${icon('followups')}</span><div class="n">${totTalk}</div><div class="l">Talk Time (min)</div></div>
  </div>
  <div class="cols">
    <div class="card flush">
      <div class="card-head"><h3>Employee Performance</h3><span class="tag">${esc(from)} → ${esc(to)}</span></div>
      ${per.length ? `<div class="tblwrap"><table><thead><tr><th>Employee</th><th>Calls</th><th>Connected</th><th>Connect %</th><th>Follow-ups Set</th><th>Talk Time (min)</th></tr></thead><tbody>
      ${per.map((x) => `<tr><td><div class="rowflex" style="flex-wrap:nowrap">${avatar(x.e.name, 'sm')}<div><b>${esc(x.e.name)}</b><div class="mut small" style="text-transform:capitalize">${esc(x.e.role)}</div></div></div></td>
        <td><b>${x.att}</b></td><td>${x.conn}</td>
        <td><b>${x.rate}%</b><div class="progress" style="width:84px;margin-top:5px"><i style="width:${x.rate}%"></i></div></td>
        <td>${x.fus}</td><td>${Math.round(x.dur / 60)}</td></tr>`).join('')}
      </tbody></table></div>` : emptyState('reports', 'No calls in this period', 'Try a wider date range, or check back once the team has made some calls.')}
    </div>
    <div>
      <div class="card">
        <h3 style="margin-top:0">Calls — Last 7 Days</h3>
        <div class="bars">${daily.map((x) => `<div class="bcol"><span class="bv">${x.c}</span><div class="bar${x.day === to ? '' : ' alt'}" style="height:${Math.max(4, Math.round((x.c / dailyMax) * 100))}%"></div><span class="bl">${dayLabel(x.day)}</span></div>`).join('')}</div>
      </div>
      <div class="card">
        <h3 style="margin-top:0">Calls by Status</h3>
        ${perStatus.length ? perStatus.map((s) => `<div class="frow"><span class="fl"><span class="chip" style="background:${esc(s.color || '#94a3b8')}">${esc(s.name || 'No Status')}</span></span><span class="ftrack"><span class="ffill" style="display:block;width:${Math.max(3, Math.round((s.c / statusMax) * 100))}%;background:${esc(s.color || '#94a3b8')}"></span></span><span class="fc">${s.c}</span></div>`).join('') : '<p class="mut" style="margin:0">No calls recorded in this period.</p>'}
      </div>
    </div>
  </div>`;
  res.send(page(req, { title: 'Reports', body, active: 'reports' }));
});

// ---- Lost / cold leads ----
r.get('/lost', requireAuth, mgr, (req, res) => {
  const d = getDb(); const u = req.user;
  const ws = d.prepare('SELECT lost_lead_days FROM workspaces WHERE id=?').get(u.workspace_id);
  const days = ws ? ws.lost_lead_days : 7;
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  const rows = d.prepare(`SELECT l.*, s.name AS status_name, s.color AS status_color, au.name AS assignee
    FROM leads l LEFT JOIN statuses s ON s.id=l.status_id LEFT JOIN users au ON au.id=l.assigned_to
    WHERE l.workspace_id=? AND (s.name='Lost' OR (l.last_activity_at<? AND (s.name IS NULL OR s.name<>'Converted')))
    ORDER BY l.last_activity_at ASC LIMIT 200`).all(u.workspace_id, cutoff);
  const body = `${pageHead('Lost / Cold Leads',
    `Leads marked "Lost", or with no activity for the last <b>${days} days</b> (change the number of days in Settings). Trying them again often works.`,
    '<a class="btn ghost" href="/settings">' + icon('settings', 18) + ' Settings</a>')}
  <div class="stats">
    <div class="stat ${rows.length ? 'amber' : 'green'}"><span class="ic">${icon('lost')}</span><div class="n">${rows.length}</div><div class="l">Lost / Cold Leads</div><div class="d">No activity for ${days}+ days, or marked Lost</div></div>
    <div class="stat"><span class="ic">${icon('leads')}</span><div class="n">${rows.filter((l) => !l.assignee).length}</div><div class="l">Unassigned</div><div class="d">Assign them to restart follow-up</div></div>
  </div>
  <div class="card flush">
    <div class="card-head"><h3>Needs Attention</h3><span class="tag">${rows.length} leads</span></div>
    <div class="card-body" style="padding-top:4px;padding-bottom:4px">
    ${rows.length ? rows.map((l) => `<div class="leadrow">${avatar(l.name)}
      <div class="info"><a class="nm" href="/leads/${l.id}">${esc(l.name)}</a>
      <div class="sub">${esc(l.mobile)}${l.city ? ' · ' + esc(l.city) : ''} · ${esc(l.assignee || 'Unassigned')} · last activity ${fmtDT(l.last_activity_at)} (${timeAgo(l.last_activity_at)})</div></div>
      ${statusChip({ name: l.status_name, color: l.status_color })}
      <a class="callbtn" href="tel:${esc(l.mobile)}" title="Call ${esc(l.name)}" aria-label="Call ${esc(l.name)}">${icon('phone', 20)}</a></div>`).join('')
      : emptyState('check', 'No lost or cold leads', 'Every lead has had recent activity. Keep it up!', '<a class="btn" href="/leads">View All Leads</a>')}
    </div>
  </div>`;
  res.send(page(req, { title: 'Lost Leads', body, active: 'lost' }));
});

module.exports = r;
