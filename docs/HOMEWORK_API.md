# Homework workflow and assistant API

## Flow (nothing reaches a student without Bruce)
1. **Student submits** (`/telebe`, section «Tapşırıqlarım») — any time, never blocked. Either for an
   assignment (`POST /telebe/tapsiriq/:assignmentId`) or as free homework (`POST /telebe/tapsiriq`).
   Status: `submitted`. Late work is recorded with minutes late and the assignment's deduction %.
2. **Draft**: an English translation (when the work is in Azeri) and an English correction draft are added
   → status `drafted`. Done by the built-in AI only if `OPENAI_API_KEY` is set; otherwise by a scheduled
   assistant through the API below.
3. **Bruce edits and approves** at `/admin/homework` → `/admin/homework/anytime/:id`: edits the English
   correction, enters the raw score (late deduction applied automatically; final score can be overridden),
   ticks "I have reviewed and edited", clicks **Approve** → `approved_by_bruce`. He can withdraw approval.
4. **Azeri return**: Bruce's approved English is translated into Azeri → `returned`. Only now does the
   student see the feedback and score, and the score is written to the gradebook. A short first-person Azeri
   notice (the letter is waiting on `/telebe`) is queued in `/admin/outbox` and is sent only if Bruce clicks Send there.
   If a notice for that submission is already pending or sent, a second one is not queued.

## Assignments and late policy
`/admin/assignments` (admin/teacher): class, Azeri title, instructions, **due date + time in Baku time
(Asia/Baku, UTC+4)**, max points, late policy. Creating an assignment also creates its gradebook item.
Late policy text `hours:percent`, default `24:5, 72:10, 168:20, *:30` — up to 24h late −5% of max points,
up to 3 days −10%, up to 7 days −20%, beyond −30% (cap). Final = max(0, raw − deduction) unless Bruce overrides.

## API (for the scheduled assistant)
Auth: `Authorization: Bearer $HOMEWORK_API_TOKEN` (server env var, at least 16 characters; 503 if unset).
JSON in, JSON out. Base: `https://bakubibleinstitute.org/api/homework`.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/status` | counts per status, `builtInAi`, `durable` |
| GET | `/needs-draft` | `{items:[…]}` with status `submitted` (id, course_code, title, lang, body, due/late info) |
| GET | `/:id/draft` | `{id, status, lang, student_first_name, course_code, title, translation_en, draft_en, final_en, return_az, drafted_by, drafted_at, minutes_late, deduction_pct, late_waived, raw_score, deduction_points, final_score, score_overridden, max_points}` for one submission (404 if missing). First name only; never email or phone. Lets an assistant re-read a drafted letter before editing `draft_en`. |
| POST | `/:id/draft` | body `{translation_en, draft_en, by?, final_en?}`; `translation_en` required when `lang` is `az`. Optional `final_en` is saved only while status is `drafted` (does not approve or return). 409 once Bruce has approved |
| POST | `/:id/approve` | body `{score, reviewed:true, dry_run?, by?}`. Same validation and writes as the admin Approve form. Requires `reviewed === true` and a score in range. Only `drafted` items. `dry_run:true` validates and returns `would_write` without changing anything. |
| POST | `/:id/waive-late` | body `{waived:true, note_en?, dry_run?, by?}`. Per-submission late-penalty waiver. Sets `late_waived` and `deduction_pct` to 0; does not approve, return, or change the student letter. Optional `note_en` updates only the staff review note. Refused (409) if already returned. `dry_run:true` returns `would_write` and changes nothing. |
| GET | `/needs-azeri` | `{items:[…]}` with status `approved_by_bruce`, including Bruce's `final_en` and `final_score` |
| POST | `/letters` | body `{student_name, body_az, title?, kind: "letter"\| "message", dry_run?, by?}`. Post a letter or message to that student's `/telebe` page and queue (never send) a short first-person Azeri notice, kind `letter_posted`, ref `letter:{id}`. Recipients are resolved on the server from the roster (full name preferred; first name only if unique). Responses carry a first name only — never email or phone. `dry_run:true` previews the letter and the notice text and writes nothing. Existing letters are never backfilled. `LETTER_POSTED_AUTO_SEND` defaults off. |
| POST | `/:id/revise-returned` | body `{return_az, final_en?, notice_az?, notice_subject?, dry_run?, by?}`. Updates the English and/or Azeri letter of an already **returned** submission. Status and scores stay the same. Never sends mail. If a pending Outbox notice (`ref` `hw:{id}`) still contains the old letter, that body is updated in place and left unsent. Optional `notice_az` replaces the pending notice body entirely (still unsent). Optional `notice_subject` updates only that subject. `dry_run:true` reports `would_write` and changes nothing. |
| POST | `/:id/return` | body `{return_az, by?}`. **Refused (409) unless status is `approved_by_bruce`.** Sets `returned`. Queues a short first-person notice (kind `homework_returned`, ref `hw:{id}`) unless one already exists for that ref. |

Items carry only the student's first name, never email or phone.

### What a scheduled routine does
1. `GET /needs-draft`; for each item translate `body` to English (if `lang` is `az`) and write a short,
   warm, personal correction in English for Bruce to edit; `POST /:id/draft`.
2. `GET /needs-azeri`; for each item translate `final_en` faithfully into warm, simple Azerbaijani (Latin
   script), adding nothing; `POST /:id/return`.

## Flags API (scheduled helper-bot check)

Read-only. Auth is the same bearer token as the homework API (`Authorization: Bearer $HOMEWORK_API_TOKEN`).
`401` without a valid token, `503` if the token is unset. No writes; nothing is changed in the database.

`GET https://bakubibleinstitute.org/api/flags`

