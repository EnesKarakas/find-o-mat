'use strict';
// Legt einen Admin an oder setzt sein Passwort neu.
//   npm run admin:create -- admin@example.de
// Das Passwort wird verdeckt abgefragt. Ohne Terminal (z. B. in Docker) kann es über
// die Umgebungsvariable ADMIN_PASSWORD übergeben werden.
const readline = require('readline');
const { query, migrate, pool } = require('../src/db');
const { hashPassword } = require('../src/auth');

function askHidden(prompt) {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = s => { if (s.includes(prompt)) rl.output.write(s); else rl.output.write('*'); };
    rl.question(prompt, answer => { rl.close(); process.stdout.write('\n'); resolve(answer); });
  });
}

(async () => {
  const email = (process.argv[2] || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    console.error('Aufruf: npm run admin:create -- admin@example.de');
    process.exitCode = 1;
    return;
  }
  let password = process.env.ADMIN_PASSWORD;
  if (!password) {
    password = await askHidden('Passwort (mind. 12 Zeichen): ');
    const again = await askHidden('Passwort wiederholen: ');
    if (password !== again) { console.error('Die Passwörter stimmen nicht überein.'); process.exitCode = 1; return; }
  }
  if (password.length < 12) { console.error('Das Passwort muss mindestens 12 Zeichen haben.'); process.exitCode = 1; return; }

  await migrate({ log: () => {} });
  const hash = await hashPassword(password);
  const r = await query(
    `INSERT INTO admins (email, password_hash) VALUES ($1, $2)
     ON CONFLICT (email) DO UPDATE SET password_hash = excluded.password_hash
     RETURNING (xmax = 0) AS created`, [email, hash]);
  // Beim Passwortwechsel alle bestehenden Sitzungen beenden
  if (!r.rows[0].created) await query('DELETE FROM admin_sessions WHERE admin_id = (SELECT id FROM admins WHERE email = $1)', [email]);
  console.log(r.rows[0].created ? `Admin ${email} angelegt.` : `Passwort für ${email} geändert.`);
})()
  .catch(e => { console.error(e.message); process.exitCode = 1; })
  .finally(() => pool.end());
