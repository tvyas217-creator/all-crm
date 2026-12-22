'use strict';
const { esc } = require('./util');
const { getDb } = require('../db');
const { istDate, istDayRange } = require('./util');

// ---------------------------------------------------------------------------
// All CRM design system (web) — professional CRM look, one stylesheet for
// every page (workspace pages + Super Admin). Server-rendered, no framework.
// Class names from the previous design are all kept working; new helpers:
// pageHead(), emptyState(), avatar().
// ---------------------------------------------------------------------------

const CSS = `
:root{
 --primary:#059669;--primary-d:#047857;--primary-soft:#ecfdf5;
 --blue:#2563eb;--blue-d:#1d4ed8;--blue-soft:#eff6ff;
 --ink:#0f172a;--ink2:#334155;--mut:#64748b;--faint:#94a3b8;
 --bg:#f4f6fb;--card:#ffffff;--line:#e5e9f2;--line2:#eef1f7;
 --red:#dc2626;--red-soft:#fef2f2;--amber:#d97706;--amber-soft:#fffbeb;
 --navy:#0c1a33;--navy2:#12264a;--radius:14px;--radius-s:10px;
 --shadow:0 1px 2px rgba(15,23,42,.05),0 4px 16px -6px rgba(15,23,42,.08);
 --shadow-lg:0 12px 40px -12px rgba(15,23,42,.25);
}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;font-family:Inter,system-ui,-apple-system,'Segoe UI',Roboto,'Noto Sans','Noto Sans Devanagari',sans-serif;background:var(--bg);color:var(--ink);font-size:15px;line-height:1.5}
a{color:var(--blue);text-decoration:none}a:hover{text-decoration:underline}
::selection{background:#bbf7d0}

/* ---------- app chrome ---------- */
.topbar{position:fixed;top:0;left:0;right:0;height:60px;background:rgba(255,255,255,.92);backdrop-filter:blur(8px);border-bottom:1px solid var(--line);display:flex;align-items:center;gap:14px;padding:0 18px;z-index:50}
.logo{font-weight:800;font-size:19px;color:var(--ink);display:flex;align-items:center;gap:9px;letter-spacing:-.02em}
.logo:hover{text-decoration:none}
.logo .dot{width:32px;height:32px;border-radius:9px;background:linear-gradient(135deg,#059669,#2563eb);color:#fff;display:inline-flex;align-items:center;justify-content:center;font-size:16px;font-weight:800;box-shadow:0 4px 10px -2px rgba(5,150,105,.5)}
.topbar .sp{flex:1}
.topsearch{display:none;align-items:center;gap:8px;background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:0 12px;height:40px;width:min(380px,38vw)}
.topsearch:focus-within{border-color:var(--primary);background:#fff;box-shadow:0 0 0 3px rgba(5,150,105,.14)}
.topsearch svg{color:var(--faint);flex:none}
.topsearch input{border:0;background:transparent;min-height:0;height:38px;padding:0;font-size:14px;outline:none;width:100%}
.topbar .who{display:flex;align-items:center;gap:10px;text-align:right;line-height:1.2}
.topbar .who .nm{font-weight:700;font-size:14px}
.topbar .who small{display:block;color:var(--mut);font-size:12px;text-transform:capitalize}
.avatar{width:38px;height:38px;border-radius:50%;background:linear-gradient(135deg,#059669,#0ea5e9);color:#fff;display:inline-flex;align-items:center;justify-content:center;font-weight:800;font-size:14px;flex:none;text-transform:uppercase}
.avatar.sm{width:30px;height:30px;font-size:12px}
.avatar.lg{width:56px;height:56px;font-size:20px}
.sidebar{display:none}
.main{padding:78px 16px 96px;max-width:1240px;margin:0 auto}
@media(min-width:960px){
 .topbar{left:248px}
 .topbar .logo{display:none}
 .topsearch{display:flex}
 .sidebar{display:flex;flex-direction:column;position:fixed;top:0;bottom:0;left:0;width:248px;background:linear-gradient(180deg,var(--navy),var(--navy2));color:#cbd5e1;padding:18px 14px;overflow-y:auto;z-index:60}
 .sidebar .logo{color:#fff;margin:2px 6px 4px}
 .sidebar .wsname{color:#7d90b5;font-size:12.5px;font-weight:600;margin:0 6px 18px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
 .side-sec{color:#5f7396;font-size:11px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;margin:16px 10px 7px}
 .sidebar a{display:flex;gap:11px;align-items:center;padding:10px 11px;border-radius:10px;color:#c3cfe4;font-weight:600;font-size:14.5px;margin-bottom:2px}
 .sidebar a:hover{background:rgba(255,255,255,.07);color:#fff;text-decoration:none}
 .sidebar a.on{background:linear-gradient(90deg,rgba(5,150,105,.95),rgba(5,150,105,.75));color:#fff;box-shadow:0 6px 14px -6px rgba(5,150,105,.8)}
 .sidebar a svg{flex:none;opacity:.9}
 .sidebar a .bdg{margin-left:auto}
 .side-foot{margin-top:auto;padding:14px 10px 2px;border-top:1px solid rgba(255,255,255,.09);font-size:12.5px;color:#7d90b5;line-height:1.55}
 .side-foot b{color:#e2e8f0}
 .main{margin-left:248px;padding:82px 28px 44px}
 .bottomnav{display:none!important}
}
.bottomnav{position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:1px solid var(--line);display:flex;z-index:50;padding-bottom:env(safe-area-inset-bottom);box-shadow:0 -4px 18px -8px rgba(15,23,42,.15)}
.bottomnav a{flex:1;text-align:center;padding:8px 2px 7px;color:var(--mut);font-size:11px;font-weight:600;position:relative}
.bottomnav a .ic{display:flex;justify-content:center;line-height:1.15;margin-bottom:2px}
.bottomnav a:hover{text-decoration:none}
.bottomnav a.on{color:var(--primary-d)}
.bdg{display:inline-block;min-width:19px;height:19px;line-height:19px;border-radius:10px;background:var(--red);color:#fff;font-size:11.5px;font-weight:700;text-align:center;padding:0 5px}
.bottomnav .bdg{position:absolute;top:3px;right:calc(50% - 21px)}

/* ---------- headings / page header ---------- */
h1{font-size:24px;margin:2px 0 6px;letter-spacing:-.02em;line-height:1.2}
h2{font-size:18px;margin:22px 0 10px;letter-spacing:-.01em}
h3{font-size:15.5px;margin:14px 0 8px}
.pagehead{display:flex;align-items:flex-start;gap:14px;flex-wrap:wrap;margin-bottom:18px}
.pagehead .ph-main{flex:1;min-width:220px}
.pagehead h1{margin-bottom:2px}
.pagehead .sub{color:var(--mut);font-size:14px;margin:0}
.pagehead .ph-actions{display:flex;gap:9px;flex-wrap:wrap;align-items:center}

/* ---------- cards & stats ---------- */
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:18px;margin-bottom:16px;box-shadow:var(--shadow)}
.card.flush{padding:0;overflow:hidden}
.card-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:15px 18px;border-bottom:1px solid var(--line2)}
.card-head h3{margin:0;flex:1}
.card-body{padding:16px 18px}
.stats{display:grid;grid-template-columns:repeat(2,1fr);gap:12px;margin-bottom:16px}
@media(min-width:760px){.stats{grid-template-columns:repeat(4,1fr)}}
.stat{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:16px;box-shadow:var(--shadow);position:relative;overflow:hidden}
.stat:before{content:'';position:absolute;left:0;top:0;bottom:0;width:4px;background:var(--blue)}
.stat.green:before{background:var(--primary)}.stat.red:before{background:var(--red)}.stat.amber:before{background:var(--amber)}
.stat .n{font-size:28px;font-weight:800;line-height:1.1;letter-spacing:-.02em}
.stat .l{color:var(--mut);font-size:13px;font-weight:600;margin-top:3px}
.stat .d{font-size:12.5px;font-weight:700;margin-top:6px;color:var(--mut)}
.stat .d.up{color:var(--primary-d)}.stat .d.down{color:var(--red)}
.stat.red .n{color:var(--red)}.stat.green .n{color:var(--primary-d)}.stat.amber .n{color:var(--amber)}
.stat .ic{position:absolute;right:14px;top:14px;width:36px;height:36px;border-radius:10px;background:var(--blue-soft);color:var(--blue);display:flex;align-items:center;justify-content:center}
.stat.green .ic{background:var(--primary-soft);color:var(--primary-d)}
.stat.red .ic{background:var(--red-soft);color:var(--red)}
.stat.amber .ic{background:var(--amber-soft);color:var(--amber)}

/* ---------- buttons & forms ---------- */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;background:var(--primary);color:#fff;border:1px solid var(--primary);border-radius:10px;padding:10px 18px;font-size:14.5px;font-weight:700;cursor:pointer;min-height:44px;font-family:inherit;transition:background .12s,box-shadow .12s;box-shadow:0 2px 8px -3px rgba(5,150,105,.55)}
.btn:hover{background:var(--primary-d);text-decoration:none}
.btn.blue{background:var(--blue);border-color:var(--blue);box-shadow:0 2px 8px -3px rgba(37,99,235,.55)}.btn.blue:hover{background:var(--blue-d)}
.btn.ghost{background:#fff;color:var(--ink2);border:1px solid var(--line);box-shadow:none}.btn.ghost:hover{border-color:var(--faint);background:#f8fafc}
.btn.red{background:var(--red);border-color:var(--red);box-shadow:0 2px 8px -3px rgba(220,38,38,.5)}.btn.red:hover{background:#b91c1c}
.btn.danger-ghost{background:#fff;color:var(--red);border:1px solid #fecaca;box-shadow:none}.btn.danger-ghost:hover{background:var(--red-soft)}
.btn.sm{min-height:36px;padding:6px 13px;font-size:13.5px;border-radius:8px}
.btn.lg{min-height:52px;padding:13px 26px;font-size:16px;border-radius:12px}
.btn.block{width:100%}.btn:disabled{opacity:.55;cursor:not-allowed}
input,select,textarea{width:100%;padding:10px 12px;border:1.5px solid var(--line);border-radius:10px;font-size:15px;background:#fff;min-height:44px;font-family:inherit;color:var(--ink)}
input:focus,select:focus,textarea:focus{outline:none;border-color:var(--primary);box-shadow:0 0 0 3px rgba(5,150,105,.14)}
textarea{min-height:84px;resize:vertical}
label{font-weight:600;font-size:13.5px;display:block;margin:13px 0 5px;color:var(--ink2)}
label:first-child{margin-top:0}
.hint{color:var(--mut);font-size:12.5px;margin-top:4px}
.grid2{display:grid;gap:0 14px}@media(min-width:700px){.grid2{grid-template-columns:1fr 1fr}}
.grid3{display:grid;gap:12px}@media(min-width:900px){.grid3{grid-template-columns:repeat(3,1fr)}}
.cols{display:grid;gap:16px}@media(min-width:1020px){.cols{grid-template-columns:2fr 1fr;align-items:start}}
.toolbar{display:flex;gap:10px;flex-wrap:wrap;align-items:center;background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:13px 14px;margin-bottom:16px;box-shadow:var(--shadow)}
.toolbar .grow{flex:1;min-width:180px}
.toolbar select,.toolbar input{min-height:42px}
.tabs{display:flex;gap:4px;flex-wrap:wrap;background:#e9edf5;border-radius:11px;padding:4px;margin-bottom:16px;width:fit-content;max-width:100%}
.tabs a{padding:8px 16px;border-radius:8px;color:var(--ink2);font-weight:600;font-size:14px}
.tabs a:hover{text-decoration:none;color:var(--ink)}
.tabs a.on{background:#fff;color:var(--primary-d);box-shadow:var(--shadow)}

/* ---------- tables & lists ---------- */
table{width:100%;border-collapse:collapse;font-size:14px}
th,td{padding:11px 12px;border-bottom:1px solid var(--line2);text-align:left;vertical-align:middle}
th{color:var(--mut);font-size:11.5px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;background:#f8fafc;white-space:nowrap}
tbody tr:hover{background:#f8fbff}
.tblwrap{overflow-x:auto}
.card.flush .tblwrap table th:first-child,.card.flush .tblwrap table td:first-child{padding-left:18px}
.card.flush .tblwrap table th:last-child,.card.flush .tblwrap table td:last-child{padding-right:18px}
.chip{display:inline-block;padding:3px 10px;border-radius:20px;color:#fff;font-size:12px;font-weight:700;white-space:nowrap;line-height:1.45}
.tag{display:inline-block;background:var(--blue-soft);color:#075985;padding:2px 9px;border-radius:14px;font-size:12.5px;font-weight:600;margin:1px 2px}
.prio-Hot{color:#dc2626;font-weight:800}.prio-Warm{color:#b45309;font-weight:700}.prio-Cold{color:#64748b;font-weight:700}
.leadrow{display:flex;gap:12px;align-items:center;padding:13px 4px;border-bottom:1px solid var(--line2)}
.leadrow:last-child{border-bottom:0}
.leadrow .info{flex:1;min-width:0}.leadrow .nm{font-weight:700;font-size:15.5px}
.leadrow .sub{color:var(--mut);font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.callbtn{width:46px;height:46px;border-radius:50%;background:var(--primary);color:#fff;display:inline-flex;align-items:center;justify-content:center;font-size:20px;border:0;cursor:pointer;flex:none;box-shadow:0 4px 12px -4px rgba(5,150,105,.7)}
.callbtn:hover{background:var(--primary-d);text-decoration:none}
.wabtn{width:46px;height:46px;border-radius:50%;background:#25d366;color:#fff;display:inline-flex;align-items:center;justify-content:center;font-size:20px;border:0;cursor:pointer;flex:none;box-shadow:0 4px 12px -4px rgba(37,211,102,.7)}
.wabtn:hover{text-decoration:none;background:#1eb85a}
.iconbtn{width:38px;height:38px;border-radius:10px;background:#fff;border:1px solid var(--line);color:var(--ink2);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;flex:none}
.iconbtn:hover{border-color:var(--faint);text-decoration:none}
.pager{display:flex;gap:7px;justify-content:center;margin:16px 0;flex-wrap:wrap}
.pager a,.pager span{padding:8px 14px;border:1px solid var(--line);border-radius:9px;background:#fff;font-weight:600;color:var(--ink2)}
.pager a:hover{border-color:var(--primary);text-decoration:none}
.pager .cur{background:var(--primary);color:#fff;border-color:var(--primary)}

/* ---------- feedback / states ---------- */
.flash{padding:13px 16px;border-radius:12px;margin-bottom:16px;font-weight:600;border:1px solid}
.flash.ok{background:var(--primary-soft);color:#065f46;border-color:#a7f3d0}
.flash.err{background:var(--red-soft);color:#991b1b;border-color:#fecaca}
.progressnote{background:var(--amber-soft);border:1px solid #fde68a;border-radius:12px;padding:12px 15px;font-size:14px;margin-bottom:16px;color:#92400e}
.empty{text-align:center;padding:42px 20px;color:var(--mut)}
.empty .eic{width:64px;height:64px;border-radius:18px;background:var(--blue-soft);color:var(--blue);display:inline-flex;align-items:center;justify-content:center;margin-bottom:14px}
.empty h3{color:var(--ink);margin:0 0 5px;font-size:16.5px}
.empty p{margin:0 auto 16px;max-width:420px;font-size:14px}
.mut{color:var(--mut)}.small{font-size:13px}.right{text-align:right}.center{text-align:center}
.rowflex{display:flex;gap:9px;flex-wrap:wrap;align-items:center}
.overdue{color:var(--red);font-weight:700}.due-today{color:var(--amber);font-weight:700}
details.fold{border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin:12px 0;background:#fbfdff}
details.fold summary{font-weight:700;cursor:pointer}
.kv{display:grid;grid-template-columns:140px 1fr;gap:7px 14px;font-size:14.5px}
.kv dt{color:var(--mut);font-weight:600}.kv dd{margin:0}
input[type=checkbox],input[type=radio]{width:20px;height:20px;min-height:0;vertical-align:middle;accent-color:var(--primary)}
.checkcell{width:36px}
.progress{height:9px;background:#e9edf5;border-radius:6px;overflow:hidden}
.progress>i{display:block;height:100%;background:linear-gradient(90deg,var(--primary),#0ea5e9);border-radius:6px}

/* ---------- charts (pure CSS) ---------- */
.bars{display:flex;align-items:flex-end;gap:10px;height:150px;padding-top:8px}
.bars .bcol{flex:1;display:flex;flex-direction:column;align-items:center;gap:7px;height:100%;justify-content:flex-end;min-width:0}
.bars .bar{width:min(38px,80%);background:linear-gradient(180deg,#10b981,#059669);border-radius:7px 7px 3px 3px;min-height:4px;position:relative}
.bars .bar.alt{background:linear-gradient(180deg,#60a5fa,#2563eb)}
.bars .bv{font-size:12px;font-weight:800;color:var(--ink2)}
.bars .bl{font-size:11.5px;color:var(--mut);font-weight:600;white-space:nowrap}
.frow{display:grid;grid-template-columns:130px 1fr 44px;gap:12px;align-items:center;padding:7px 0;font-size:13.5px}
.frow .fl{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.frow .ftrack{height:12px;background:#eef1f7;border-radius:7px;overflow:hidden}
.frow .ffill{height:100%;border-radius:7px;min-width:3px}
.frow .fc{font-weight:800;text-align:right}

/* ---------- timeline / dialer / disposition ---------- */
.tl{position:relative;margin:6px 0 0;padding-left:22px}
.tl:before{content:'';position:absolute;left:6px;top:8px;bottom:8px;width:2px;background:var(--line)}
.tl .ev{position:relative;padding:10px 0 10px 6px;border-bottom:1px dashed var(--line2)}
.tl .ev:last-child{border-bottom:0}
.tl .ev:before{content:'';position:absolute;left:-21px;top:16px;width:10px;height:10px;border-radius:50%;background:var(--primary);box-shadow:0 0 0 3px var(--primary-soft)}
.tl .ev .when{color:var(--mut);font-size:12.5px}
.statuschips{display:flex;flex-wrap:wrap;gap:8px}
.statuschips label{margin:0}
.statuschips input{display:none}
.statuschips span{display:inline-block;padding:10px 16px;border:2px solid var(--line);border-radius:24px;font-weight:700;cursor:pointer;background:#fff;font-size:14px}
.statuschips input:checked+span{border-color:var(--primary-d);background:var(--primary-soft);color:var(--primary-d)}
.quickchips{display:flex;flex-wrap:wrap;gap:7px;margin-top:7px}
.quickchips button{background:#f1f5f9;border:1px solid var(--line);border-radius:16px;padding:7px 12px;font-size:13px;cursor:pointer;font-weight:600;font-family:inherit}
.quickchips button:hover{border-color:var(--primary);color:var(--primary-d)}
.bigcall{text-align:center;padding:30px 12px}
.bigcall .num{font-size:32px;font-weight:800;letter-spacing:.5px;margin:10px 0 4px}
.dialer-hero{background:linear-gradient(135deg,var(--navy),#14532d 130%);color:#fff;border-radius:18px;padding:26px 22px;margin-bottom:16px;box-shadow:var(--shadow-lg)}
.dialer-hero .mut{color:#a7c4b5}
.dialer-hero a{color:#6ee7b7}

/* ---------- auth pages ---------- */
.authwrap{min-height:100vh;display:grid;place-items:center;padding:24px 16px;background:radial-gradient(900px 500px at 15% -10%,rgba(5,150,105,.18),transparent),radial-gradient(800px 480px at 110% 110%,rgba(37,99,235,.16),transparent),var(--bg)}
.authgrid{display:grid;width:min(920px,100%);background:#fff;border:1px solid var(--line);border-radius:20px;overflow:hidden;box-shadow:var(--shadow-lg)}
@media(min-width:840px){.authgrid{grid-template-columns:1.05fr 1fr}}
.authside{display:none;background:linear-gradient(160deg,var(--navy) 20%,#064e3b 130%);color:#dbe7f5;padding:38px 34px}
@media(min-width:840px){.authside{display:flex;flex-direction:column}}
.authside .logo{color:#fff}
.authside h2{color:#fff;font-size:27px;line-height:1.25;margin:34px 0 12px;letter-spacing:-.02em}
.authside p{color:#a9bedd;font-size:14.5px;margin:0 0 22px}
.authfeat{display:flex;gap:12px;align-items:flex-start;margin-bottom:16px;font-size:14px}
.authfeat .fic{width:34px;height:34px;border-radius:10px;background:rgba(255,255,255,.1);display:flex;align-items:center;justify-content:center;flex:none;color:#6ee7b7}
.authfeat b{color:#fff;display:block;font-size:14.5px}
.authside .foot{margin-top:auto;color:#7d90b5;font-size:12.5px}
.authcard{padding:34px 32px}
.authcard h1{font-size:23px}
.loginwrap{max-width:420px;margin:7vh auto;padding:0 16px;width:100%}

/* ---------- info popover ---------- */
.infobtn{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:50%;background:var(--blue-soft);color:#075985;border:1.5px solid #bfdbfe;font-size:12.5px;font-weight:800;font-style:normal;cursor:pointer;vertical-align:2px;margin-left:6px;padding:0;line-height:1;flex:none}
.infobtn:hover{background:#dbeafe}
.infobox{display:block;background:#f0f9ff;border:1px solid #bae6fd;color:#0c4a6e;border-radius:10px;padding:10px 12px;font-size:13.5px;font-weight:500;line-height:1.55;margin:8px 0;text-transform:none;letter-spacing:normal}
.infobox[hidden]{display:none}
@media(max-width:640px){.kv{grid-template-columns:112px 1fr}.frow{grid-template-columns:96px 1fr 38px}.authcard{padding:26px 20px}.topbar .who .nm,.topbar .who small{display:none}}
`;

