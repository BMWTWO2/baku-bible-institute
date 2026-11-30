// Letter / page-item notices: queue-only Outbox rows, opening rotation, dedupe, no backfill, auto-send off.
// Throwaway local DB only — never the live DB, nothing is sent.
// Run: node test/letter-notice.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const step = m => console.log('✓', m);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bbi-letter-unit-'));
process.env.DB_PATH = path.join(dir, 'bbi.sqlite');
delete process.env.DATABASE_URL;
delete process.env.LETTER_POSTED_AUTO_SEND;
process.env.EMAIL_SENDING_ENABLED = 'true'; // even with sending on, notices stay pending unless the auto-send flag is on
process.env.NODE_ENV = 'test';

const db = require('../src/db');
const letters = require('../src/letters');
const hw = require('../src/homework');
const outbox = require('../src/outbox');
const bcrypt = require('bcryptjs');

const banned = [/Hörmətli\s/i, /Bakı Müqəddəs Kitab İnstitutunda oxuduğunuz üçün təşəkkür edirik/];
for (const fn of letters.OPENINGS) {
  const text = fn('Aysel');
  for (const re of banned) assert.doesNotMatch(text, re);
  assert.match(text, /^Aysel,/);
}
assert.equal(new Set(letters.OPENINGS.map(fn => fn('Aysel'))).size, letters.OPENINGS.length);
step('opening pool is distinct, first-person, and avoids old templates');

const hash = bcrypt.hashSync('TestStudent2026!', 8);
db.prepare("INSERT INTO users (email, password_hash, role, name) VALUES (?,?, 'student', 'Aysel Test')").run('aysel@test.invalid', hash);
const uid = db.prepare("SELECT id FROM users WHERE email='aysel@test.invalid'").get().id;
const sid = db.prepare("INSERT INTO students (user_id, name, email, status) VALUES (?,?, 'aysel@test.invalid', 'active')").run(uid, 'Aysel Test').lastInsertRowid;
const cid = db.prepare("INSERT INTO courses (code, title, title_az) VALUES ('THG 101', 'Theology of Grace', 'Lütf teologiyası')").run().lastInsertRowid;
const sec = db.prepare("INSERT INTO sections (course_id, term) VALUES (?, 'Fall 2026')").run(cid).lastInsertRowid;
db.prepare('INSERT INTO enrollments (student_id, section_id) VALUES (?,?)').run(sid, sec);

// Pre-existing letter must not be backfilled when the module is already loaded / on later posts of other letters.
db.prepare("INSERT INTO student_letters (student_id, kind, title, body_az, posted_by, posted_at) VALUES (?, 'letter', 'Old letter', 'Köhnə məktub.', 'staff', '2026-11-01 12:00:00')").run(sid);
assert.equal(outbox.counts().pending || 0, 0);
step('existing letters are not backfilled');

const dry = letters.post({ studentId: sid, body_az: 'Sizə yeni məktub yazdım — quru sınaq.', title: 'Dry', kind: 'letter', dry_run: true, by: 'tester' });
assert.equal(dry.ok, true); assert.equal(dry.dry_run, true); assert.equal(dry.sent, false);
assert.match(dry.would_write.notice.text, /Sizə yeni məktub yazdım/);
assert.match(dry.would_write.notice.text, /Aysel, sizə bir neçə sətir yazmaq istədim/);
assert.match(dry.would_write.notice.text_en, /I have written you a new letter/);
assert.match(dry.would_write.notice.text, /Pastor Bruce Wright/);
assert.doesNotMatch(dry.would_write.notice.text, banned[0]);
assert.doesNotMatch(dry.would_write.notice.text, banned[1]);
assert.equal(letters.forStudent(sid).length, 1); // only the pre-existing row
assert.equal(outbox.counts().pending || 0, 0);
assert.equal(letters.autoSendEnabled(), false);
step('dry_run previews Azeri + English and writes nothing');

