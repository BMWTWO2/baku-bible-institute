// Letters and messages posted to a student's page (/telebe).
// When a new letter, message, or returned-homework letter is posted, a short first-person
// Azeri notice is queued in the Outbox as pending. HARD RULE: nothing is sent automatically.
// LETTER_POSTED_AUTO_SEND (default off) is a reserved switch: only if Bruce later explicitly
// approves turning it on, and only if EMAIL_SENDING_ENABLED=true, would a just-queued notice
// be sent. It stays off unless that approval is given. Existing letters are never backfilled.
const db = require('./db');
const outbox = require('./outbox');

db.exec(`CREATE TABLE IF NOT EXISTS student_letters (
  id INTEGER PRIMARY KEY,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'letter' CHECK(kind IN ('letter','message')),
  title TEXT,
  body_az TEXT NOT NULL,
  posted_by TEXT,
  posted_at TEXT DEFAULT CURRENT_TIMESTAMP,
  source_ref TEXT
)`);
db.exec('CREATE INDEX IF NOT EXISTS student_letters_student ON student_letters(student_id)');

const SITE = () => process.env.SITE_URL || process.env.PUBLIC_URL || 'https://bakubibleinstitute.org';
const first = n => String(n || '').split(' ')[0] || 'dostum';
const SIGN = 'Allah sizinlə olsun.\nPastor Bruce Wright';
const KINDS = new Set(['letter', 'message']);
const AUTO_SEND_FLAG = 'LETTER_POSTED_AUTO_SEND';
const autoSendEnabled = () => process.env[AUTO_SEND_FLAG] === 'true';

// Distinct first-person openings. None repeat the old "Hörmətli {Name}" + institute-thanks
// template, and none copy earlier class-notice openings. Rotated per student so the same
// wording is never used twice in a row.
const OPENINGS = [
  n => `${n}, sizə bir neçə sətir yazmaq istədim.`,
  n => `${n}, bu gün sizi düşünürəm.`,
  n => `${n}, ümid edirəm ki, dərsləriniz xoş gedir.`,
  n => `${n}, sizə xoş xəbərim var.`,
  n => `${n}, kabinetinizə qısa bir qeyd buraxdım.`,
  n => `${n}, sizinlə bu xəbəri bölüşməyə şadam.`
];
const OPENINGS_EN = [
  n => `${n}, I wanted to write you a few lines.`,
  n => `${n}, I am thinking of you today.`,
  n => `${n}, I hope your studies are going well.`,
  n => `${n}, I have good news for you.`,
  n => `${n}, I have left a short note in your student page.`,
  n => `${n}, I am glad to share this news with you.`
];

const ITEM = {
  letter: {
    outboxKind: 'letter_posted',
    line: 'Sizə yeni məktub yazdım. O, tələbə kabinetinizdə sizi gözləyir.',
    lineEn: 'I have written you a new letter. It is waiting for you in your student page.',
    subject: title => title ? `Yeni məktub: ${title}` : 'Kabinetinizdə yeni məktubunuz var'
  },
  message: {
    outboxKind: 'letter_posted',
    line: 'Sizin üçün yeni bir mesajım var. O, tələbə kabinetinizdə sizi gözləyir.',
    lineEn: 'I have a new message for you. It is waiting for you in your student page.',
    subject: title => title ? `Yeni mesaj: ${title}` : 'Kabinetinizdə yeni mesajınız var'
  },
  homework: {
    outboxKind: 'homework_returned',
    line: 'Tapşırığınıza rəy yazdım. O, tələbə kabinetinizdə sizi gözləyir.',
    lineEn: 'I have written feedback on your assignment. It is waiting for you in your student page.',
    subject: title => title ? `Tapşırığınıza rəy hazırdır: ${title}` : 'Tapşırığınıza rəy kabinetinizdə hazırdır'
  }
};

