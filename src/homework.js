// Anytime homework: students submit whenever they like (no deadlines).
// submitted -> drafted -> approved_by_bruce -> returned. Nothing reaches the student until Bruce
// edits and approves the English correction AND the Azeri version has been produced.
const db = require('./db'); const late = require('./late');
if (!db.prepare('PRAGMA table_info(hw_submissions)').all().some(x => x.name === 'late_waived'))
  db.exec('ALTER TABLE hw_submissions ADD COLUMN late_waived INTEGER NOT NULL DEFAULT 0');
const effectivePct = s => s && s.late_waived ? 0 : (Number(s && s.deduction_pct) || 0);
const STATUSES = ['submitted', 'drafted', 'approved_by_bruce', 'returned'];
const now = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
function detectLang(text) {
  const t = String(text || '');
  if (/[əƏğĞıİşŞçÇöÖüÜ]/.test(t) || /\b(və|bir|mən|biz|üçün|deyil|olan|Allah|Rəbb|İsa|Məsih)\b/i.test(t)) return 'az';
  if (/[а-яё]/i.test(t)) return 'ru';
  return 'en';
}
const cols = `id, assignment_id, due_at, max_points, late_policy, minutes_late, deduction_pct, late_waived, raw_score, deduction_points, final_score, score_overridden, student_id, student_name, course_code, title, body, lang, status, translation_en, draft_en, drafted_by, drafted_at, final_en, approved_by, approved_at, return_az, returned_by, returned_at, submitted_at, updated_at, source, media_note, source_ref`;
const get = id => db.prepare(`SELECT ${cols}, student_email FROM hw_submissions WHERE id=?`).get(id);
const all = () => db.prepare(`SELECT ${cols} FROM hw_submissions ORDER BY CASE status WHEN 'drafted' THEN 0 WHEN 'submitted' THEN 1 WHEN 'approved_by_bruce' THEN 2 ELSE 3 END, submitted_at DESC`).all();
const byStatus = s => db.prepare(`SELECT ${cols} FROM hw_submissions WHERE status=? ORDER BY submitted_at`).all(s);
const forStudent = email => db.prepare(`SELECT ${cols} FROM hw_submissions WHERE student_email=? ORDER BY submitted_at DESC`).all(String(email || '').toLowerCase());
const counts = () => Object.fromEntries(STATUSES.map(s => [s, db.prepare('SELECT COUNT(*) n FROM hw_submissions WHERE status=?').get(s).n]));
// Never blocked: late work is accepted and the deduction is computed from the assignment's policy.
function create({ student, email, course_code, title, body, assignment, source, media_note, source_ref }) {
  const at = now(); const a = assignment || null;
  const due = a?.due_at || null; const min = due ? late.minutesLate(due, at) : 0;
  const policy = a ? (a.late_policy || late.DEFAULT_POLICY) : null; const pct = due ? late.deductionPct(min, policy) : 0;
  const src = ['web','whatsapp','email'].includes(source) ? source : 'web';
  return db.prepare(`INSERT INTO hw_submissions (assignment_id, due_at, max_points, late_policy, minutes_late, deduction_pct, student_id, student_email, student_name, course_code, title, body, lang, submitted_at, updated_at, source, media_note, source_ref) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(a?.id || null, due, a?.max_points ?? null, policy, min, pct, student?.id || null, String(email || '').toLowerCase(), student?.name || 'Tələbə', course_code, title, body, detectLang(body), at, at, src, media_note || null, source_ref || null).lastInsertRowid;
}
function setMediaNote(id, note) {
  return db.prepare(`UPDATE hw_submissions SET media_note=?, updated_at=? WHERE id=?`).run(note || null, now(), id).changes === 1;
}
function setAssignment(id, assignment) {
  const s = get(id); if (!s || s.status === 'returned' || !assignment) return false;
  const due = assignment.due_at || null; const min = due ? late.minutesLate(due, s.submitted_at) : 0;
  const policy = assignment.late_policy || late.DEFAULT_POLICY; const pct = s.late_waived ? 0 : (due ? late.deductionPct(min, policy) : 0);
  const title = assignment.title_az || s.title; const code = assignment.code || s.course_code;
  return db.prepare(`UPDATE hw_submissions SET assignment_id=?, course_code=?, title=?, due_at=?, max_points=?, late_policy=?, minutes_late=?, deduction_pct=?, updated_at=? WHERE id=? AND status IN ('submitted','drafted','approved_by_bruce')`)
    .run(assignment.id, code, title, due, assignment.max_points ?? null, policy, min, pct, now(), id).changes === 1;
}
// Score at approval: raw points minus the late deduction; Bruce may override the final number.
function scoreFor(s, raw, override) {
  if (raw == null && override == null) return { raw_score: null, deduction_points: null, final_score: null, score_overridden: 0 };
  const r = raw == null ? null : Number(raw);
  const d = r == null || s.max_points == null ? { deduction_points: 0, final: r } : late.applyDeduction(r, s.max_points, effectivePct(s));
  return override == null ? { raw_score: r, deduction_points: d.deduction_points, final_score: d.final, score_overridden: 0 } : { raw_score: r, deduction_points: d.deduction_points, final_score: Number(override), score_overridden: 1 };
}
// (b) English translation + English correction draft. Allowed only before Bruce approves.
function setDraft(id, { translation_en, draft_en, by }) {
  const r = db.prepare(`UPDATE hw_submissions SET translation_en=?, draft_en=?, drafted_by=?, drafted_at=?, updated_at=?, status='drafted' WHERE id=? AND status IN ('submitted','drafted')`)
    .run(translation_en || null, draft_en, by || 'assistant', now(), now(), id);
  return r.changes === 1;
}
function saveEdit(id, final_en) {
  return db.prepare(`UPDATE hw_submissions SET final_en=?, updated_at=? WHERE id=? AND status IN ('submitted','drafted','approved_by_bruce')`).run(final_en, now(), id).changes === 1;
}
// Bruce's explicit approval of his edited English final.
function approve(id, final_en, by, score) {
  const sc = score || {};
  return db.prepare(`UPDATE hw_submissions SET final_en=?, raw_score=?, deduction_points=?, final_score=?, score_overridden=?, approved_by=?, approved_at=?, updated_at=?, status='approved_by_bruce' WHERE id=? AND status IN ('submitted','drafted','approved_by_bruce')`)
    .run(final_en, sc.raw_score ?? null, sc.deduction_points ?? null, sc.final_score ?? null, sc.score_overridden || 0, by, now(), now(), id).changes === 1;
}
function unapprove(id) {
  return db.prepare(`UPDATE hw_submissions SET status=CASE WHEN draft_en IS NULL THEN 'submitted' ELSE 'drafted' END, approved_by=NULL, approved_at=NULL, updated_at=? WHERE id=? AND status='approved_by_bruce'`).run(now(), id).changes === 1;
}
// (d) Azeri return text. Refused unless Bruce has approved.
// The grade is written to the gradebook only now, so the student never sees it before the Azeri feedback.
function setReturn(id, return_az, by) {
  return db.transaction(() => {
    const ok = db.prepare(`UPDATE hw_submissions SET return_az=?, returned_by=?, returned_at=?, updated_at=?, status='returned' WHERE id=? AND status='approved_by_bruce' AND final_en IS NOT NULL AND approved_at IS NOT NULL`)
      .run(return_az, by || 'assistant', now(), now(), id).changes === 1;
    if (!ok) return false;
    const s = get(id); const a = s.assignment_id ? db.prepare('SELECT grade_item_id FROM assignments WHERE id=?').get(s.assignment_id) : null;
    if (a?.grade_item_id && s.student_id && s.final_score != null) {
      const note = (s.minutes_late && effectivePct(s)) ? `Ev tapşırığı · gecikmə −${effectivePct(s)}%` : 'Ev tapşırığı';
      db.prepare(`INSERT INTO grades (grade_item_id, student_id, points, comment, source) VALUES (?,?,?,?, 'homework') ON CONFLICT(grade_item_id, student_id) DO UPDATE SET points=excluded.points, comment=excluded.comment, source='homework', updated_at=CURRENT_TIMESTAMP`)
        .run(a.grade_item_id, s.student_id, s.final_score, note);
    }
    // Queue (never send) a short first-person Azeri notice; Bruce approves it on /admin/outbox.
    // Reuses an existing homework_returned / letter_posted row for the same ref instead of queuing two.
    if (s.student_email) {
      require('./letters').queuePageNotice({ to: s.student_email, name: s.student_name, studentId: s.student_id, ref: 'hw:' + id, itemType: 'homework', title: s.title, href: require('./letters').pageHref('homework', id) });
    }
    return true;
  })();
}
const remove = id => db.prepare('DELETE FROM hw_submissions WHERE id=?').run(id).changes === 1;

// Optional built-in engine: only when OPENAI_API_KEY is set on the server. Otherwise the
// scheduled assistant does the same work through the token-protected /api/homework endpoints.
const llmEnabled = () => !!process.env.OPENAI_API_KEY;
async function chat(system, user) {
  const r = await fetch('https://api.openai.com/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
    body: JSON.stringify({ model: process.env.OPENAI_MODEL || 'gpt-4o-mini', messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }) });
  const j = await r.json(); const t = j.choices?.[0]?.message?.content; if (!t) throw new Error('no content'); return t.trim();
}
async function autoDraft(id) {
  if (!llmEnabled()) return false; const s = get(id); if (!s || s.status !== 'submitted') return false;
  if (s.assignment_id && db.prepare(`SELECT 1 FROM assignments WHERE id=? AND kind='qa5'`).get(s.assignment_id)) return false; // five-question work is reviewed per answer (src/lessons.js)
  try {
    const translation = s.lang === 'en' ? null : await chat('Translate this Bible-school homework into clear English. Output only the translation.', s.body);
    const draft = await chat('You are a kind teaching assistant at the Baku Bible Institute. Write a short, warm, personal correction of this homework in English for Pastor Bruce Wright to edit: thank the student, note strengths, give concrete corrections (content, Scripture use, grammar), and one next step. Plain text.',
      `Class: ${s.course_code}\nTitle: ${s.title}\nStudent: ${s.student_name}\n\nHomework (English):\n${translation || s.body}`);
    return setDraft(id, { translation_en: translation, draft_en: draft, by: 'Homework Helper (AI)' });
  } catch (e) { console.error('autoDraft failed for', id); return false; }
}
async function autoReturn(id) {
  if (!llmEnabled()) return false; const s = get(id); if (!s || s.status !== 'approved_by_bruce') return false;
  try { const az = await chat('Translate this teacher feedback into warm, simple Azerbaijani (Latin script). Keep the meaning exactly; do not add anything. Output only the translation.', s.final_en);
    return setReturn(id, az, 'Homework Helper (AI)'); } catch { console.error('autoReturn failed for', id); return false; }
}
function reviewedFlag(v) { return v === true || v === 'yes' || v === 'true'; }
function planApprove(id, { score, override, reviewed, final_en, by, onlyDrafted } = {}) {
  const s = get(id); if (!s) return { ok: false, code: 404, error: 'not found' };
  if (s.status === 'returned') return { ok: false, code: 409, error: 'Already returned to the student.', status: s.status };
  if (onlyDrafted && s.status !== 'drafted') return { ok: false, code: 409, error: 'only drafted submissions can be approved this way', status: s.status };
  const text = String(final_en != null && String(final_en).trim() !== '' ? final_en : (s.final_en || s.draft_en || '')).trim();
  if (!text) return { ok: false, code: 400, error: 'Write or edit the English correction first.' };
  const num = v => (v == null || String(v).trim() === '') ? null : Number(v);
  const raw = num(score); const ovr = override === undefined ? null : num(override);
  if ([raw, ovr].some(v => v != null && (!isFinite(v) || v < 0 || (s.max_points != null && v > s.max_points)))) {
    return { ok: false, code: 400, error: `Scores must be numbers from 0 to ${s.max_points ?? 'the max'}.` };
  }
  if (s.max_points != null && raw == null && ovr == null) return { ok: false, code: 400, error: 'Enter the score (points) before approving.' };
  if (!reviewedFlag(reviewed)) return { ok: false, code: 400, error: 'reviewed must be true', needs_review: true };
  const sc = scoreFor(s, raw, ovr);
  return { ok: true, id: s.id, status: 'approved_by_bruce', final_en: text, raw_score: sc.raw_score, deduction_points: sc.deduction_points, final_score: sc.final_score, score_overridden: sc.score_overridden || 0, approved_by: String(by || 'Pastor Bruce Wright').slice(0, 60), score: sc };
}
function applyApprove(plan) {
  if (!plan || !plan.ok) return { ok: false, code: 400, error: 'invalid approve plan' };
  if (!approve(plan.id, plan.final_en, plan.approved_by, plan.score)) return { ok: false, code: 409, error: 'Already returned to the student.' };
  const s = get(plan.id);
  return { ok: true, id: s.id, status: s.status, raw_score: s.raw_score, deduction_points: s.deduction_points, final_score: s.final_score, score_overridden: s.score_overridden, approved_by: s.approved_by, approved_at: s.approved_at };
}

// Per-submission late-penalty waiver. Does not approve, return, or change review text unless note_en is given.
function waiveLate(id, { note_en, by } = {}) {
  const s = get(id); if (!s) return { ok: false, code: 404, error: 'not found' };
  if (s.status === 'returned') return { ok: false, code: 409, error: 'already returned to the student', status: s.status };
  const sets = ['late_waived=1', 'deduction_pct=0', 'updated_at=?']; const args = [now()];
  if (note_en !== undefined) { sets.push('review_note=?'); args.push(String(note_en || '').trim().slice(0, 2000) || null); }
  if (s.raw_score != null && s.max_points != null && !s.score_overridden) {
    const d = late.applyDeduction(s.raw_score, s.max_points, 0);
    sets.push('deduction_points=?', 'final_score=?'); args.push(d.deduction_points, d.final);
  }
  args.push(id);
  const ok = db.prepare(`UPDATE hw_submissions SET ${sets.join(', ')} WHERE id=? AND status IN ('submitted','drafted','approved_by_bruce')`).run(...args).changes === 1;
  if (!ok) return { ok: false, code: 409, error: 'could not waive late penalty', status: s.status };
  const u = get(id);
  return { ok: true, id: u.id, status: u.status, late_waived: 1, minutes_late: u.minutes_late, deduction_pct: u.deduction_pct,
    raw_score: u.raw_score, deduction_points: u.deduction_points, final_score: u.final_score, score_overridden: u.score_overridden || 0, waived_by: String(by || 'assistant').slice(0, 60) };
}

// Revise a letter already returned to the student. Status and scores stay as they are.
// Never sends mail. If a pending Outbox notice for this submission still contains the
// old letter (or first-person-plural wrapper wording), that body is updated in place.
function reviseReturned(id, { return_az, final_en, notice_az, notice_subject, by } = {}) {
  const s = get(id); if (!s) return { ok: false, code: 404, error: 'not found' };
  if (s.status !== 'returned') return { ok: false, code: 409, error: 'only a returned submission can be revised this way', status: s.status };
  const az = String(return_az != null ? return_az : (s.return_az || '')).trim();
  const en = final_en !== undefined ? (String(final_en || '').trim() || null) : s.final_en;
  if (!az) return { ok: false, code: 400, error: 'return_az is required' };
  const ok = db.prepare(`UPDATE hw_submissions SET return_az=?, final_en=?, updated_at=? WHERE id=? AND status='returned'`).run(az, en, now(), id).changes === 1;
  if (!ok) return { ok: false, code: 409, error: 'could not revise returned letter', status: s.status };
  let outbox_updated = false, outbox_id = null, outbox_status = null;
  const row = db.prepare(`SELECT id, subject, body_text, status FROM email_outbox WHERE ref=? AND status IN ('pending','failed') ORDER BY id DESC LIMIT 1`).get('hw:' + id);
  if (row) {
    outbox_id = row.id; outbox_status = row.status;
    let text = String(row.body_text || '');
    let subject = row.subject;
    if (notice_az != null) {
      const n = String(notice_az || '').trim();
      if (!n) return { ok: false, code: 400, error: 'notice_az cannot be empty' };
      text = n;
      if (notice_subject != null) subject = String(notice_subject || '').trim().slice(0, 200) || row.subject;
    } else {
      const oldAz = String(s.return_az || '').trim();
      if (oldAz && text.includes(oldAz)) text = text.split(oldAz).join(az);
      text = text.split('təşəkkür edirik').join('təşəkkür edirəm').split('Təşəkkür edirik').join('Təşəkkür edirəm');
    }
    if (text !== String(row.body_text || '') || subject !== row.subject) {
      require('./outbox').edit(row.id, subject, text);
      outbox_updated = true;
    }
  }
  const u = get(id);
  return { ok: true, id: u.id, status: u.status, raw_score: u.raw_score, deduction_points: u.deduction_points, final_score: u.final_score, max_points: u.max_points, score_overridden: u.score_overridden || 0, revised_by: String(by || 'assistant').slice(0, 60), outbox_updated, outbox_id, outbox_status, sent: false };
}
module.exports = { scoreFor, effectivePct, STATUSES, detectLang, get, all, byStatus, forStudent, counts, create, setMediaNote, setAssignment, setDraft, saveEdit, approve, unapprove, setReturn, remove, llmEnabled, autoDraft, autoReturn, planApprove, applyApprove, waiveLate, reviseReturned };
