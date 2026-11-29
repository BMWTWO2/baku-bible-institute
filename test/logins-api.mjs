// Token API: create a login for an existing roster student and optionally send the welcome email.
// Throwaway local DB only — never the live DB. Run: node test/logins-api.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'package.json'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bbi-logins-api-'));
const dbPath = path.join(dir, 'bbi.sqlite');
const PORT = process.env.LOGINS_API_TEST_PORT || '3101';
const BASE = 'http://127.0.0.1:' + PORT;
const TOKEN = 'logins-api-test-token16';
const PW = 'LoginsAdmin12!';
const TEST_EMAIL = 'newstudent@test.invalid';

const seed = `process.env.DB_PATH=${JSON.stringify(dbPath)}; delete process.env.DATABASE_URL;
const db=require(${JSON.stringify(path.join(root, 'src/db.js'))});
const h=require('bcryptjs').hashSync(${JSON.stringify(PW)},6);
const tu=db.prepare("INSERT INTO users (email,password_hash,role,name) VALUES ('admin@test.invalid',?,'admin','Test Admin')").run(h).lastInsertRowid;
const t=db.prepare('INSERT INTO teachers (user_id,name) VALUES (?,?)').run(tu,'Test Teacher').lastInsertRowid;
const c=db.prepare("INSERT INTO courses (code,title,title_az) VALUES ('THG 101','Theology of Grace','Lütf İlahiyyatı')").run().lastInsertRowid;
const sec=db.prepare("INSERT INTO sections (course_id,teacher_id,term) VALUES (?,?,'T')").run(c,t).lastInsertRowid;
const s=db.prepare("INSERT INTO students (name,email,status) VALUES ('Elshan Test',NULL,'active')").run().lastInsertRowid;
db.prepare('INSERT INTO enrollments (student_id,section_id) VALUES (?,?)').run(s,sec);
const taken=db.prepare("INSERT INTO users (email,password_hash,role,name) VALUES ('taken@test.invalid',?,'student','Taken')").run(h).lastInsertRowid;
`;
fs.writeFileSync(path.join(dir, 'seed.cjs'), seed);
const sr = spawnSync(process.execPath, [path.join(dir, 'seed.cjs')], { cwd: root, env: { ...process.env, DATABASE_URL: '', NODE_PATH: path.join(root, 'node_modules') }, encoding: 'utf8' });
if (sr.status !== 0) { console.error(sr.stdout, sr.stderr); throw new Error('seed failed'); }

const child = spawn(process.execPath, ['src/server.js'], { cwd: root, env: { ...process.env, PORT, DB_PATH: dbPath, SESSION_SECRET: 'logins-api-test-secret-xx', DEMO_MODE: 'false', NODE_ENV: 'test', DATABASE_URL: '', HOMEWORK_API_TOKEN: TOKEN, EMAIL_SENDING_ENABLED: 'false', SITE_URL: 'https://bakubibleinstitute.org' }, stdio: ['ignore', 'pipe', 'pipe'] });
let out = ''; child.stdout.on('data', d => out += d); child.stderr.on('data', d => out += d);