const openingKey = studentKey => 'letter_notice_opening:' + String(studentKey || '').trim().toLowerCase();
const lastOpeningIndex = studentKey => {
  const row = db.prepare('SELECT value FROM meta WHERE key=?').get(openingKey(studentKey));
  if (!row) return -1;
  const n = Number(row.value);
  return Number.isInteger(n) && n >= 0 && n < OPENINGS.length ? n : -1;
};
function pickOpening(name, studentKey) {
  const last = lastOpeningIndex(studentKey);
  const index = last < 0 ? 0 : (last + 1) % OPENINGS.length;
  const n = first(name);
  return { index, text: OPENINGS[index](n), textEn: OPENINGS_EN[index](n) };
}
function rememberOpening(studentKey, index) {
  const k = openingKey(studentKey);
  db.prepare('INSERT INTO meta (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(index));
}

function pageHref(itemType, id) {
  if (itemType === 'homework' && id) return `${SITE()}/telebe#hw-${id}`;
  if (id) return `${SITE()}/telebe#mektub-${id}`;
  return `${SITE()}/telebe#mektublar`;
}

function buildTpl({ name, itemType, title, opening, openingEn, href }) {
  const spec = ITEM[itemType] || ITEM.letter;
  const open = opening || pickOpening(name, '').text;
  const openEn = openingEn || '';
  const text = `${open}\n\n${spec.line}\n\nBuradan oxuya bilərsiniz:\n${href}\n\n${SIGN}`;
  const textEn = `${openEn || OPENINGS_EN[0](first(name))}\n\n${spec.lineEn}\n\nYou can read it here:\n${href}\n\nGod be with you.\nPastor Bruce Wright`;
  return { subject: spec.subject(title), text, textEn, kind: spec.outboxKind };
}

function existingNotice(ref) {
  if (!ref) return null;
  return db.prepare(`SELECT id, kind, status, subject FROM email_outbox WHERE ref=? AND status IN ('pending','sent','failed') ORDER BY id DESC LIMIT 1`).get(ref);
}

// Queue a short notice for a page item. Never sends unless maybeAutoSend is called later
// and LETTER_POSTED_AUTO_SEND is on. Dedupes on ref (reuse homework_returned / letter_posted).
function queuePageNotice({ to, name, studentId, ref, itemType, title, href, dry_run } = {}) {
  const type = ITEM[itemType] ? itemType : 'letter';
  const found = existingNotice(ref);
  if (found) return { ok: true, queued: false, reused: true, id: found.id, kind: found.kind, status: found.status, dry_run: !!dry_run, sent: false };
  const email = String(to || '').trim().toLowerCase();
  if (!email) return { ok: true, queued: false, skipped: 'no_email', sent: false, dry_run: !!dry_run };
  const studentKey = studentId != null ? 'id:' + studentId : 'email:' + email;
  const opening = pickOpening(name, studentKey);
  const link = href || pageHref(type, null);
  const tpl = buildTpl({ name, itemType: type, title, opening: opening.text, openingEn: opening.textEn, href: link });
  if (dry_run) return { ok: true, dry_run: true, queued: false, would_queue: { kind: tpl.kind, subject: tpl.subject, text: tpl.text, text_en: tpl.textEn, ref, opening: opening.text }, sent: false, auto_send: autoSendEnabled() };
  const id = outbox.queue({ to: email, name, subject: tpl.subject, text: tpl.text, kind: tpl.kind, ref: ref || null });
  if (id) rememberOpening(studentKey, opening.index);
  return { ok: true, queued: !!id, reused: false, id: id || null, kind: tpl.kind, status: id ? 'pending' : null, subject: tpl.subject, sent: false, skipped: id ? undefined : 'not_queued' };
}

async function maybeAutoSend(outboxId, by) {
  if (!outboxId) return { sent: false, reason: 'no outbox id' };
  if (!autoSendEnabled()) return { sent: false, reason: 'LETTER_POSTED_AUTO_SEND is off' };
  const r = await outbox.send(outboxId, by || 'letter-auto');
  return { sent: !!r.ok, error: r.error || null };
}

const now = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const forStudent = studentId => db.prepare(`SELECT id, kind, title, body_az, posted_by, posted_at FROM student_letters WHERE student_id=? ORDER BY id DESC`).all(studentId);

function findStudentByName(name) {
  const raw = String(name || '').trim(); if (!raw) return { error: 'student_name is required', code: 400 };
  const key = outbox.normName(raw);
  const firstKey = outbox.normName(raw.split(/\s+/)[0]);
  const rows = db.prepare(`SELECT s.id, s.name, s.status, COALESCE(s.email, u.email) email FROM students s LEFT JOIN users u ON u.id=s.user_id`).all();
  const full = rows.filter(s => outbox.normName(s.name) === key);
  const list = full.length ? full : rows.filter(s => outbox.normName(String(s.name).split(' ')[0]) === firstKey);
  if (!list.length) return { error: 'student not found', code: 404 };
  if (list.length > 1) return { error: 'student_name matches more than one student; use the full roster name', code: 400 };
  return { student: list[0] };
}

function post({ studentId, student_name, kind, title, body_az, by, source_ref, dry_run } = {}) {
  const type = KINDS.has(kind) ? kind : 'letter';
  const body = String(body_az || '').trim();
  if (!body) return { ok: false, code: 400, error: 'body_az is required' };
  if (body.length > 8000) return { ok: false, code: 400, error: 'body_az is too long (max 8 000 characters)' };
  let student = null;
  if (studentId != null) {
    student = db.prepare(`SELECT s.id, s.name, s.status, COALESCE(s.email, u.email) email FROM students s LEFT JOIN users u ON u.id=s.user_id WHERE s.id=?`).get(studentId);
    if (!student) return { ok: false, code: 404, error: 'student not found' };
  } else {
    const r = findStudentByName(student_name);
    if (r.error) return { ok: false, code: r.code, error: r.error };
    student = r.student;
  }
  const heading = String(title || '').trim().slice(0, 200) || null;
  const who = String(by || 'assistant').slice(0, 60);
  if (dry_run) {
    const notice = queuePageNotice({ to: student.email, name: student.name, studentId: student.id, ref: null, itemType: type, title: heading, href: pageHref(type, null), dry_run: true });
    return { ok: true, dry_run: true, first_name: first(student.name), kind: type, would_write: { title: heading, body_len: body.length, notice: notice.would_queue || { reused: notice.reused, id: notice.id, kind: notice.kind } }, sent: false };
  }
  const at = now();
  const id = db.prepare(`INSERT INTO student_letters (student_id, kind, title, body_az, posted_by, posted_at, source_ref) VALUES (?,?,?,?,?,?,?)`)
    .run(student.id, type, heading, body, who, at, source_ref || null).lastInsertRowid;
  const ref = 'letter:' + id;
  const notice = queuePageNotice({ to: student.email, name: student.name, studentId: student.id, ref, itemType: type, title: heading, href: pageHref(type, id) });
  return { ok: true, id, first_name: first(student.name), kind: type, notice, sent: false, auto_send: autoSendEnabled() };
}

module.exports = {
  AUTO_SEND_FLAG, OPENINGS, OPENINGS_EN, ITEM, autoSendEnabled, pickOpening, lastOpeningIndex,
  buildTpl, pageHref, existingNotice, queuePageNotice, maybeAutoSend, forStudent, findStudentByName, post, first
};
