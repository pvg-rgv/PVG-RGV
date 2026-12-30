const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getMessaging } = require('firebase-admin/messaging');
const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');

const saPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH || path.join(__dirname, '..', 'serviceAccountKey.json');
const serviceAccount = JSON.parse(fs.readFileSync(saPath, 'utf8'));
initializeApp({ credential: cert(serviceAccount) });
const db = getFirestore();
const messaging = getMessaging();
const APP_URL = process.env.APP_URL || 'https://pvg-rgv.web.app';
const TZ = 'America/Chicago';
const GMAIL_USER = process.env.GMAIL_USER || 'pvgrgv@gmail.com';
const GMAIL_PASS = process.env.GMAIL_APP_PASSWORD || '';
const RESEND_KEY = process.env.RESEND_API_KEY || '';

let mailer = null;
if (GMAIL_USER && GMAIL_PASS) {
  mailer = nodemailer.createTransport({ service: 'gmail', auth: { user: GMAIL_USER, pass: GMAIL_PASS } });
}

function chicagoParts() {
  const now = new Date();
  const dateStr = now.toLocaleDateString('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', hour12: false }).format(now));
  return { today: dateStr, hour };
}
function parseDate(s) { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); }
function daysBetween(a, b) { return Math.round((parseDate(b) - parseDate(a)) / 86400000); }
function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}
function fmtRange(s, e) {
  const [ys, ms, ds] = s.split('-').map(Number);
  const [ye, me, de] = e.split('-').map(Number);
  const a = new Date(Date.UTC(ys, ms - 1, ds));
  const b = new Date(Date.UTC(ye, me - 1, de));
  const opt = { month: 'short', day: 'numeric', timeZone: 'UTC' };
  return a.toLocaleDateString('en-US', opt) + ' – ' + b.toLocaleDateString('en-US', opt);
}
function safeId(s) { return String(s).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 400); }
function tokensOf(entity) {
  if (!entity || !entity.fcmTokens) return [];
  return Object.values(entity.fcmTokens).map(v => (typeof v === 'string' ? v : (v && v.token) || '')).filter(Boolean);
}
function emailOf(entity) { return (entity && entity.email || '').trim(); }
function emailLangOf(entity, fallback) {
  if (entity && entity.emailLang) return entity.emailLang;
  if (entity && entity.monoLang === 'es') return 'es';
  return fallback || 'en';
}
function buildEmailHtml({ title, body, buttonLabel, lang }) {
  const dir = lang === 'es' ? 'es' : 'en';
  return `<!DOCTYPE html><html lang="${dir}"><body style="margin:0;padding:0;background:#f5f7fa;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;">
  <div style="max-width:520px;margin:24px auto;background:#fff;border-radius:16px;overflow:hidden;border:1px solid #e5e0d8;">
    <div style="background:#1E6F50;color:#fff;padding:20px 24px;font-weight:800;font-size:18px;">PVG Scheduler — RGV</div>
    <div style="padding:24px;color:#1A1D20;">
      <h2 style="margin:0 0 12px;font-size:20px;">${title}</h2>
      <p style="margin:0 0 20px;color:#4A5568;line-height:1.5;">${body}</p>
      <a href="${APP_URL}" style="display:inline-block;background:#1E6F50;color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:10px;">${buttonLabel}</a>
    </div>
    <div style="padding:16px 24px;background:#faf8f5;color:#8A9098;font-size:12px;">PVG Scheduler · Rio Grande Valley · <a href="${APP_URL}" style="color:#1D63B8;">Open app</a></div>
  </div></body></html>`;
}
async function sendEmail({ to, subject, html }) {
  if (!to) return false;
  try {
    if (mailer) {
      await mailer.sendMail({ from: `PVG Scheduler <${GMAIL_USER}>`, to, subject, html });
      return true;
    }
    if (RESEND_KEY) {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: `PVG Scheduler <${GMAIL_USER}>`, to: [to], subject, html })
      });
      return res.ok;
    }
  } catch (e) { console.error('sendEmail failed:', e.message); }
  return false;
}
async function sendPush(tokens, title, body, data) {
  if (!tokens || !tokens.length) return { ok: 0, fail: 0 };
  try {
    const res = await messaging.sendEachForMulticast({
      tokens,
      notification: { title, body },
      data: Object.assign({ url: APP_URL }, data || {}),
      webpush: { fcmOptions: { link: APP_URL } }
    });
    return { ok: res.successCount || 0, fail: res.failureCount || 0 };
  } catch (e) { console.error('sendPush failed:', e.message); return { ok: 0, fail: tokens.length }; }
}
async function sendOnce({ docId, userId, type, cityId, shiftId, weekStart, weekLabel, titleEn, titleEs, bodyEn, bodyEs, email, emailLang, tokens, pushData }) {
  const safeDoc = safeId(docId);
  const ref = db.doc('notifications/' + safeDoc);
  const existing = await ref.get();
  if (existing.exists) return false;

  const lang = emailLang || 'en';
  const title = lang === 'es' ? (titleEs || titleEn) : (titleEn || titleEs);
  const body = lang === 'es' ? (bodyEs || bodyEn) : (bodyEn || bodyEs);
  const buttonLabel = lang === 'es' ? 'Abrir PVG Scheduler' : 'Open PVG Scheduler';
  const subject = title;

  let sentEmail = false;
  if (email) {
    sentEmail = await sendEmail({ to: email, subject, html: buildEmailHtml({ title, body, buttonLabel, lang }) });
  }
  const pushRes = await sendPush(tokens, titleEn || title, bodyEn || body, pushData || {});

  await ref.set({
    userId: userId || '',
    type: type || '',
    cityId: cityId || '',
    shiftId: shiftId || '',
    weekStart: weekStart || '',
    weekLabel: weekLabel || '',
    titleEn: titleEn || '',
    titleEs: titleEs || '',
    bodyEn: bodyEn || '',
    bodyEs: bodyEs || '',
    read: false,
    createdAt: new Date().toISOString(),
    sentEmail,
    sentPush: pushRes.ok > 0,
    pushSuccess: pushRes.ok,
    pushFail: pushRes.fail
  });
  return true;
}
async function dumpCollection(name) {
  const snap = await db.collection(name).get();
  const arr = [];
  snap.forEach(d => { const x = d.data(); x.id = d.id; arr.push(x); });
  return arr;
}

