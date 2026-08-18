const session = require('express-session');
const db = require('./db').raw;

// A minimal, real session store backed by the same SQLite database as
// everything else in this app. express-session ships with an in-memory
// store by default, which loses every logged-in session on restart —
// not acceptable for anything beyond local testing.
class SqliteStore extends session.Store {
  constructor() {
    super();
    // Clear expired sessions on boot so the table doesn't grow forever.
    db.prepare(`DELETE FROM sessions WHERE expires_at < ?`).run(Date.now());
  }

  get(sid, callback) {
    try {
      const row = db.prepare(`SELECT data, expires_at FROM sessions WHERE sid = ?`).get(sid);
      if (!row || row.expires_at < Date.now()) return callback(null, null);
      callback(null, JSON.parse(row.data));
    } catch (err) {
      callback(err);
    }
  }

  set(sid, sessionData, callback) {
    try {
      const maxAge = sessionData.cookie?.maxAge || 1000 * 60 * 60 * 24 * 7; // default 7 days
      const expiresAt = Date.now() + maxAge;
      db.prepare(`
        INSERT INTO sessions (sid, data, expires_at) VALUES (?, ?, ?)
        ON CONFLICT(sid) DO UPDATE SET data = excluded.data, expires_at = excluded.expires_at
      `).run(sid, JSON.stringify(sessionData), expiresAt);
      callback(null);
    } catch (err) {
      callback(err);
    }
  }

  destroy(sid, callback) {
    try {
      db.prepare(`DELETE FROM sessions WHERE sid = ?`).run(sid);
      callback(null);
    } catch (err) {
      callback(err);
    }
  }

  touch(sid, sessionData, callback) {
    this.set(sid, sessionData, callback);
  }
}

module.exports = SqliteStore;