const posted = letters.post({ studentId: sid, body_az: 'Əziz Aysel, bu sınaq məktubudur.', title: 'Sınaq məktubu', kind: 'letter', by: 'tester' });
assert.equal(posted.ok, true); assert.equal(posted.sent, false); assert.equal(posted.auto_send, false);
assert.equal(posted.notice.queued, true); assert.equal(posted.notice.kind, 'letter_posted'); assert.equal(posted.notice.status, 'pending');
assert.equal(posted.notice.reused, false);
const row = db.prepare('SELECT * FROM email_outbox WHERE id=?').get(posted.notice.id);
assert.equal(row.status, 'pending');
assert.equal(row.kind, 'letter_posted');
assert.equal(row.ref, 'letter:' + posted.id);
assert.match(row.subject, /Yeni məktub: Sınaq məktubu/);
assert.match(row.body_text, /Aysel, sizə bir neçə sətir yazmaq istədim/);
assert.match(row.body_text, /Sizə yeni məktub yazdım/);
assert.match(row.body_text, new RegExp('/telebe#mektub-' + posted.id));
assert.match(row.body_text, /Allah sizinlə olsun/);
assert.doesNotMatch(row.body_text, banned[0]);
assert.doesNotMatch(row.body_text, banned[1]);
assert.equal(outbox.counts().sent || 0, 0);
const visible = letters.forStudent(sid);
assert.equal(visible.length, 2);
assert.equal(visible[0].title, 'Sınaq məktubu');
step('posting a letter queues one pending letter_posted notice and does not send');

const again = letters.queuePageNotice({ to: 'aysel@test.invalid', name: 'Aysel Test', studentId: sid, ref: 'letter:' + posted.id, itemType: 'letter', title: 'Sınaq məktubu' });
assert.equal(again.reused, true); assert.equal(again.id, posted.notice.id);
assert.equal(db.prepare("SELECT COUNT(*) n FROM email_outbox WHERE ref=?").get('letter:' + posted.id).n, 1);
step('re-queue for the same letter ref is deduped');

const second = letters.post({ studentId: sid, body_az: 'İkinci məktub.', kind: 'letter', by: 'tester' });
assert.equal(second.ok, true); assert.equal(second.notice.queued, true);
const row2 = db.prepare('SELECT * FROM email_outbox WHERE id=?').get(second.notice.id);
assert.match(row2.body_text, /Aysel, bu gün sizi düşünürəm/);
assert.notEqual(row2.body_text.split('\n')[0], row.body_text.split('\n')[0]);
step('second letter for the same student uses the next opening');

const msg = letters.post({ studentId: sid, body_az: 'Qısa mesaj.', kind: 'message', by: 'tester' });
assert.equal(msg.notice.kind, 'letter_posted');
const rowm = db.prepare('SELECT * FROM email_outbox WHERE id=?').get(msg.notice.id);
assert.match(rowm.body_text, /Sizin üçün yeni bir mesajım var/);
assert.match(rowm.body_text, /Aysel, ümid edirəm ki, dərsləriniz xoş gedir/);
step('page messages use the same notice kind with a message-specific line');

// Homework return: one homework_returned notice, not also letter_posted; short template; dedupe.
const hid = hw.create({ student: { id: sid, name: 'Aysel Test' }, email: 'aysel@test.invalid', course_code: 'THG 101', title: 'TEST — Abraham', body: 'Mən oxudum.', source: 'web' });
assert.ok(hw.setDraft(hid, { translation_en: 'I read it.', draft_en: 'Good work.', by: 'tester' }));
assert.ok(hw.approve(hid, 'Thank you. Please cite Genesis 12.', 'Pastor Bruce', { raw_score: 10, deduction_points: 0, final_score: 10 }));
const pendingBefore = outbox.counts().pending;
assert.ok(hw.setReturn(hid, 'Təşəkkür edirəm. Yaradılış 12-yə baxın.', 'tester'));
const hwRows = db.prepare("SELECT * FROM email_outbox WHERE ref=?").all('hw:' + hid);
assert.equal(hwRows.length, 1);
assert.equal(hwRows[0].kind, 'homework_returned');
assert.equal(hwRows[0].status, 'pending');
assert.match(hwRows[0].subject, /Tapşırığınıza rəy hazırdır: TEST — Abraham/);
assert.match(hwRows[0].body_text, /Tapşırığınıza rəy yazdım/);
assert.match(hwRows[0].body_text, new RegExp('/telebe#hw-' + hid));
assert.doesNotMatch(hwRows[0].body_text, /Təşəkkür edirəm\. Yaradılış/); // full letter stays on the page, not in the email
assert.doesNotMatch(hwRows[0].body_text, banned[0]);
assert.doesNotMatch(hwRows[0].body_text, banned[1]);
assert.equal(db.prepare("SELECT COUNT(*) n FROM email_outbox WHERE ref=? AND kind='letter_posted'").get('hw:' + hid).n, 0);
assert.equal(outbox.counts().pending, pendingBefore + 1);
assert.equal(hw.setReturn(hid, 'yenə', 'tester'), false);
assert.equal(db.prepare("SELECT COUNT(*) n FROM email_outbox WHERE ref=?").get('hw:' + hid).n, 1);
step('homework return queues one short homework_returned notice, not a second letter_posted');

