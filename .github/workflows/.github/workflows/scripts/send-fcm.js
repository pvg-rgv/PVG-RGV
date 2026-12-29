const admin = require('firebase-admin');

if(!process.env.FIREBASE_SERVICE_ACCOUNT){
  console.error('FIREBASE_SERVICE_ACCOUNT env var missing');
  process.exit(1);
}
const serviceAccount = JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT, 'base64').toString('utf8'));
admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
const db = admin.firestore();
const messaging = admin.messaging();

async function main(){
  const stateRef = db.doc('config/pushState');
  const stateSnap = await stateRef.get();
  const lastRun = stateSnap.exists && stateSnap.data().lastRun ? stateSnap.data().lastRun : null;
  if(!lastRun){
    await stateRef.set({ lastRun: new Date().toISOString() }, { merge: true });
    console.log('Initialized pushState.lastRun — no sends this run');
    return;
  }
  const snap = await db.collection('notifications')
    .where('createdAt', '>', lastRun)
    .orderBy('createdAt', 'asc')
    .limit(100)
    .get();
  if(snap.empty){ console.log('No new notifications since', lastRun); return; }
  console.log('Processing', snap.size, 'notifications');
  const userDocs = {};
  for(const d of (await db.collection('volunteers').get()).docs) userDocs[d.id] = { path: d.ref.path, data: d.data() };
  for(const d of (await db.collection('coordinators').get()).docs) userDocs[d.id] = { path: d.ref.path, data: d.data() };
  for(const d of (await db.collection('admins').get()).docs) userDocs[d.id.toLowerCase()] = { path: d.ref.path, data: d.data() };
  let sent=0, failed=0, skipped=0;
  for(const doc of snap.docs){
    const n = doc.data();
    const uid = String(n.userId || '').toLowerCase();
    const user = userDocs[uid];
    if(!user){ skipped++; continue; }
    const tokens = Object.keys(user.data.fcmTokens || {});
    if(!tokens.length){ skipped++; continue; }
    const title = n.titleEn || n.titleEs || 'PVG Scheduler';
    const body = n.bodyEn || n.bodyEs || '';
    for(const tokenKey of tokens){
      const td = user.data.fcmTokens[tokenKey];
      const token = td && td.token ? td.token : tokenKey;
      try{
        await messaging.send({
          token: token,
          notification: { title, body },
          data: { type: String(n.type||''), shiftId: String(n.shiftId||''), url: '/' },
          webpush: { fcmOptions: { link: '/' } }
        });
        sent++;
      }catch(e){
        failed++;
        console.warn('send fail', uid, e.code||e.message);
        if(e.code==='messaging/registration-token-not-registered' || e.code==='messaging/invalid-argument'){
          await db.doc(user.path).update({ ['fcmTokens.'+tokenKey]: admin.firestore.FieldValue.delete() }).catch(function(){});
        }
      }
    }
  }
  await stateRef.set({ lastRun: new Date().toISOString(), lastStats: { sent, failed, skipped } }, { merge: true });
  console.log(`Done. Sent: ${sent}, Failed: ${failed}, Skipped: ${skipped}`);
}
main().catch(e => { console.error('FATAL', e); process.exit(1); });