// Small circular "i" button + hidden explanation box, toggled by the shared
// click handler injected in page()/superPage(). Additive only.
function info(text) {
  return `<span class="infowrap"><button type="button" class="infobtn" aria-label="More information" title="What is this?">i</button><span class="infobox" hidden>${esc(text)}</span></span>`;
}

const INFO_JS = `document.addEventListener('click',function(e){var t=e.target;var b=(t&&t.closest)?t.closest('.infobtn'):null;if(!b)return;e.preventDefault();var w=b.parentElement;var box=w?w.querySelector('.infobox'):null;if(box)box.hidden=!box.hidden;});`;

// Inline SVG icons (stroke style, 24 viewBox) — no icon font, no emoji chrome.
const ICONS = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M9.5 21v-6h5v6"/>',
  leads: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5"/><path d="M16 5.2a3.5 3.5 0 0 1 0 5.9M18.5 15.4c1.6.7 2.7 2.2 3 4.6"/>',
  dialer: '<path d="M5 4h4l2 5-2.5 1.5a12 12 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2Z"/>',
  followups: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9 2.5h6"/>',
  pending: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  recordings: '<rect x="9" y="2.5" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  team: '<circle cx="12" cy="12" r="2"/><path d="M7.5 7.5a6.4 6.4 0 0 0 0 9M16.5 7.5a6.4 6.4 0 0 1 0 9M4.6 4.6a10.5 10.5 0 0 0 0 14.8M19.4 4.6a10.5 10.5 0 0 1 0 14.8"/>',
  reports: '<path d="M4 20V10M10 20V4M16 20v-8M21 20H3"/>',
  lost: '<path d="M12 3v18M5 8l14 8M19 8 5 16M12 3l-2 2.5M12 3l2 2.5M12 21l-2-2.5M12 21l2-2.5"/>',
  import: '<path d="M12 16V4M6.5 9.5 12 4l5.5 5.5"/><path d="M4 20h16"/>',
  templates: '<path d="M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5Z"/><path d="M8.5 11h.01M12 11h.01M15.5 11h.01"/>',
  settings: '<circle cx="12" cy="12" r="3.2"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2Z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20.5 20.5-4.6-4.6"/>',
  check: '<path d="m4.5 12.5 5 5 10-11"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-8M21 20H3"/>',
  phone: '<path d="M5 4h4l2 5-2.5 1.5a12 12 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2Z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  inbox: '<path d="M3 13h5l2 3h4l2-3h5"/><path d="M5 5h14l2 8v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-6Z"/>',
};
function icon(name, size = 20) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ICONS.home}</svg>`;
}

function initials(name) {
  return String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('') || '?';
}
function avatar(name, cls = '') {
  return `<span class="avatar ${cls}" aria-hidden="true">${esc(initials(name))}</span>`;
}

// Page header: title + subtitle on the left, action buttons on the right.
function pageHead(title, sub = '', actionsHtml = '') {
  return `<div class="pagehead"><div class="ph-main"><h1>${title}</h1>${sub ? `<p class="sub">${sub}</p>` : ''}</div>${actionsHtml ? `<div class="ph-actions">${actionsHtml}</div>` : ''}</div>`;
}

// Friendly empty state for lists with no rows.
function emptyState(iconName, title, msg = '', actionHtml = '') {
  return `<div class="empty"><span class="eic">${icon(iconName, 30)}</span><h3>${title}</h3>${msg ? `<p>${msg}</p>` : ''}${actionHtml}</div>`;
}

function badgesFor(user) {
  const d = getDb();
  const today = istDate();
  const [t0, t1] = istDayRange(today);
  let fu = 0, pending = 0;
  if (user) {
    fu = d.prepare('SELECT COUNT(*) c FROM follow_ups WHERE user_id=? AND done=0 AND due_at<?').get(user.id, t1).c;
    pending = d.prepare("SELECT COUNT(*) c FROM calls WHERE user_id=? AND state='started'").get(user.id).c;
  }
  return { fu, pending };
}

function navSections(user) {
  const main = [
    ['/', 'home', 'Dashboard', 'home'],
    ['/leads', 'leads', 'Leads', 'leads'],
    ['/dialer', 'dialer', 'Auto Dialer', 'dialer'],
    ['/followups', 'followups', 'Follow-ups', 'followups'],
    ['/pending', 'pending', 'Dispositions', 'pending'],
    ['/recordings', 'recordings', 'Recordings', 'recordings'],
  ];
  const manage = [];
  if (user && (user.role === 'manager' || user.role === 'admin')) {
    manage.push(['/team', 'team', 'Live Team', 'team'], ['/reports', 'reports', 'Reports', 'reports'], ['/lost', 'lost', 'Lost Leads', 'lost']);
  }
  manage.push(['/import', 'import', 'Import Leads', 'import']);
  if (user && (user.role === 'admin' || user.role === 'manager')) manage.push(['/templates', 'templates', 'WA Templates', 'templates']);
  if (user && user.role === 'admin') manage.push(['/settings', 'settings', 'Settings', 'settings']);
  return [['Main', main], ['Manage', manage]];
}

function page(req, { title, body, active = '' }) {
  const user = req.user;
  const flash = req.session ? req.session.flash : null;
  if (req.session) req.session.flash = null;
  const b = user ? badgesFor(user) : { fu: 0, pending: 0 };
  let wsName = '';
  if (user) {
    try { const w = getDb().prepare('SELECT name FROM workspaces WHERE id=?').get(user.workspace_id); wsName = w ? w.name : ''; } catch (e) { /* layout must never break a page */ }
  }
  const badge = (key) => (key === 'followups' && b.fu ? `<span class="bdg">${b.fu}</span>` : key === 'pending' && b.pending ? `<span class="bdg">${b.pending}</span>` : '');
  const sidebar = user ? `<aside class="sidebar">
