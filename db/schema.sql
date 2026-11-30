PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','teacher','student')), name TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS students (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, name TEXT NOT NULL, preferred_language TEXT NOT NULL DEFAULT 'az', whatsapp_phone TEXT, email TEXT, status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('applicant','active','paused','graduated','withdrawn')), notes TEXT, is_demo INTEGER NOT NULL DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS teachers (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, name TEXT NOT NULL, email TEXT, whatsapp_phone TEXT);
CREATE TABLE IF NOT EXISTS courses (id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, title TEXT NOT NULL, title_az TEXT, credits INTEGER DEFAULT 3);
CREATE TABLE IF NOT EXISTS sections (id INTEGER PRIMARY KEY, course_id INTEGER NOT NULL REFERENCES courses(id), teacher_id INTEGER REFERENCES teachers(id), term TEXT NOT NULL, schedule TEXT, room TEXT, capacity INTEGER NOT NULL DEFAULT 20);
CREATE TABLE IF NOT EXISTS enrollments (id INTEGER PRIMARY KEY, student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE, section_id INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE, final_grade TEXT, UNIQUE(student_id, section_id));
CREATE TABLE IF NOT EXISTS class_sessions (id INTEGER PRIMARY KEY, section_id INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE, session_date TEXT NOT NULL, topic TEXT, UNIQUE(section_id, session_date));
CREATE TABLE IF NOT EXISTS attendance (id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES class_sessions(id) ON DELETE CASCADE, student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE, status TEXT NOT NULL CHECK(status IN ('present','late','absent','excused')), note TEXT, source TEXT DEFAULT 'manual', recorded_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(session_id, student_id));
CREATE TABLE IF NOT EXISTS grade_items (id INTEGER PRIMARY KEY, section_id INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE, title TEXT NOT NULL, max_points REAL NOT NULL DEFAULT 100, due_date TEXT, weight REAL DEFAULT 1);
CREATE TABLE IF NOT EXISTS grades (id INTEGER PRIMARY KEY, grade_item_id INTEGER NOT NULL REFERENCES grade_items(id) ON DELETE CASCADE, student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE, points REAL, comment TEXT, source TEXT DEFAULT 'manual', updated_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(grade_item_id, student_id));
CREATE TABLE IF NOT EXISTS assignments (id INTEGER PRIMARY KEY, section_id INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE, grade_item_id INTEGER REFERENCES grade_items(id) ON DELETE SET NULL, title_az TEXT NOT NULL, instructions_az TEXT, due_date TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS submissions (id INTEGER PRIMARY KEY, assignment_id INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE, student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE, body TEXT NOT NULL, source TEXT DEFAULT 'web', status TEXT NOT NULL DEFAULT 'submitted' CHECK(status IN ('submitted','draft_ready','returned')), submitted_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(assignment_id, student_id));
CREATE TABLE IF NOT EXISTS corrections (id INTEGER PRIMARY KEY, submission_id INTEGER NOT NULL UNIQUE REFERENCES submissions(id) ON DELETE CASCADE, draft_az TEXT, final_az TEXT, is_sample INTEGER NOT NULL DEFAULT 0, drafted_by TEXT, approved_by INTEGER REFERENCES users(id), points REAL, approved_at TEXT, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS whatsapp_messages (id INTEGER PRIMARY KEY, wa_message_id TEXT UNIQUE, from_number TEXT NOT NULL, contact_name TEXT, body TEXT, received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, raw_json TEXT, student_id INTEGER REFERENCES students(id) ON DELETE SET NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','applied','dismissed')), suggested_action TEXT, suggested_payload TEXT, handled_by INTEGER REFERENCES users(id), handled_at TEXT, is_demo INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS bot_runs (id INTEGER PRIMARY KEY, bot TEXT NOT NULL, ran_at TEXT DEFAULT CURRENT_TIMESTAMP, findings_json TEXT);
CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY, user_id INTEGER, action TEXT, detail TEXT, at TEXT DEFAULT CURRENT_TIMESTAMP);
-- Homework can be submitted ANY time (never blocked); late work against an assignment's due time gets a progressive deduction (src/late.js). Flow: submitted -> drafted (English translation + English correction draft)
-- -> approved_by_bruce (Bruce's edited English final) -> returned (Azeri version visible to the student).
CREATE TABLE IF NOT EXISTS hw_submissions (id INTEGER PRIMARY KEY, assignment_id INTEGER REFERENCES assignments(id) ON DELETE SET NULL, student_id INTEGER REFERENCES students(id) ON DELETE SET NULL, student_email TEXT, student_name TEXT NOT NULL, course_code TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, lang TEXT,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK(status IN ('submitted','drafted','approved_by_bruce','returned')),
  due_at TEXT, max_points REAL, late_policy TEXT, minutes_late INTEGER NOT NULL DEFAULT 0, deduction_pct REAL NOT NULL DEFAULT 0, late_waived INTEGER NOT NULL DEFAULT 0,
  raw_score REAL, deduction_points REAL, final_score REAL, score_overridden INTEGER NOT NULL DEFAULT 0,
  translation_en TEXT, draft_en TEXT, drafted_by TEXT, drafted_at TEXT, final_en TEXT, approved_by TEXT, approved_at TEXT, return_az TEXT, returned_by TEXT, returned_at TEXT,
  submitted_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  source TEXT NOT NULL DEFAULT 'web' CHECK(source IN ('web','whatsapp','email')), media_note TEXT, source_ref TEXT);
CREATE INDEX IF NOT EXISTS hw_submissions_status ON hw_submissions(status);
CREATE INDEX IF NOT EXISTS hw_submissions_email ON hw_submissions(student_email);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
-- Email outbox: every email waits here as 'pending' until Bruce approves it on /admin/outbox. Nothing is sent automatically.
CREATE TABLE IF NOT EXISTS email_outbox (id INTEGER PRIMARY KEY, to_email TEXT NOT NULL, to_name TEXT, subject TEXT NOT NULL, body_text TEXT NOT NULL, kind TEXT, ref TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sent','failed','discarded')), error TEXT, approved_by TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, sent_at TEXT);

CREATE TABLE IF NOT EXISTS inbound_unmatched (id INTEGER PRIMARY KEY, channel TEXT NOT NULL CHECK(channel IN ('email','whatsapp')), sender TEXT NOT NULL, subject TEXT, body TEXT, received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','filed','dismissed')), student_id INTEGER REFERENCES students(id) ON DELETE SET NULL, hw_submission_id INTEGER REFERENCES hw_submissions(id) ON DELETE SET NULL, raw_json TEXT);
CREATE INDEX IF NOT EXISTS inbound_unmatched_status ON inbound_unmatched(status);
CREATE TABLE IF NOT EXISTS enrollment_requests (id INTEGER PRIMARY KEY, created_at TEXT DEFAULT CURRENT_TIMESTAMP, source TEXT NOT NULL DEFAULT 'homepage form', name TEXT NOT NULL, phone TEXT NOT NULL, whatsapp_phone TEXT, classes TEXT NOT NULL, student_id INTEGER REFERENCES students(id) ON DELETE SET NULL, existing_student INTEGER NOT NULL DEFAULT 0, review_flag TEXT, enrolled_codes TEXT, full_codes TEXT, notified INTEGER NOT NULL DEFAULT 0, notified_at TEXT, email TEXT, note TEXT, token TEXT, section_id INTEGER, session_id INTEGER, week_no INTEGER, course_code TEXT, review_status TEXT NOT NULL DEFAULT 'received');
CREATE INDEX IF NOT EXISTS enrollment_requests_notified ON enrollment_requests(notified);
CREATE TABLE IF NOT EXISTS login_welcomes (id INTEGER PRIMARY KEY, student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE, user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, email TEXT NOT NULL, name TEXT NOT NULL, temp_password TEXT NOT NULL, source TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, emailed_at TEXT);
CREATE INDEX IF NOT EXISTS login_welcomes_emailed ON login_welcomes(emailed_at);
-- Self-service password reset: only the SHA-256 hash of the emailed token is stored. Single use, 60-minute expiry.
CREATE TABLE IF NOT EXISTS password_resets (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, token_hash TEXT UNIQUE NOT NULL, expires_at TEXT NOT NULL, used_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id);

-- Letters and short messages posted to a student's /telebe page. A pending Outbox notice
-- is queued when a new row is added (src/letters.js); existing rows are never backfilled.
CREATE TABLE IF NOT EXISTS student_letters (
  id INTEGER PRIMARY KEY,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'letter' CHECK(kind IN ('letter','message')),
  title TEXT,
  body_az TEXT NOT NULL,
  posted_by TEXT,
  posted_at TEXT DEFAULT CURRENT_TIMESTAMP,
  source_ref TEXT
);
CREATE INDEX IF NOT EXISTS student_letters_student ON student_letters(student_id);