Returns every helper bot's current findings (`runAll()`: shepherd, steward, herald, scribe, watchman, sentinel, helper):

```json
{
  "checked_at": "2026-11-14T12:00:00.000Z",
  "bots": {
    "steward": {
      "name": "Steward",
      "watches": "Class capacity: sections at 90%+ or over capacity.",
      "count": 1,
      "items": [{ "text": "THG 101 Theology of Grace: 18/20 seats", "link": "https://bakubibleinstitute.org/admin/classes" }]
    }
  }
}
```

Links are absolute (`https://bakubibleinstitute.org…`). Phone numbers in item text (for example Watchman's duplicate-phone flags) are replaced with `a duplicate number`.

## Assignment portal: lesson → five questions → three answers → review → overview

Nothing here reaches a student automatically. A lesson's assignment is a **draft** until Bruce clicks **Publish**
on `/admin/lessons/:id`; feedback still goes through the approve → Azeri return flow above. No paid AI service
is called by the site: the scheduled assistant writes everything through these endpoints (same bearer token,
base `https://bakubibleinstitute.org/api/homework`). Items carry the student's first name only.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/lessons?status=` | all lessons (optional status filter) |
| POST | `/lessons` | create from Pocket/pasted text: `{course_code, title, title_az?, session_date (Baku YYYY-MM-DD), source:"pocket"\|"paste", source_ref, source_text, summary_en?, summary_az?, outline?, by?}`. Deduplicated by class + source + source_ref (returns `existed:true`) |
| GET | `/lessons/needs-summary` | lessons waiting for a summary (Bruce added them on `/admin/lessons`, or "Rewrite summary") — includes `source_text`, `source_ref` (Pocket title to fetch when `source_text` is empty) and the class notes for that course |
| POST | `/lessons/:id/summary` | `{summary_en, summary_az, outline, title?, title_az?, by?}` → `needs_questions` |
| GET | `/lessons/needs-questions` | lessons waiting for questions (includes summary + outline) |
| POST | `/lessons/:id/questions` | `{questions:[{en, az}×1–5], choose_n?, max_points?, instructions_az?, by?}` → creates/updates the assignment questions. A single prompt with `choose_n:1` and `max_points:30` is allowed (one answer, 30 points). Defaults: five questions, choose 3, 30 points. Drafts become `draft_ready`. Already-published lessons stay published; extra old questions are removed if the new list is shorter. Never queues mail. |
| GET | `/lessons/:id` | one lesson with questions |
| POST | `/lessons/:id/publish` | **Only on Bruce's explicit word.** `{confirmed_by_bruce:true, due_date:"YYYY-MM-DD", due_time:"HH:MM" (Baku), max_points?, late_policy?, queue_assignment_notices?, dry_run?, by?}`. Same rules as the admin Publish button: needs the summary and the assignment questions; 409 if already published. Queues **no** email unless `queue_assignment_notices:true`. `dry_run:true` returns `would_write` and changes nothing |
| POST | `/lessons/:id/unpublish` | **Only on Bruce's explicit word.** `{confirmed_by_bruce:true, due_date?, due_time?, dry_run?, by?}`. Same rules as the admin Unpublish button: takes the lesson back to `draft_ready` so students no longer see it. 409 if already a draft or if any student has submitted. Never queues or sends mail; pending `assignment:{id}` Outbox notices (if any) are removed. Optional `due_date` / `due_time` (Baku) updates the draft due date. `dry_run:true` returns `would_write` and changes nothing |
| POST | `/lessons/:id/due` | `{due_date:"YYYY-MM-DD", due_time:"HH:MM" (Baku), dry_run?, by?}`. Updates only the assignment due date. Never publishes, never changes late policy or assignment text, and never queues or sends mail. `dry_run:true` returns `would_write` and changes nothing |
| POST | `/outbox/notices` | Queue (never send) personalized Azeri notices: `{course_codes:["THG 101"], ref, subject, body_text (with {name} and {opening}), openings ("Name \| opening" lines), exclude_names?, require_openings?, dry_run?, by?}`. Recipients come from the server roster (active, enrolled), so no addresses are in the request or response; the response lists names only. Re-running with the same `ref` adds nothing for students who already have one. Rows are `pending`; only Bruce sends them on `/admin/outbox` |
| GET | `/outbox/notices?ref=` | List notices by ref: `nov24-thg-notes`, `nov24-ecc-notes`, `dec1-participation`, `dec7-ecc-verse`, and/or `dec7-thg-verse`. Returns id, first name, subject, status, course, body_text — never addresses |
| POST | `/outbox/notices/edit` | Update unsent `dec1-participation` drafts only (never sends): `{ref:"dec1-participation", dry_run?, by?}`. Puts the notice in Pastor Bruce's first-person singular voice: verse-choice sentences use "mənimlə" (with me), and "müzakirə edəcəyik" becomes "müzakirə edəcəyəm". Unique openings, the verse list, the participation-grading sentence, and the closing stay otherwise unchanged. Already-revised or already-sent rows are skipped. Gabrylla is refused. `dry_run:true` previews and writes nothing. Response lists first names and body previews only |
| POST | `/outbox/edit` | `{id, subject, body_text}` → update one pending Outbox notice in place. 409 if it is already sent or not pending. Never sends. |
| POST | `/outbox/send` | **Only on Bruce's explicit word, and only these approved notices.** `{confirmed_by_bruce:true, ids:[…], dry_run?, by?}`. At most 22 ids; each must be a pending (or previously failed) notice whose ref is `nov24-thg-notes`, `nov24-ecc-notes`, or `dec1-participation`, Gabrylla's homework_returned notices `hw:3` / `hw:4` (ids 41 and 42), or the Dec 7 English assignment notices `dec7-ecc-verse` / `dec7-thg-verse` (ids 75–96 only). Already-sent rows are skipped, not sent twice. Gabrylla and Elshan are allowed for those approved Dec 7 notices. Other homework notices (including hw:1, hw:2, hw:5, hw:6) stay unsendable through this endpoint. Uses the same `outbox.send` path as the admin Send button. `dry_run:true` returns `would_send` / `skipped` / `refused` and sends nothing. A 409 (nothing sent) if any id is not an approved notice. Response lists first names and courses only |
| GET | `/needs-review` | five-question submissions waiting for review: student `body`, `lang`, `answers_split` (site's first-pass split by question number; may be empty or wrong), `questions`, `choose_n`, `points_per_question`, `lesson.summary_en`, `lesson.outline`, `lesson.class_note` |
| POST | `/:id/review` | `{answers:[{question, answer_text, answer_en (required unless the work is English), correction_en, content_en, alignment:"strong"\|"partial"\|"weak", score:1–5, points?}], note_en, draft_en?, translation_en?, by?}`. `answers` is authoritative (it replaces the site's split). Points default to `points_per_question × score ÷ 5`. Sets status `drafted` (Bruce edits/approves as usual). 409 after Bruce approves |
| GET | `/needs-report` | reviewed submissions not yet reported to Bruce: full overview + ready-to-send `message_md` + `admin_url` |
| POST | `/:id/reported` | mark one overview as delivered to Bruce (so it is not repeated) |
| GET | `/overview/:id`, `/assignments/:id/overview` | one submission / every submission of an assignment |

`/needs-draft` no longer lists five-question submissions (they are in `/needs-review`).

### What the scheduled routine does (every run)
1. **Summaries.** `GET /lessons/needs-summary`. For each: if `source_text` is empty and `source` is `pocket`, fetch the Pocket
   summary by its exact title (`node scripts/pocket-lesson.mjs --title "<source_ref>"` on the box). Write a clear class summary in
   simple English for Azeri ESL students, the same summary in warm, simple Azerbaijani (Latin script), and a numbered class outline
   of the key points (for grading). `POST /lessons/:id/summary`.
   *Optional, after each class:* `node scripts/pocket-lesson.mjs --list "Baku Bible Institute"`; for a new BBI recording, pick the class
   (ECC 101 Body Life or THG 101 Theology of Grace) and run `--title "<title>" --course "<code>" --post` (or `POST /lessons`).
2. **Questions.** `GET /lessons/needs-questions`. For each, write five discussion/essay questions from the summary and outline
   (English + warm Azerbaijani, Latin script). `POST /lessons/:id/questions`. They stay a draft until Bruce publishes.
3. **Reviews.** `GET /needs-review`. For each item: decide which questions the student answered (use `answers_split` as a hint; read
   `body`), translate each answer to English if needed, and for each answer write `correction_en` (grammar and clarity, gentle),
   `content_en` (accuracy against `lesson.outline` and `lesson.summary_en`), `alignment` and `score` (1–5). Add a one-line `note_en`
   for Bruce and, optionally, a warm student-facing `draft_en` in English ending "Thank you, and God bless you." / "Pastor Bruce Wright".
   `POST /:id/review`. If a student answered more or fewer than three, review what is there; the site flags it.
4. **Report to Bruce.** `GET /needs-report`; send each item's `message_md` (with its `admin_url`) to Bruce in the Grok Bot chat,
   then `POST /:id/reported`. Never message students.
5. Keep doing the existing `/needs-draft` and `/needs-azeri` steps.

### How WhatsApp and email answers reach the same assignment
Email (`/api/inbound-email`) and WhatsApp (`/webhooks/whatsapp`) are matched to the student by address/number, then to their only
open, **published** assignment (or one named in the subject/text). Drafts are never matched. Students number their answers
("1)", "3.", "Sual 5:", "5-ci sual", "Question 2", "#4"); the site splits by those numbers. Short numbered WhatsApp messages count
as homework when the student has an open five-question assignment, and further messages/emails within 3 days are merged into the
same not-yet-reviewed submission. Unknown senders still go to `/admin/inbound`, where Bruce files them to a student.