(async () => {
  const { today, hour } = chicagoParts();
  const [configSnap, vols, coords, schedules, declines, reports, adminsSnap] = await Promise.all([
    db.doc('config/main').get(),
    dumpCollection('volunteers'),
    dumpCollection('coordinators'),
    dumpCollection('schedules'),
    dumpCollection('declines'),
    dumpCollection('reports'),
    db.collection('admins').get()
  ]);
  const config = configSnap.exists ? configSnap.data() : {};
  const hospitals = config.hospitals || {};
  const volsById = {}; vols.forEach(v => volsById[v.id] = v);
  const coordsById = {}; coords.forEach(c => coordsById[c.id] = c);
  const declinesMap = {}; declines.forEach(d => { declinesMap[d.shiftId + '_' + d.volId] = d; });
  const reportsMap = {}; reports.forEach(r => { reportsMap[r.id] = r; });
  const admins = [];
  adminsSnap.forEach(d => { const x = d.data(); x.id = x.email || d.id; x.email = x.email || d.id; admins.push(x); });

  const cityHosp = (cityId) => {
    const arr = hospitals[cityId] || [];
    return arr.map(h => typeof h === 'string' ? h : (h.name || '')).filter(Boolean).join(' / ') || cityId;
  };
  const coordsForCity = (cityId) => coords.filter(c => c.cities && c.cities.indexOf(cityId) !== -1);

  let sentCount = 0;
  const morningWindow = hour >= 8 && hour <= 10;
  const cadences = { 28: '4w', 14: '2w', 7: '1w', 1: '1d' };

  for (const s of schedules) {
    if (!s.weekStart) continue;
    const pids = Array.isArray(s.pairIds) ? s.pairIds : [];
    const weekLabel = s.weekLabel || (s.weekStart + ' – ' + addDays(s.weekStart, 6));
    const hosp = cityHosp(s.cityId);

    // 1. Time-based reminders (4w / 2w / 1w / 1d) during morning window
    if (s.status === 'approved' && morningWindow) {
      const diff = daysBetween(today, s.weekStart);
      const cadence = cadences[diff];
      if (cadence) {
        for (const vid of pids) {
          if (declinesMap[s.id + '_' + vid]) continue;
          const v = volsById[vid];
          if (!v || !v.active) continue;
          const partnerId = pids.find(id => id !== vid);
          const pv = partnerId ? volsById[partnerId] : null;
          const partnerName = pv ? pv.name : '—';
          const cadenceMap = {
            '4w': { en: '4 weeks before your shift', es: '4 semanas antes de tu turno' },
            '2w': { en: '2 weeks before your shift', es: '2 semanas antes de tu turno' },
            '1w': { en: '1 week before your shift', es: '1 semana antes de tu turno' },
            '1d': { en: '1 day before your shift', es: '1 día antes de tu turno' }
          }[cadence];
          const titleEn = 'PVG reminder: ' + cadenceMap.en;
          const titleEs = 'Recordatorio PVG: ' + cadenceMap.es;
          const bodyEn = `${weekLabel}. Partner: ${partnerName}. Hospitals: ${hosp}. Please confirm in the app.`;
          const bodyEs = `${weekLabel}. Compañero: ${partnerName}. Hospitales: ${hosp}. Por favor confirma en la app.`;
          const ok = await sendOnce({
            docId: `rem_${cadence}_${s.id}_${vid}`,
            userId: vid, type: 'reminder_' + cadence, cityId: s.cityId, shiftId: s.id, weekStart: s.weekStart, weekLabel,
            titleEn, titleEs, bodyEn, bodyEs,
            email: emailOf(v), emailLang: emailLangOf(v), tokens: tokensOf(v), pushData: { type: 'reminder_' + cadence, shiftId: s.id }
          });
          if (ok) sentCount++;
        }
      }
    }

    // 2. Shift approved / assigned
    if (s.status === 'approved') {
      for (const vid of pids) {
        const v = volsById[vid];
        if (!v || !v.active) continue;
        const partnerId = pids.find(id => id !== vid);
        const pv = partnerId ? volsById[partnerId] : null;
        const partnerName = pv ? pv.name : '—';
        const ok = await sendOnce({
          docId: `evt_assigned_${s.id}_${vid}`,
          userId: vid, type: 'assigned', cityId: s.cityId, shiftId: s.id, weekStart: s.weekStart, weekLabel,
          titleEn: "You've been assigned a PVG shift",
          titleEs: 'Se te ha asignado un turno de PVG',
          bodyEn: `${weekLabel}. Partner: ${partnerName}. Hospitals: ${hosp}.`,
          bodyEs: `${weekLabel}. Compañero: ${partnerName}. Hospitales: ${hosp}.`,
          email: emailOf(v), emailLang: emailLangOf(v), tokens: tokensOf(v), pushData: { type: 'assigned', shiftId: s.id }
        });
        if (ok) sentCount++;
      }
    }

    // 3. Presented to coordinator (pending_approval)
    if (s.status === 'pending_approval') {
      const cityCoords = coordsForCity(s.cityId);
      const pairKey = pids.slice().sort().join('_');
      const pnames = pids.map(id => (volsById[id] && volsById[id].name) || id).join(' + ');
      for (const c of cityCoords) {
        const ok = await sendOnce({
          docId: `evt_presented_${s.id}_${pairKey}_${c.id}`,
          userId: c.id, type: 'coordinator_approval', cityId: s.cityId, shiftId: s.id, weekStart: s.weekStart, weekLabel,
          titleEn: 'Schedule needs your approval',
          titleEs: 'Horario necesita tu aprobación',
          bodyEn: `${weekLabel} — ${pnames}. Open Approvals to review.`,
          bodyEs: `${weekLabel} — ${pnames}. Abre Aprobaciones para revisar.`,
          email: emailOf(c), emailLang: emailLangOf(c), tokens: tokensOf(c), pushData: { type: 'coordinator_approval', shiftId: s.id }
        });
        if (ok) sentCount++;
      }
    }

    // 4. Claims requested
    if (s.claimRequests) {
      const claimIds = Object.keys(s.claimRequests);
      const cityCoords = coordsForCity(s.cityId);
      for (const cvid of claimIds) {
        const cv = volsById[cvid];
        const cname = cv ? cv.name : cvid;
        for (const c of cityCoords.concat(admins)) {
          const ok = await sendOnce({
            docId: `evt_claim_${s.id}_${cvid}_${c.id}`,
            userId: c.id, type: 'claim_request', cityId: s.cityId, shiftId: s.id, weekStart: s.weekStart, weekLabel,
            titleEn: 'New volunteer claim request',
            titleEs: 'Nueva solicitud de voluntario',
            bodyEn: `${cname} requested ${weekLabel}.`,
            bodyEs: `${cname} solicitó ${weekLabel}.`,
            email: emailOf(c), emailLang: emailLangOf(c), tokens: tokensOf(c), pushData: { type: 'claim_request', shiftId: s.id }
          });
          if (ok) sentCount++;
        }
      }
    }

    // 5. Declines / partner declined
    for (const vid of pids) {
      if (!declinesMap[s.id + '_' + vid]) continue;
      const dv = volsById[vid];
      const dname = dv ? dv.name : vid;
      const cityCoords = coordsForCity(s.cityId);
      for (const c of cityCoords) {
        const ok = await sendOnce({
          docId: `evt_decline_${s.id}_${vid}_${c.id}`,
          userId: c.id, type: 'decline', cityId: s.cityId, shiftId: s.id, weekStart: s.weekStart, weekLabel,
          titleEn: 'Volunteer declined — replacement needed',
          titleEs: 'Voluntario rechazó — necesita reemplazo',
          bodyEn: `${dname} declined ${weekLabel}.`,
          bodyEs: `${dname} rechazó ${weekLabel}.`,
          email: emailOf(c), emailLang: emailLangOf(c), tokens: tokensOf(c), pushData: { type: 'decline', shiftId: s.id }
        });
        if (ok) sentCount++;
      }
      const partnerId = pids.find(id => id !== vid);
      if (partnerId) {
        const pv = volsById[partnerId];
        if (pv && pv.active) {
          const ok = await sendOnce({
            docId: `evt_partner_declined_${s.id}_${vid}_${partnerId}`,
            userId: partnerId, type: 'partner_declined', cityId: s.cityId, shiftId: s.id, weekStart: s.weekStart, weekLabel,
            titleEn: 'Your PVG partner declined',
            titleEs: 'Tu compañero de PVG rechazó',
            bodyEn: `${dname} declined ${weekLabel}. Your coordinator will assign a replacement.`,
            bodyEs: `${dname} rechazó ${weekLabel}. Tu coordinador asignará un reemplazo.`,
            email: emailOf(pv), emailLang: emailLangOf(pv), tokens: tokensOf(pv), pushData: { type: 'partner_declined', shiftId: s.id }
          });
          if (ok) sentCount++;
        }
      }
    }

    // 6. End-of-week report checks
    if (s.weekEnd && s.weekEnd < today && !reportsMap[s.id]) {
      const since = daysBetween(s.weekEnd, today);
      const cityCoords = coordsForCity(s.cityId);
      if (since <= 1) {
        for (const vid of pids) {
          const v = volsById[vid];
          if (!v || !v.active) continue;
          const ok = await sendOnce({
            docId: `evt_report_pending_${s.id}_${vid}`,
            userId: vid, type: 'report_pending', cityId: s.cityId, shiftId: s.id, weekStart: s.weekStart, weekLabel,
            titleEn: 'Please submit your end-of-week report',
            titleEs: 'Por favor envía tu reporte de fin de semana',
            bodyEn: `Report pending for ${weekLabel}.`,
            bodyEs: `Reporte pendiente para ${weekLabel}.`,
            email: emailOf(v), emailLang: emailLangOf(v), tokens: tokensOf(v), pushData: { type: 'report_pending', shiftId: s.id }
          });
          if (ok) sentCount++;
        }
      } else {
        for (const c of cityCoords.concat(admins)) {
          const ok = await sendOnce({
            docId: `evt_report_missing_${s.id}_${c.id}`,
            userId: c.id, type: 'report_missing', cityId: s.cityId, shiftId: s.id, weekStart: s.weekStart, weekLabel,
            titleEn: 'Weekly report missing',
            titleEs: 'Reporte semanal faltante',
            bodyEn: `No report submitted for ${weekLabel}.`,
            bodyEs: `No se envió reporte para ${weekLabel}.`,
            email: emailOf(c), emailLang: emailLangOf(c), tokens: tokensOf(c), pushData: { type: 'report_missing', shiftId: s.id }
          });
          if (ok) sentCount++;
        }
      }
    }

    // 7. Report submitted
    if (reportsMap[s.id]) {
      const cityCoords = coordsForCity(s.cityId);
      for (const c of cityCoords) {
        const ok = await sendOnce({
          docId: `evt_report_submitted_${s.id}_${c.id}`,
          userId: c.id, type: 'report_submitted', cityId: s.cityId, shiftId: s.id, weekStart: s.weekStart, weekLabel,
          titleEn: 'Weekly report submitted',
          titleEs: 'Reporte semanal enviado',
          bodyEn: `Report received for ${weekLabel}.`,
          bodyEs: `Reporte recibido para ${weekLabel}.`,
          email: emailOf(c), emailLang: emailLangOf(c), tokens: tokensOf(c), pushData: { type: 'report_submitted', shiftId: s.id }
        });
        if (ok) sentCount++;
      }
    }
  }

  // ============ SCANNER FOR APP-CREATED NOTIFICATIONS ============
  const adminByEmail = {};
  admins.forEach(a => { adminByEmail[(a.email || a.id || '').toLowerCase()] = a; });
  const allNotifs = await db.collection('notifications').get();
  let scannedSent = 0;
  for (const doc of allNotifs.docs) {
    const n = doc.data();
    if (n.sentPush !== undefined || n.processedAt) continue;
    if (n.dismissed) continue;
    if (n.expiresAt && n.expiresAt < today) continue;
    const uid = String(n.userId || '').toLowerCase();
    if (!uid) continue;
    const user = volsById[uid] || coordsById[uid] || adminByEmail[uid];
    if (!user) continue;
    const tokens = tokensOf(user);
    const email = emailOf(user);
    const lang = emailLangOf(user, 'en');
    const title = lang === 'es' ? (n.titleEs || n.titleEn || 'PVG Scheduler') : (n.titleEn || n.titleEs || 'PVG Scheduler');
    const body = lang === 'es' ? (n.bodyEs || n.bodyEn || '') : (n.bodyEn || n.bodyEs || '');
    let pushOk = 0;
    if (tokens.length) {
      try {
        const res = await messaging.sendEachForMulticast({
          tokens,
          notification: { title: n.titleEn || title, body: n.bodyEn || body },
          data: { type: String(n.type||''), shiftId: String(n.shiftId||''), url: APP_URL },
          webpush: { fcmOptions: { link: APP_URL } }
        });
        pushOk = res.successCount || 0;
      } catch (e) { console.error('scan push fail:', e.message); }
    }
    let emailSent = false;
    if (email) {
      emailSent = await sendEmail({
        to: email,
        subject: title,
        html: buildEmailHtml({ title, body, buttonLabel: lang === 'es' ? 'Abrir PVG Scheduler' : 'Open PVG Scheduler', lang })
      });
    }
    await doc.ref.update({
      sentPush: pushOk > 0,
      sentEmail: emailSent,
      pushSuccess: pushOk,
      pushFail: tokens.length - pushOk,
      processedAt: new Date().toISOString()
    });
    scannedSent++;
  }
  if (scannedSent > 0) console.log('Processed ' + scannedSent + ' app-created notifications');
  
  console.log(`Notifications run complete (${today} ${hour}:00 Chicago). Sent/queued: ${sentCount}`);
})().catch(err => { console.error(err); process.exit(1); });