<a class="logo" href="/"><span class="dot">A</span>All CRM</a>
<div class="wsname">${esc(wsName || 'Workspace')}</div>
${navSections(user).map(([sec, items]) => `<div class="side-sec">${sec}</div>${items.map(([href, ic, label, key]) => `<a href="${href}" class="${active === key ? 'on' : ''}">${icon(ic)}${label}${badge(key)}</a>`).join('')}`).join('')}
<div class="side-foot"><b>${esc(user.name)}</b><br>${esc(user.role)} · ${esc(user.email)}</div>
</aside>` : '';
  const bottom = [
    ['/', 'home', 'Home', 'home', 0],
    ['/leads', 'leads', 'Leads', 'leads', 0],
    ['/dialer', 'dialer', 'Dialer', 'dialer', 0],
    ['/followups', 'followups', 'Follow-up', 'followups', b.fu],
    ['/pending', 'pending', 'Pending', 'pending', b.pending],
  ];
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)} · All CRM</title>
<meta name="theme-color" content="#0c1a33">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="All CRM">
<link rel="manifest" href="/manifest.json">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/icon-192.png">
<style>${CSS}</style></head><body>
${user ? `${sidebar}<div class="topbar"><a class="logo" href="/"><span class="dot">A</span>All CRM</a>
<form class="topsearch" method="get" action="/leads" role="search">${icon('search', 18)}<input type="search" name="q" placeholder="Search leads by name or mobile…" aria-label="Search leads"></form>
<div class="sp"></div>
<div class="who"><div><span class="nm">${esc(user.name)}</span><small>${esc(user.role)}</small></div>${avatar(user.name)}</div>
<form method="post" action="/logout" style="margin:0"><button class="btn sm ghost" type="submit">Logout</button></form></div>
<nav class="bottomnav">${bottom.map(([href, ic, label, key, n]) => `<a href="${href}" class="${active === key ? 'on' : ''}"><span class="ic">${icon(ic, 22)}</span>${label}${n ? `<span class="bdg">${n}</span>` : ''}</a>`).join('')}</nav>` : ''}
<main class="main" ${user ? '' : 'style="padding:0;max-width:none;margin:0"'}>
${flash ? `<div class="flash ${flash.type === 'err' ? 'err' : 'ok'}">${esc(flash.msg)}</div>` : ''}
${body}
</main>
<script>if('serviceWorker' in navigator){navigator.serviceWorker.register('/sw.js').catch(function(){})}
${INFO_JS}</script>
</body></html>`;
}

function statusChip(st) {
  if (!st) return '<span class="chip" style="background:#94a3b8">No Status</span>';
  return `<span class="chip" style="background:${esc(st.color)}">${esc(st.name)}</span>`;
}

module.exports = { page, statusChip, CSS, info, INFO_JS, icon, avatar, pageHead, emptyState };