// If a homework_returned row already exists, queuePageNotice does not add letter_posted.
const extra = letters.queuePageNotice({ to: 'aysel@test.invalid', name: 'Aysel Test', studentId: sid, ref: 'hw:' + hid, itemType: 'letter', title: 'ignored' });
assert.equal(extra.reused, true); assert.equal(extra.id, hwRows[0].id);
assert.equal(db.prepare("SELECT COUNT(*) n FROM email_outbox WHERE ref=?").get('hw:' + hid).n, 1);
step('existing homework_returned notice is reused rather than queuing a second email');

// Auto-send flag off: maybeAutoSend does not send even when EMAIL_SENDING_ENABLED=true.
const noSend = await letters.maybeAutoSend(posted.notice.id, 'tester');
assert.equal(noSend.sent, false);
assert.match(noSend.reason, /LETTER_POSTED_AUTO_SEND is off/);
assert.equal(db.prepare('SELECT status FROM email_outbox WHERE id=?').get(posted.notice.id).status, 'pending');
assert.equal(outbox.counts().sent || 0, 0);
step('auto-send flag defaults off; nothing is sent');

// Student with no email: letter is posted, no outbox row.
const sid2 = db.prepare("INSERT INTO students (name, email, status) VALUES ('Riad Test', NULL, 'active')").run().lastInsertRowid;
const noEm = letters.post({ studentId: sid2, body_az: 'Məktub email olmadan.', by: 'tester' });
assert.equal(noEm.ok, true); assert.equal(noEm.notice.queued, false); assert.equal(noEm.notice.skipped, 'no_email');
assert.equal(letters.forStudent(sid2).length, 1);
assert.equal(db.prepare("SELECT COUNT(*) n FROM email_outbox WHERE to_name='Riad Test'").get().n, 0);
step('letter still posts when the student has no email; no notice is queued');

// --- HTTP e2e against a throwaway server ---
const httpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bbi-letter-http-'));
const dbPath = path.join(httpDir, 'bbi.sqlite');
const PORT = process.env.LETTER_TEST_PORT || '3097';
const BASE = 'http://127.0.0.1:' + PORT;
const ADMIN_EMAIL = 'admin@test.invalid';
const ADMIN_PW = 'TestAdmin2026!';
const ST_EMAIL = 'murad@test.invalid';
const ST_PW = 'TestStudent2026!';
const TOKEN = 'letter-notice-test-token-16';

fs.writeFileSync(path.join(httpDir, 'seed.cjs'), `
process.env.DB_PATH = ${JSON.stringify(dbPath)};
delete process.env.DATABASE_URL;
const db = require(${JSON.stringify(path.join(root, 'src/db.js'))});
const bcrypt = require('bcryptjs');
const ah = bcrypt.hashSync(${JSON.stringify(ADMIN_PW)}, 8);
const sh = bcrypt.hashSync(${JSON.stringify(ST_PW)}, 8);
db.prepare("INSERT INTO users (email, password_hash, role, name) VALUES (?,?, 'admin', 'Test Admin')").run(${JSON.stringify(ADMIN_EMAIL)}, ah);
const uid = db.prepare("INSERT INTO users (email, password_hash, role, name) VALUES (?,?, 'student', 'Murad Test')").run(${JSON.stringify(ST_EMAIL)}, sh).lastInsertRowid;
db.prepare("INSERT INTO students (user_id, name, email, status) VALUES (?,?,?, 'active')").run(uid, 'Murad Test', ${JSON.stringify(ST_EMAIL)});
console.log('seeded');
`);
const seeded = spawnSync(process.execPath, [path.join(httpDir, 'seed.cjs')], { cwd: root, env: { ...process.env, DATABASE_URL: '', NODE_PATH: path.join(root, 'node_modules') }, encoding: 'utf8' });
if (seeded.status !== 0) { console.error(seeded.stdout, seeded.stderr); throw new Error('http seed failed'); }

