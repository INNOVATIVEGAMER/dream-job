import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { SQLInputValue } from 'node:sqlite'

import { AT_ONCE, PORTAL_NAMES, PORTALS, workModeOf } from '../../shared/types'
import type { Portal } from '../../shared/types'

/** Today as YYYY-MM-DD in local time, the form the tracker's date columns use. */
export function today(at = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
}

/** Now as an ISO timestamp, for events and runs. */
export const now = (): string => new Date().toISOString()

/** A company name reduced for matching: "Acme.io" and "acme io" are the same company. */
export function companyKey(company: string): string {
  return company.toLowerCase().replace(/[^a-z0-9]+/g, '')
}

type Migration = (db: DatabaseSync) => void

function columns(db: DatabaseSync, table: string): Set<string> {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row => String((row as { name: string }).name)))
}

function addColumns(db: DatabaseSync, table: string, wanted: Record<string, string>): void {
  const have = columns(db, table)
  for (const [name, type] of Object.entries(wanted)) {
    if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`)
  }
}

/**
 * Each migration runs once, in order; `PRAGMA user_version` records how many
 * have run. The first one also accepts the table the POC created, which
 * already holds the 96 kept rows.
 */
const MIGRATIONS: Migration[] = [
  db => {
    db.exec(`CREATE TABLE IF NOT EXISTS opportunities (
      id INTEGER PRIMARY KEY,
      found TEXT NOT NULL,
      company TEXT NOT NULL,
      stage TEXT NOT NULL,
      role TEXT NOT NULL,
      portal TEXT NOT NULL,
      job_id TEXT NOT NULL,
      mode TEXT NOT NULL,
      applicants TEXT NOT NULL,
      referral TEXT NOT NULL,
      score INTEGER,
      status TEXT NOT NULL,
      last_touch TEXT NOT NULL,
      next_action TEXT NOT NULL,
      notes TEXT NOT NULL,
      updated_at TEXT
    )`)
    addColumns(db, 'opportunities', {
      link: 'TEXT',
      posting_state: 'TEXT',
      posting_checked: 'TEXT',
      posting_note: 'TEXT',
      pay: 'TEXT',
      experience: 'TEXT',
      apply_route: 'TEXT',
      score_reasons: 'TEXT',
      run_id: 'INTEGER',
    })
    db.exec(`
      CREATE INDEX IF NOT EXISTS opportunities_status ON opportunities (status);
      CREATE INDEX IF NOT EXISTS opportunities_job ON opportunities (portal, job_id);

      CREATE TABLE IF NOT EXISTS opportunity_events (
        id INTEGER PRIMARY KEY,
        opportunity_id INTEGER NOT NULL REFERENCES opportunities (id) ON DELETE CASCADE,
        at TEXT NOT NULL,
        text TEXT NOT NULL,
        run_id INTEGER
      );
      CREATE INDEX IF NOT EXISTS opportunity_events_row ON opportunity_events (opportunity_id);

      CREATE TABLE IF NOT EXISTS discarded (
        id INTEGER PRIMARY KEY,
        at TEXT NOT NULL,
        company TEXT NOT NULL,
        role TEXT NOT NULL,
        portal TEXT NOT NULL,
        job_id TEXT NOT NULL,
        link TEXT,
        line TEXT NOT NULL,
        reason TEXT NOT NULL,
        run_id INTEGER
      );
      CREATE INDEX IF NOT EXISTS discarded_job ON discarded (portal, job_id);

      CREATE TABLE IF NOT EXISTS never_show (
        id INTEGER PRIMARY KEY,
        company TEXT NOT NULL,
        company_key TEXT NOT NULL UNIQUE,
        why TEXT NOT NULL,
        added TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS contacts (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        company TEXT NOT NULL,
        profile_url TEXT NOT NULL UNIQUE,
        sent TEXT NOT NULL,
        state TEXT NOT NULL,
        accepted_at TEXT,
        messaged_at TEXT,
        referred_at TEXT,
        run_id INTEGER
      );
      CREATE INDEX IF NOT EXISTS contacts_company ON contacts (company);

      CREATE TABLE IF NOT EXISTS runs (
        id INTEGER PRIMARY KEY,
        flow TEXT NOT NULL,
        title TEXT NOT NULL,
        portal TEXT,
        opportunity_id INTEGER,
        started TEXT NOT NULL,
        ended TEXT,
        status TEXT NOT NULL,
        result TEXT,
        turns INTEGER NOT NULL DEFAULT 0,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        ms INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS run_events (
        id INTEGER PRIMARY KEY,
        run_id INTEGER NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
        at TEXT NOT NULL,
        kind TEXT NOT NULL,
        text TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS run_events_run ON run_events (run_id);

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS answers (
        id INTEGER PRIMARY KEY,
        question TEXT NOT NULL,
        question_key TEXT NOT NULL UNIQUE,
        answer TEXT NOT NULL,
        updated TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sites (
        site TEXT PRIMARY KEY,
        state TEXT NOT NULL,
        checked TEXT
      );
    `)
  },
  db => {
    addColumns(db, 'contacts', { thanked_at: 'TEXT' })
  },
  db => {
    // The kind of role skipped is the user's own setting, not one fixed kind.
    db.exec("UPDATE discarded SET reason = 'skipped-role' WHERE reason = 'backend-only'")
  },
  db => {
    // The email check: what it has read, what it changed, and jobs it found that the tracker lacks.
    db.exec(`
      CREATE TABLE IF NOT EXISTS email_seen (
        key TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        run_id INTEGER,
        seen_at TEXT NOT NULL,
        opened INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS email_seen_run ON email_seen (run_id);

      CREATE TABLE IF NOT EXISTS email_changes (
        id INTEGER PRIMARY KEY,
        run_id INTEGER,
        at TEXT NOT NULL,
        kind TEXT NOT NULL,
        target_id INTEGER NOT NULL,
        from_state TEXT NOT NULL,
        to_state TEXT NOT NULL,
        note TEXT NOT NULL,
        email_subject TEXT NOT NULL,
        email_from TEXT NOT NULL,
        email_date TEXT NOT NULL,
        email_link TEXT NOT NULL,
        undone_at TEXT
      );
      CREATE INDEX IF NOT EXISTS email_changes_run ON email_changes (run_id);

      CREATE TABLE IF NOT EXISTS email_waiting (
        id INTEGER PRIMARY KEY,
        run_id INTEGER,
        at TEXT NOT NULL,
        company TEXT NOT NULL,
        role TEXT NOT NULL,
        summary TEXT NOT NULL,
        email_subject TEXT NOT NULL,
        email_from TEXT NOT NULL,
        email_date TEXT NOT NULL,
        email_link TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'waiting',
        row_id INTEGER
      );
    `)
  },
  db => {
    // Companies as records of their own: every job, contact, discarded posting
    // and email belongs to one, by id, with the name kept beside it.
    db.exec(`
      CREATE TABLE IF NOT EXISTS companies (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        key TEXT NOT NULL UNIQUE,
        stage TEXT NOT NULL DEFAULT 'scaleup',
        linkedin_url TEXT,
        website TEXT,
        headcount TEXT,
        notes TEXT NOT NULL DEFAULT '',
        never_show INTEGER NOT NULL DEFAULT 0,
        never_why TEXT,
        never_since TEXT,
        added TEXT NOT NULL,
        updated TEXT
      );
    `)
    const tables = ['opportunities', 'contacts', 'discarded', 'email_waiting'] as const
    for (const table of tables) {
      addColumns(db, table, { company_id: 'INTEGER' })
      db.exec(`CREATE INDEX IF NOT EXISTS ${table}_company ON ${table} (company_id)`)
    }

    // One company per name already recorded: the newest spelling, and the stage of its newest job.
    type Seed = { name: string; stage: string; added: string }
    const seeds = new Map<string, Seed>()
    const plant = (name: string, stage: string, added: string): void => {
      const key = companyKey(name)
      if (key && !seeds.has(key)) seeds.set(key, { name: name.trim(), stage, added })
    }
    for (const row of db.prepare('SELECT company, stage, found FROM opportunities ORDER BY last_touch DESC, id DESC').all()) {
      const { company, stage, found } = row as { company: string; stage: string; found: string }
      plant(company, stage, found)
    }
    for (const row of db.prepare('SELECT company, sent AS added FROM contacts ORDER BY sent DESC').all()) {
      const { company, added } = row as { company: string; added: string }
      plant(company, 'scaleup', added)
    }
    for (const table of ['discarded', 'email_waiting'] as const) {
      for (const row of db.prepare(`SELECT company, substr(at, 1, 10) AS added FROM ${table} ORDER BY at DESC`).all()) {
        const { company, added } = row as { company: string; added: string }
        plant(company, 'scaleup', added)
      }
    }
    for (const row of db.prepare('SELECT company, added FROM never_show').all()) {
      const { company, added } = row as { company: string; added: string }
      plant(company, 'scaleup', added)
    }
    const insert = db.prepare("INSERT INTO companies (name, key, stage, notes, added) VALUES (?, ?, ?, '', ?)")
    for (const [key, seed] of seeds) insert.run(seed.name, key, seed.stage || 'scaleup', seed.added || today())

    for (const row of db.prepare('SELECT company_key, why, added FROM never_show').all()) {
      const { company_key: key, why, added } = row as { company_key: string; why: string; added: string }
      db.prepare('UPDATE companies SET never_show = 1, never_why = ?, never_since = ? WHERE key = ?').run(why, added, key)
    }

    const ids = new Map<string, number>()
    for (const row of db.prepare('SELECT id, key FROM companies').all()) {
      const { id, key } = row as { id: number; key: string }
      ids.set(key, Number(id))
    }
    for (const table of tables) {
      const link = db.prepare(`UPDATE ${table} SET company_id = ? WHERE id = ?`)
      for (const row of db.prepare(`SELECT id, company FROM ${table}`).all()) {
        const { id, company } = row as { id: number; company: string }
        const companyId = ids.get(companyKey(company))
        if (companyId) link.run(companyId, id)
      }
    }
  },

  // Each job's work mode as a fixed label, read from the mode text it already has.
  db => {
    addColumns(db, 'opportunities', { work_mode: "TEXT NOT NULL DEFAULT 'not-stated'" })
    const set = db.prepare('UPDATE opportunities SET work_mode = ? WHERE id = ?')
    for (const row of db.prepare('SELECT id, mode FROM opportunities').all()) {
      const { id, mode } = row as { id: number; mode: string | null }
      set.run(workModeOf(mode ?? ''), id)
    }
    db.exec('CREATE INDEX IF NOT EXISTS opportunities_work_mode ON opportunities (work_mode)')
  },

  // Two links per job: where it was found on a portal, and where the application goes (`link`).
  // Until now `link` held the portal's, so a portal link moves across as both.
  db => {
    addColumns(db, 'opportunities', { portal_link: 'TEXT' })
    db.exec(`UPDATE opportunities SET portal_link = link
      WHERE link LIKE '%linkedin.com/%' OR link LIKE '%wellfound.com/%' OR link LIKE '%angel.co/%' OR link LIKE '%instahyre.com/%'`)
  },

  // The fewest years of experience a job asks for, as Claude reads it from the posting. Empty until read.
  db => {
    addColumns(db, 'opportunities', { min_years: 'INTEGER' })
  },

  // The posting link for older LinkedIn and Instahyre jobs, built from the job id in each portal's own
  // address format. Sources without a known format stay empty, for the user to paste.
  db => {
    db.exec(`UPDATE opportunities SET portal_link = 'https://www.linkedin.com/jobs/view/' || job_id || '/'
      WHERE portal_link IS NULL AND lower(portal) = 'linkedin' AND job_id GLOB '[0-9]*' AND job_id NOT GLOB '*[^0-9]*'`)
    db.exec(`UPDATE opportunities SET portal_link = 'https://www.instahyre.com/job-' || job_id || '/'
      WHERE portal_link IS NULL AND lower(portal) = 'instahyre' AND job_id GLOB '[0-9]*' AND job_id NOT GLOB '*[^0-9]*'`)
  },

  // A person is a request sent or a connection. Messaged and referred were connections:
  // they stay connected, and their dates stay as history.
  db => {
    db.exec(`UPDATE contacts SET state = 'accepted', accepted_at = COALESCE(accepted_at, messaged_at, referred_at, sent)
      WHERE state IN ('messaged', 'referred')`)
  },

  // The rebuild: jobs (discarded postings too), people with the positions they hold,
  // outreach, one history in activity, and one row per email. See rebuildSchema.
  db => rebuildSchema(db),

  // The words a job's years rest on: the description's, or the portal's own field when the description states none.
  db => addColumns(db, 'jobs', { years_quote: 'TEXT' }),

  // Chats with Claude: each one, and every line of it.
  db =>
    db.exec(`
      CREATE TABLE chats (
        id INTEGER PRIMARY KEY,
        title TEXT NOT NULL,
        created TEXT NOT NULL,
        updated TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE chat_items (
        id INTEGER PRIMARY KEY,
        chat_id INTEGER NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
        at TEXT NOT NULL,
        kind TEXT NOT NULL,
        text TEXT NOT NULL,
        is_error INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX chat_items_chat ON chat_items (chat_id);
    `),

  // The model a chat picked; none follows the default in Settings.
  db => addColumns(db, 'chats', { model: 'TEXT' }),

  // Each session of a run in a row of its own, and each step tagged with its
  // session, so a past run shows as it ran. Past hunts are rebuilt from their steps.
  db => {
    db.exec(`
      CREATE TABLE run_lanes (
        run_id INTEGER NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        title TEXT NOT NULL,
        subtitle TEXT,
        portal TEXT,
        job_id INTEGER,
        status TEXT NOT NULL,
        started TEXT,
        ended TEXT,
        result TEXT,
        turns INTEGER NOT NULL DEFAULT 0,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        ms INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (run_id, key)
      );
    `)
    addColumns(db, 'run_events', { lane: 'TEXT' })
    addColumns(db, 'runs', { subtitle: 'TEXT', at_once: 'INTEGER NOT NULL DEFAULT 1' })
    backfillHuntLanes(db)
  },

  // A star the user puts on a job, to come back to it.
  db => addColumns(db, 'jobs', { starred: 'INTEGER NOT NULL DEFAULT 0' }),

  // Each application that went out, with its form as it was sent: every question and the answer it held.
  db =>
    db.exec(`
      CREATE TABLE applications (
        id INTEGER PRIMARY KEY,
        job_id INTEGER NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
        run_id INTEGER,
        lane TEXT,
        sent TEXT NOT NULL,
        route TEXT NOT NULL,
        by_user INTEGER NOT NULL DEFAULT 0,
        url TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        fields TEXT NOT NULL DEFAULT '[]'
      );
      CREATE INDEX applications_job ON applications (job_id);
      CREATE INDEX applications_run ON applications (run_id);
    `),

  // Funded startups: what a funding hunt kept of a company, the people there to write to, and each message to them.
  db =>
    db.exec(`
      CREATE TABLE funded (
        company_id INTEGER PRIMARY KEY REFERENCES companies (id),
        stage TEXT NOT NULL,
        about TEXT NOT NULL DEFAULT '',
        round TEXT NOT NULL DEFAULT 'not-stated',
        raised TEXT NOT NULL DEFAULT '',
        announced TEXT,
        investors TEXT NOT NULL DEFAULT '',
        line TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL,
        source_link TEXT,
        location TEXT NOT NULL DEFAULT '',
        roles TEXT NOT NULL DEFAULT '',
        careers_url TEXT,
        careers_checked TEXT,
        score INTEGER,
        score_reasons TEXT,
        rule_reason TEXT,
        rule_line TEXT,
        run_id INTEGER,
        added TEXT NOT NULL,
        updated TEXT NOT NULL
      );
      CREATE INDEX funded_stage ON funded (stage);
      CREATE INDEX funded_run ON funded (run_id);

      CREATE TABLE funded_people (
        id INTEGER PRIMARY KEY,
        company_id INTEGER NOT NULL REFERENCES companies (id),
        name TEXT NOT NULL,
        name_key TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        email TEXT,
        email_source TEXT,
        email_note TEXT NOT NULL DEFAULT '',
        linkedin_url TEXT,
        person_id INTEGER REFERENCES people (id),
        added TEXT NOT NULL,
        UNIQUE (company_id, name_key)
      );

      CREATE TABLE funded_messages (
        id INTEGER PRIMARY KEY,
        person_id INTEGER NOT NULL REFERENCES funded_people (id) ON DELETE CASCADE,
        company_id INTEGER NOT NULL REFERENCES companies (id),
        kind TEXT NOT NULL DEFAULT 'first',
        channel TEXT NOT NULL,
        to_address TEXT,
        subject TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL,
        facts TEXT NOT NULL DEFAULT '[]',
        state TEXT NOT NULL DEFAULT 'draft',
        created TEXT NOT NULL,
        sent TEXT,
        thread_id TEXT,
        run_id INTEGER,
        sent_run_id INTEGER
      );
      CREATE INDEX funded_messages_company ON funded_messages (company_id);
      CREATE INDEX funded_messages_state ON funded_messages (state);
    `),
  // A star on a funded startup, and where it is as far as the user could work for it: what the Funded page filters by.
  db =>
    db.exec(`
      ALTER TABLE funded ADD COLUMN starred INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE funded ADD COLUMN place TEXT;
    `),

  // The daily routine: a run whose steps are runs of their own, the jobs it left for the user,
  // the accounts it made on careers sites, and the people a message would not reach.
  db =>
    db.exec(`
      ALTER TABLE runs ADD COLUMN parent_id INTEGER;
      ALTER TABLE run_lanes ADD COLUMN child_id INTEGER;
      CREATE INDEX runs_parent ON runs (parent_id);
      ALTER TABLE applications ADD COLUMN reviewed INTEGER NOT NULL DEFAULT 1;

      CREATE TABLE left_jobs (
        job_id INTEGER PRIMARY KEY REFERENCES jobs (id) ON DELETE CASCADE,
        run_id INTEGER,
        at TEXT NOT NULL,
        reason TEXT NOT NULL,
        need TEXT NOT NULL,
        questions TEXT NOT NULL DEFAULT '[]',
        tries INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE accounts (
        id INTEGER PRIMARY KEY,
        host TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL,
        how TEXT NOT NULL,
        secret TEXT,
        made TEXT NOT NULL,
        used TEXT NOT NULL
      );

      CREATE TABLE message_tries (
        person_id INTEGER PRIMARY KEY REFERENCES people (id) ON DELETE CASCADE,
        tries INTEGER NOT NULL,
        last TEXT NOT NULL,
        why TEXT NOT NULL
      );
    `),

  // When a session last looked for people at a company and found nobody to ask: a routine leaves it alone for a while.
  db => db.exec('ALTER TABLE companies ADD COLUMN looked TEXT'),

  // Where a step left for the user is done, such as the email that asks for it.
  db => db.exec('ALTER TABLE left_jobs ADD COLUMN link TEXT'),

  // How the app got into each site an application went to: which account, never its password.
  db =>
    db.exec(`
      CREATE TABLE job_logins (
        id INTEGER PRIMARY KEY,
        job_id INTEGER NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
        run_id INTEGER,
        host TEXT NOT NULL,
        how TEXT NOT NULL,
        email TEXT,
        failed INTEGER NOT NULL DEFAULT 0,
        at TEXT NOT NULL,
        UNIQUE (job_id, run_id, host)
      );
    `),

  // A referral that came with a link of its own to apply through, and whose referral each application went out with.
  db => {
    db.exec(`
      CREATE TABLE referrals (
        job_id INTEGER PRIMARY KEY REFERENCES jobs (id) ON DELETE CASCADE,
        person_id INTEGER REFERENCES people (id),
        name TEXT NOT NULL DEFAULT '',
        link TEXT NOT NULL,
        apply_by TEXT,
        email_id INTEGER REFERENCES emails (id),
        at TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'new',
        tried TEXT,
        note TEXT NOT NULL DEFAULT ''
      );
    `)
    addColumns(db, 'applications', { referred_by: 'TEXT' })
  },

  // Conversations on LinkedIn as the app read them, and the answers written for the user to send.
  db =>
    db.exec(`
      CREATE TABLE conversations (
        id INTEGER PRIMARY KEY,
        thread TEXT NOT NULL UNIQUE,
        person_id INTEGER REFERENCES people (id),
        job_id INTEGER REFERENCES jobs (id) ON DELETE SET NULL,
        name TEXT NOT NULL,
        headline TEXT NOT NULL DEFAULT '',
        profile_url TEXT,
        messages TEXT NOT NULL DEFAULT '[]',
        seen TEXT NOT NULL DEFAULT '',
        meaning TEXT,
        note TEXT NOT NULL DEFAULT '',
        read_at TEXT NOT NULL,
        run_id INTEGER
      );
      CREATE INDEX conversations_person ON conversations (person_id);
      CREATE INDEX conversations_job ON conversations (job_id);
      CREATE INDEX conversations_run ON conversations (run_id);

      CREATE TABLE replies (
        id INTEGER PRIMARY KEY,
        kind TEXT NOT NULL,
        person_id INTEGER REFERENCES people (id),
        job_id INTEGER REFERENCES jobs (id) ON DELETE CASCADE,
        conversation_id INTEGER REFERENCES conversations (id),
        draft TEXT NOT NULL,
        resume INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL DEFAULT 'waiting',
        at TEXT NOT NULL,
        done TEXT,
        run_id INTEGER
      );
      CREATE INDEX replies_state ON replies (state);
    `),

  // What is open with someone who is helping, whose move it is, and when a follow-up is due. "Will refer" becomes helping.
  db => {
    addColumns(db, 'outreach', { next_who: 'TEXT', next_text: 'TEXT', next_on: 'TEXT', next_from: 'TEXT', next_quote: 'TEXT', follow_ups: 'INTEGER NOT NULL DEFAULT 0' })
    db.exec(`
      UPDATE outreach SET state = 'helping' WHERE state = 'will-refer';
      UPDATE conversations SET meaning = 'helping' WHERE meaning = 'will-refer';
      UPDATE activity SET to_state = 'helping' WHERE kind = 'outreach' AND to_state = 'will-refer';
      UPDATE activity SET from_state = 'helping' WHERE kind = 'outreach' AND from_state = 'will-refer';
    `)
  },

  // A PDF the user picked to go with an answer, in place of the resume.
  db => addColumns(db, 'replies', { file: 'TEXT' }),

  // Whether a careers site took the app's password. Sites whose sign-in was left for the user never did: their history said
  // an account was made there, and the next run may try them again, since it can now reset the password.
  db => {
    addColumns(db, 'accounts', { state: "TEXT NOT NULL DEFAULT 'new'" })
    db.exec(`
      UPDATE accounts SET state = 'works';
      UPDATE accounts SET state = 'refused' WHERE how = 'password' AND host IN (
        SELECT g.host FROM job_logins g JOIN left_jobs l ON l.job_id = g.job_id AND l.run_id = g.run_id WHERE l.reason = 'account');
      DELETE FROM activity WHERE kind = 'login' AND text IN (SELECT 'Made an account on ' || host FROM accounts WHERE state = 'refused');
      UPDATE job_logins SET how = 'own', failed = 1 WHERE host IN (SELECT host FROM accounts WHERE state = 'refused')
        AND EXISTS (SELECT 1 FROM left_jobs l WHERE l.job_id = job_logins.job_id AND l.run_id = job_logins.run_id AND l.reason = 'account');
      DELETE FROM left_jobs WHERE reason = 'account' AND EXISTS (
        SELECT 1 FROM job_logins g JOIN accounts a ON a.host = g.host AND a.state = 'refused' WHERE g.job_id = left_jobs.job_id AND g.run_id = left_jobs.run_id);
    `)
  },

  // A job that waits for a referral before it is applied to: until when, whether the user picked that day, and the posting's own last day.
  db => addColumns(db, 'jobs', { apply_on: 'TEXT', apply_from: 'TEXT', closes_on: 'TEXT' }),
]

type StepRow = { id: number; at: string; kind: string; text: string }

/** How a session ended, from the kind of its last step: the line it ends on is logged as good, error or a plain step. */
const endedAs = (step: StepRow): { status: string; result: string | null } =>
  step.kind === 'good' || step.kind === 'error'
    ? { status: step.kind === 'good' ? 'done' : 'failed', result: step.text }
    : { status: 'stopped', result: /^(Stopped|Not started)/.test(step.text) ? step.text : null }

/**
 * Hunts run before sessions had rows of their own, rebuilt from their steps.
 * With several sessions each step starts with its session's name, which for a
 * hunt is the portal's; a hunt of one session owns every step. A session's
 * times are its first and last step.
 */
function backfillHuntLanes(db: DatabaseSync): void {
  const addLane = db.prepare('INSERT INTO run_lanes (run_id, key, title, portal, status, started, ended, result) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
  const tag = db.prepare('UPDATE run_events SET lane = ? WHERE id = ?')
  const setAtOnce = db.prepare('UPDATE runs SET at_once = ? WHERE id = ?')
  const hunts = db.prepare("SELECT id, title, portal, status, started, ended, result FROM runs WHERE flow = 'hunt'").all() as {
    id: number
    title: string
    portal: string | null
    status: string
    started: string
    ended: string | null
    result: string | null
  }[]
  for (const run of hunts) {
    const steps = db.prepare('SELECT id, at, kind, text FROM run_events WHERE run_id = ? ORDER BY id').all(run.id) as StepRow[]
    const portals = (Object.entries(PORTAL_NAMES) as [Portal, string][])
      .filter(([, name]) => steps.some(step => step.text.startsWith(`${name}: `)))
      .sort(([, a], [, b]) => run.title.indexOf(a) - run.title.indexOf(b))
    if (portals.length === 0) {
      const title = run.portal && run.portal in PORTAL_NAMES ? PORTAL_NAMES[run.portal as Portal] : run.title
      const status = ['done', 'failed', 'stopped'].includes(run.status) ? run.status : 'stopped'
      addLane.run(run.id, '0', title, run.portal, status, run.started, run.ended, run.result)
      for (const step of steps) tag.run('0', step.id)
      continue
    }
    portals.forEach(([portal, name], i) => {
      const prefix = `${name}: `
      const mine = steps.filter(step => step.text.startsWith(prefix))
      for (const step of mine) tag.run(String(i), step.id)
      const last = mine[mine.length - 1]!
      const ended = endedAs({ ...last, text: last.text.slice(prefix.length) })
      addLane.run(run.id, String(i), name, portal, ended.status, mine[0]!.at, last.at, ended.result)
    })
    setAtOnce.run(Math.min(AT_ONCE, portals.length), run.id)
  }
}

const STATUS_MOVES: Record<string, string> = {
  found: 'found',
  applied: 'applied',
  outreach: 'outreached',
  replied: 'interview',
  screen: 'interview',
  onsite: 'interview',
  offer: 'offer',
  rejected: 'rejected',
  dead: 'dead',
}

/** A source as the new list names it: a portal, or `manual` for anything else, such as "apple careers". */
function sourceOf(portal: string): string {
  const value = portal.trim().toLowerCase()
  const known = PORTALS.find(one => value === one || value.startsWith(`${one} `))
  return known ?? 'manual'
}

/**
 * The data model the app is rebuilt on. Jobs take the opportunities and the
 * discarded postings (as status discarded); people take the contacts, each with
 * a current position at their company; the history of jobs and people moves to
 * activity; the emails the check read become one table. Company names stay on
 * companies only.
 */
function rebuildSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE jobs (
      id INTEGER PRIMARY KEY,
      company_id INTEGER NOT NULL REFERENCES companies (id),
      role TEXT NOT NULL,
      status TEXT NOT NULL,
      found TEXT NOT NULL,
      portal TEXT NOT NULL,
      portal_link TEXT UNIQUE,
      link TEXT,
      req_id TEXT,
      apply_route TEXT,
      posting_state TEXT,
      posting_checked TEXT,
      posting_note TEXT,
      work_mode TEXT NOT NULL DEFAULT 'not-stated',
      pay TEXT,
      min_years INTEGER,
      applicants TEXT NOT NULL DEFAULT '',
      score INTEGER,
      score_reasons TEXT,
      discard_reason TEXT,
      discard_line TEXT,
      notes TEXT NOT NULL DEFAULT '',
      updated_at TEXT
    );
    CREATE INDEX jobs_company ON jobs (company_id);
    CREATE INDEX jobs_status ON jobs (status);

    CREATE TABLE people (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      headline TEXT NOT NULL DEFAULT '',
      profile_url TEXT NOT NULL UNIQUE,
      state TEXT NOT NULL,
      added TEXT NOT NULL
    );

    CREATE TABLE positions (
      id INTEGER PRIMARY KEY,
      person_id INTEGER NOT NULL REFERENCES people (id),
      company_id INTEGER NOT NULL REFERENCES companies (id),
      current INTEGER NOT NULL DEFAULT 1,
      UNIQUE (person_id, company_id)
    );
    CREATE INDEX positions_company ON positions (company_id);

    CREATE TABLE outreach (
      id INTEGER PRIMARY KEY,
      job_id INTEGER NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
      person_id INTEGER NOT NULL REFERENCES people (id),
      message TEXT NOT NULL,
      resume INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL DEFAULT 'sent',
      sent TEXT NOT NULL,
      UNIQUE (job_id, person_id)
    );
    CREATE INDEX outreach_person ON outreach (person_id);

    CREATE TABLE emails (
      id INTEGER PRIMARY KEY,
      gmail_id TEXT NOT NULL UNIQUE,
      thread_id TEXT NOT NULL,
      run_id INTEGER,
      seen_at TEXT NOT NULL,
      outcome TEXT NOT NULL DEFAULT 'skipped',
      company_id INTEGER REFERENCES companies (id),
      job_id INTEGER REFERENCES jobs (id) ON DELETE SET NULL,
      person_id INTEGER REFERENCES people (id),
      subject TEXT,
      sender TEXT,
      date TEXT,
      link TEXT
    );
    CREATE INDEX emails_run ON emails (run_id);

    CREATE TABLE activity (
      id INTEGER PRIMARY KEY,
      at TEXT NOT NULL,
      kind TEXT NOT NULL,
      job_id INTEGER REFERENCES jobs (id) ON DELETE CASCADE,
      person_id INTEGER REFERENCES people (id),
      company_id INTEGER REFERENCES companies (id),
      from_state TEXT,
      to_state TEXT,
      text TEXT NOT NULL,
      run_id INTEGER,
      email_id INTEGER REFERENCES emails (id),
      undone_at TEXT
    );
    CREATE INDEX activity_job ON activity (job_id);
    CREATE INDEX activity_person ON activity (person_id);
    CREATE INDEX activity_company ON activity (company_id);
    CREATE INDEX activity_email ON activity (email_id);
  `)

  // Jobs keep their ids, so runs and their history still point at them.
  const insertJob = db.prepare(`INSERT INTO jobs (id, company_id, role, status, found, portal, portal_link, link, apply_route, posting_state,
    posting_checked, posting_note, work_mode, pay, min_years, applicants, score, score_reasons, notes, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const links = new Set<string>()
  for (const row of db.prepare('SELECT * FROM opportunities ORDER BY id').all()) {
    const o = row as Record<string, string | number | null>
    const portalLink = (o['portal_link'] as string | null) || null
    if (portalLink) links.add(portalLink)
    insertJob.run(
      o['id'] as number,
      o['company_id'] as number,
      o['role'] as string,
      STATUS_MOVES[String(o['status'])] ?? 'found',
      o['found'] as string,
      sourceOf(String(o['portal'] ?? '')),
      portalLink,
      (o['link'] as string | null) || null,
      o['apply_route'] ?? null,
      o['posting_state'] ?? null,
      o['posting_checked'] ?? null,
      o['posting_note'] ?? null,
      (o['work_mode'] as string | null) ?? 'not-stated',
      o['pay'] ?? null,
      o['min_years'] ?? null,
      String(o['applicants'] ?? ''),
      o['score'] ?? null,
      o['score_reasons'] ?? null,
      String(o['notes'] ?? ''),
      (o['updated_at'] as string | null) ?? (o['last_touch'] as string | null),
    )
  }

  const addActivity = db.prepare(`INSERT INTO activity (at, kind, job_id, person_id, company_id, from_state, to_state, text, run_id, email_id, undone_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)

  // Discarded postings become jobs; one the tracker already holds is left as it is.
  const insertDiscarded = db.prepare(`INSERT INTO jobs (company_id, role, status, found, portal, portal_link, link, discard_reason, discard_line, updated_at)
    VALUES (?, ?, 'discarded', ?, ?, ?, NULL, ?, ?, ?)`)
  for (const row of db.prepare('SELECT * FROM discarded ORDER BY at, id').all()) {
    const d = row as Record<string, string | number | null>
    const portalLink = (d['link'] as string | null) || null
    if (portalLink && links.has(portalLink)) continue
    if (portalLink) links.add(portalLink)
    const at = String(d['at'])
    const result = insertDiscarded.run(
      d['company_id'] as number,
      d['role'] as string,
      at.slice(0, 10),
      sourceOf(String(d['portal'] ?? '')),
      portalLink,
      d['reason'] as string,
      d['line'] as string,
      at,
    )
    addActivity.run(at, 'status', Number(result.lastInsertRowid), null, null, null, 'discarded', `Discarded by run ${d['run_id'] ?? '?'}`, d['run_id'] ?? null, null, null)
  }

  // A job's history: status changes read from their words, the rest as notes.
  for (const row of db.prepare('SELECT opportunity_id, at, text, run_id FROM opportunity_events ORDER BY id').all()) {
    const e = row as { opportunity_id: number; at: string; text: string; run_id: number | null }
    const set = e.text.match(/^Status set to (\w+)/)
    const found = /^Found by run/.test(e.text)
    const to = set ? (STATUS_MOVES[set[1]!] ?? set[1]!) : found ? 'found' : null
    addActivity.run(e.at, to ? 'status' : 'note', e.opportunity_id, null, null, null, to, e.text, e.run_id, null, null)
  }

  // People keep their ids; each holds a current position at the company recorded for them.
  const insertPerson = db.prepare('INSERT INTO people (id, name, headline, profile_url, state, added) VALUES (?, ?, ?, ?, ?, ?)')
  const insertPosition = db.prepare('INSERT INTO positions (person_id, company_id, current) VALUES (?, ?, 1)')
  for (const row of db.prepare('SELECT * FROM contacts ORDER BY id').all()) {
    const c = row as Record<string, string | number | null>
    const id = c['id'] as number
    const name = String(c['name'])
    const companyId = c['company_id'] as number
    const sent = (c['sent'] as string | null) || null
    insertPerson.run(id, name, String(c['role'] ?? ''), c['profile_url'] as string, c['state'] === 'accepted' ? 'connected' : 'requested', sent ?? today())
    insertPosition.run(id, companyId)
    if (sent) addActivity.run(sent, 'request-sent', null, id, companyId, null, 'requested', `Request sent to ${name}`, c['run_id'] ?? null, null, null)
    if (c['accepted_at']) addActivity.run(c['accepted_at'], 'connected', null, id, companyId, 'requested', 'connected', `${name} connected`, null, null, null)
    if (c['messaged_at']) addActivity.run(c['messaged_at'], 'note', null, id, companyId, null, null, `Referral message sent to ${name}`, null, null, null)
    if (c['referred_at']) addActivity.run(c['referred_at'], 'note', null, id, companyId, null, null, `${name} referred you`, null, null, null)
  }

  // Emails the check read, one row each; a change it made becomes activity that names its email.
  const insertEmail = db.prepare(`INSERT INTO emails (gmail_id, thread_id, run_id, seen_at, outcome, company_id, job_id, person_id, subject, sender, date, link)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  for (const row of db.prepare('SELECT key, thread_id, run_id, seen_at, opened FROM email_seen').all()) {
    const e = row as { key: string; thread_id: string; run_id: number | null; seen_at: string; opened: number }
    insertEmail.run(e.key, e.thread_id, e.run_id, e.seen_at, e.opened ? 'matched' : 'skipped', null, null, null, null, null, null, null)
  }
  for (const row of db.prepare('SELECT * FROM email_changes ORDER BY id').all()) {
    const c = row as Record<string, string | number | null>
    const isJob = c['kind'] !== 'contact'
    const targetId = c['target_id'] as number
    const exists = db.prepare(`SELECT 1 FROM ${isJob ? 'jobs' : 'people'} WHERE id = ?`).get(targetId)
    if (!exists) continue
    const companyId = isJob
      ? ((db.prepare('SELECT company_id FROM jobs WHERE id = ?').get(targetId) as { company_id: number }).company_id)
      : ((db.prepare('SELECT company_id FROM positions WHERE person_id = ? LIMIT 1').get(targetId) as { company_id: number } | undefined)?.company_id ?? null)
    const email = insertEmail.run(`change-${c['id']}`, '', c['run_id'] ?? null, c['at'] as string, 'matched', companyId,
      isJob ? targetId : null, isJob ? null : targetId, c['email_subject'] as string, c['email_from'] as string, c['email_date'] as string, c['email_link'] as string)
    const from = isJob ? (STATUS_MOVES[String(c['from_state'])] ?? c['from_state']) : c['from_state'] === 'pending' ? 'requested' : 'connected'
    const to = isJob ? (STATUS_MOVES[String(c['to_state'])] ?? c['to_state']) : c['to_state'] === 'pending' ? 'requested' : 'connected'
    addActivity.run(...([c['at'], isJob ? 'status' : 'connected', isJob ? targetId : null, isJob ? null : targetId, isJob ? null : companyId,
      from ?? null, to ?? null, String(c['note'] ?? ''), c['run_id'] ?? null, Number(email.lastInsertRowid), c['undone_at'] ?? null] as SQLInputValue[]))
  }

  db.exec(`
    ALTER TABLE runs RENAME COLUMN opportunity_id TO job_id;
    DROP TABLE opportunity_events;
    DROP TABLE opportunities;
    DROP TABLE discarded;
    DROP TABLE contacts;
    DROP TABLE email_seen;
    DROP TABLE email_changes;
    DROP TABLE email_waiting;
    DROP TABLE never_show;
  `)
}

export const SCHEMA_VERSION = MIGRATIONS.length

/**
 * Opens the app's database and brings it up to date. Only the main process
 * opens it, through Node's built-in SQLite.
 */
export function openDatabase(path: string): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec('PRAGMA foreign_keys = ON')
  const version = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)
  // A database with data in it is copied before it changes shape, so a migration can always be undone by hand.
  if (version > 0 && version < MIGRATIONS.length) {
    const copy = `${path.replace(/\.db$/, '')}.before-v${MIGRATIONS.length}.db`
    if (!existsSync(copy)) db.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`)
  }
  for (let i = version; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN')
    try {
      MIGRATIONS[i]!(db)
      db.exec(`PRAGMA user_version = ${i + 1}`)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  return db
}

/** A question reduced for matching, so "Notice period?" finds "notice period". */
export function questionKey(question: string): string {
  return question.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

/** Page arithmetic shared by every paged list. */
export function paging(total: number, page: number, pageSize: number): { at: number; pages: number } {
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const at = Math.min(Math.max(0, Math.trunc(page) || 0), pages - 1)
  return { at, pages }
}