const api = async (method, p, body) => {
  const r = await fetch(BASE + p, { method, headers: { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, j };
};

try {
  for (let i = 0; ; i++) { try { if ((await fetch(BASE + '/healthz')).ok) break; } catch {} if (i > 80) throw new Error('server did not start: ' + out); await new Promise(r => setTimeout(r, 100)); }
  const db = new (require('better-sqlite3'))(dbPath);
  const sid = db.prepare("SELECT id FROM students WHERE name='Elshan Test'").get().id;

  assert.equal((await fetch(BASE + '/api/logins?student_id=' + sid)).status, 401);
  const noId = await api('GET', '/api/logins'); assert.equal(noId.status, 400);
  const st = await api('GET', '/api/logins?student_id=' + sid);
  assert.equal(st.status, 200); assert.equal(st.j.has_login, false); assert.equal(st.j.email_on_file, false);
  assert.equal(st.j.first_name, 'Elshan'); assert.deepEqual(st.j.courses, ['THG 101']); assert.equal(st.j.welcome, null);
  assert.equal(JSON.stringify(st.j).includes('@'), false);

  assert.equal((await api('POST', '/api/logins', { student_id: sid, email: TEST_EMAIL })).status, 400);
  assert.equal((await api('POST', '/api/logins', { confirmed_by_bruce: true, email: TEST_EMAIL })).status, 400);
  assert.equal((await api('POST', '/api/logins', { confirmed_by_bruce: true, student_id: sid, email: 'not-an-email' })).status, 400);
  assert.equal((await api('POST', '/api/logins', { confirmed_by_bruce: true, student_id: 99999, email: TEST_EMAIL })).status, 404);
  assert.equal((await api('POST', '/api/logins', { confirmed_by_bruce: true, student_id: sid, email: 'taken@test.invalid' })).status, 409);

  const dry = await api('POST', '/api/logins', { confirmed_by_bruce: true, student_id: sid, email: TEST_EMAIL, send_welcome: true, include_nov24_notes: true, dry_run: true });
  assert.equal(dry.status, 200); assert.equal(dry.j.would_create_login, true); assert.equal(dry.j.would_send_welcome, true);
  assert.equal(dry.j.include_nov24_notes, true); assert.equal(db.prepare('SELECT user_id FROM students WHERE id=?').get(sid).user_id, null);
  assert.equal(JSON.stringify(dry.j).includes(TEST_EMAIL), false);

  const created = await api('POST', '/api/logins', { confirmed_by_bruce: true, student_id: sid, email: TEST_EMAIL, send_welcome: true, include_nov24_notes: true, by: 'test' });
  assert.equal(created.status, 502); // sending is switched off; login must still have been created
  assert.equal(created.j.login_created, true); assert.equal(created.j.has_login, true); assert.equal(created.j.welcome_sent, false);
  assert.equal(created.j.email_saved, true); assert.match(created.j.error, /switched off/);
  assert.ok(db.prepare('SELECT user_id FROM students WHERE id=?').get(sid).user_id);
  assert.equal(db.prepare('SELECT email FROM students WHERE id=?').get(sid).email, TEST_EMAIL);
  const w = db.prepare('SELECT * FROM login_welcomes WHERE student_id=?').get(sid);
  assert.ok(w); assert.equal(w.emailed_at, null); assert.ok(String(w.temp_password).length >= 12);
  assert.equal(JSON.stringify(created.j).includes(TEST_EMAIL), false);
  assert.equal(JSON.stringify(created.j).includes(w.temp_password), false);

  const enroll = require(path.join(root, 'src/enroll.js'));
  const mail = enroll.composeWelcome({ name: 'Elshan Test', email: TEST_EMAIL, password: w.temp_password, includeNov24Notes: true });
  assert.match(mail.subject, /giriş məlumatlarınız/);
  assert.match(mail.text, /Hörmətli Elshan,/);
  assert.match(mail.text, /Daxil olan kimi şifrəni dəyişin/);
  assert.match(mail.text, /\/telebe\/sifre|«Şifrə»/);
  assert.match(mail.text, /24 noyabr dərsinin qısa xülasələri/);
  assert.match(mail.text, /https:\/\/bakubibleinstitute.org\/telebe\/xulaseler/);
  assert.match(mail.text, /Pastor Bruce Wright/);
  const plain = enroll.composeWelcome({ name: 'Elshan Test', email: TEST_EMAIL, password: 'x'.repeat(12), includeNov24Notes: false });
  assert.doesNotMatch(plain.text, /24 noyabr/);

  const after = await api('GET', '/api/logins?student_id=' + sid);
  assert.equal(after.j.has_login, true); assert.equal(after.j.email_on_file, true);
  assert.equal(after.j.welcome.sent, false); assert.equal(JSON.stringify(after.j).includes(TEST_EMAIL), false);

  const again = await api('POST', '/api/logins', { confirmed_by_bruce: true, student_id: sid, email: TEST_EMAIL, send_welcome: true });
  assert.equal(again.status, 502); // still pending, send still off; must not create a second login
  assert.equal(again.j.login_created, false); assert.equal(again.j.has_login, true);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM users u JOIN students s ON s.user_id=u.id WHERE s.name='Elshan Test'").get().n, 1);

  const noSend = await api('POST', '/api/logins', { confirmed_by_bruce: true, student_id: sid, email: TEST_EMAIL });
  assert.equal(noSend.status, 409);

  console.log('logins-api: all checks passed');
} finally {
  child.kill('SIGTERM');
  fs.rmSync(dir, { recursive: true, force: true });
}
