// scripts/reset-password.js
// Usage: node scripts/reset-password.js <coordId> "<new-password>"
// Example: node scripts/reset-password.js c001 "MyNewPass123"
const path = require('path');
const admin = require('firebase-admin');
const serviceAccount = require(path.join(__dirname, 'serviceAccountKey.json'));

admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });

const coordId = process.argv[2];
const newPassword = process.argv[3];
if (!coordId || !newPassword) {
  console.error('Usage: node scripts/reset-password.js <coordId> "<new-password>"');
  process.exit(1);
}
if (newPassword.length < 6) { console.error('Password must be at least 6 chars'); process.exit(1); }

const authEmail = coordId + '@pvgrgv.invalid';
admin.auth().getUserByEmail(authEmail)
  .then(user => admin.auth().updateUser(user.uid, { password: newPassword }))
  .then(() => { console.log('Password updated for ' + coordId + ' (' + authEmail + ')'); process.exit(0); })
  .catch(err => { console.error('Failed:', err.message); process.exit(1); });