function start() {
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    env: { ...process.env, PORT, DB_PATH: dbPath, SESSION_SECRET: 'letter-notice-test-secret', DEMO_MODE: 'true', NODE_ENV: 'test', DATABASE_URL: '', EMAIL_SENDING_ENABLED: 'false', HOMEWORK_API_TOKEN: TOKEN, LETTER_POSTED_AUTO_SEND: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  const ready = new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = async () => {
      try { if ((await fetch(BASE + '/healthz')).ok) return resolve(out); } catch {}
      if (Date.now() - t0 > 8000) return reject(new Error('server did not start: ' + out));
      setTimeout(tick, 100);
    };
    tick();
  });
  return { child, ready, logs: () => out };
}
function agent() {
  const jar = {};
  const ck = () => Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
  const req = async (p, opt = {}) => {
    const r = await fetch(BASE + p, { redirect: 'manual', ...opt, headers: { cookie: ck(), ...(opt.headers || {}) } });
    for (const c of r.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    return r;
  };
  const text = async p => (await req(p)).text();
  const csrf = async path => (await text(path)).match(/name="_csrf" value="([^"]+)"/)[1];
  const post = async (path, data, from) => req(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: await csrf(from || '/login'), ...data }) });
  return { req, text, post, login: (email, pw) => post('/login', { email, password: pw }) };
}
const api = (path, body) => fetch(BASE + '/api/homework' + path, { method: 'POST', headers: { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' }, body: JSON.stringify(body) });

const srv = start();
try {
  await srv.ready;
  const admin = agent();
  assert.equal((await admin.login(ADMIN_EMAIL, ADMIN_PW)).status, 302);
  const st = agent();
  assert.equal((await st.login(ST_EMAIL, ST_PW)).status, 302);
  const roster = await admin.text('/admin/students');
  const studentUrl = roster.match(/href="(\/admin\/students\/\d+)"/)[1];

  const dryHttp = await api('/letters', { student_name: 'Murad Test', body_az: 'Quru sınaq məktubu.', title: 'API dry', dry_run: true, by: 'tester' });
  const dryJ = await dryHttp.json();
  assert.equal(dryHttp.status, 200); assert.equal(dryJ.dry_run, true); assert.equal(dryJ.sent, false);
  assert.equal(dryJ.first_name, 'Murad');
  assert.match(JSON.stringify(dryJ), /Sizə yeni məktub yazdım/);
  assert.doesNotMatch(JSON.stringify(dryJ), /@test\.invalid/);
  assert.doesNotMatch(await st.text('/telebe'), /Quru sınaq məktubu/);
  assert.doesNotMatch(await admin.text('/admin/outbox'), /API dry/);
  step('API dry_run previews and writes nothing; no address in the response');

  const form = await admin.post(studentUrl + '/letters', { kind: 'letter', title: 'Kabinet məktubu', body_az: 'Murad, bu məktub kabinetinizdədir.' }, studentUrl);
  assert.equal(form.status, 302);
  const page = await st.text('/telebe');
  assert.match(page, /id="mektub-\d+"/);
  assert.match(page, /Kabinet məktubu/);
  assert.match(page, /bu məktub kabinetinizdədir/);
  const box = await admin.text('/admin/outbox');
  assert.match(box, /letter_posted/);
  assert.match(box, /Yeni məktub: Kabinet məktubu/);
  assert.match(box, /Sizə yeni məktub yazdım/);
  assert.match(box, /pending/);
  assert.doesNotMatch(box, /Hörmətli Murad/);
  step('admin form posts the letter to /telebe and queues a pending Outbox notice');

  const live = await api('/letters', { student_name: 'Murad Test', body_az: 'İkinci API məktubu.', kind: 'message', by: 'tester' });
  const liveJ = await live.json();
  assert.equal(live.status, 200); assert.equal(liveJ.sent, false); assert.equal(liveJ.auto_send_flag, false);
  assert.equal(liveJ.first_name, 'Murad'); assert.equal(liveJ.notice.kind, 'letter_posted'); assert.equal(liveJ.notice.status, 'pending');
  assert.doesNotMatch(JSON.stringify(liveJ), /@test\.invalid/);
  const page2 = await st.text('/telebe');
  assert.match(page2, /İkinci API məktubu/);
  step('API post queues a pending notice, shows the message on /telebe, and sends nothing');
} finally {
  srv.child.kill('SIGTERM');
}

console.log('letter-notice: all checks passed');
