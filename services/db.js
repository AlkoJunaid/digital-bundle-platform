const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, '..', 'data.sqlite'));
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    name TEXT,
    picture TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS orders (
    reference_id TEXT PRIMARY KEY,
    paypal_order_id TEXT,
    user_id TEXT,
    cart_json TEXT NOT NULL,
    total REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'CREATED',
    customer_email TEXT,
    customer_phone_country_code TEXT,
    customer_phone_number TEXT,
    capture_result_json TEXT,
    fulfillments_json TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE INDEX IF NOT EXISTS idx_paypal_order_id ON orders(paypal_order_id);
  CREATE INDEX IF NOT EXISTS idx_orders_user_id ON orders(user_id);
`);

function upsertUser({ id, email, name, picture }) {
  db.prepare(`
    INSERT INTO users (id, email, name, picture) VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET email = excluded.email, name = excluded.name, picture = excluded.picture
  `).run(id, email, name, picture);
  return db.prepare(`SELECT * FROM users WHERE id = ?`).get(id);
}

function getUserById(id) {
  return db.prepare(`SELECT * FROM users WHERE id = ?`).get(id);
}

function getOrdersByUserId(userId) {
  return db.prepare(`SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC`).all(userId);
}

function createOrder({ referenceId, cart, total, userId, customerEmail, phoneCountryCode, phoneNumber }) {
  db.prepare(`
    INSERT INTO orders (reference_id, cart_json, total, status, user_id, customer_email, customer_phone_country_code, customer_phone_number)
    VALUES (@referenceId, @cartJson, @total, 'CREATED', @userId, @customerEmail, @phoneCountryCode, @phoneNumber)
  `).run({
    referenceId,
    cartJson: JSON.stringify(cart),
    total,
    userId: userId || null,
    customerEmail: customerEmail || null,
    phoneCountryCode: phoneCountryCode || null,
    phoneNumber: phoneNumber || null,
  });
}

function attachPaypalOrderId(referenceId, paypalOrderId) {
  db.prepare(`UPDATE orders SET paypal_order_id = ?, updated_at = datetime('now') WHERE reference_id = ?`)
    .run(paypalOrderId, referenceId);
}

function getByPaypalOrderId(paypalOrderId) {
  return db.prepare(`SELECT * FROM orders WHERE paypal_order_id = ?`).get(paypalOrderId);
}

function getByReferenceId(referenceId) {
  return db.prepare(`SELECT * FROM orders WHERE reference_id = ?`).get(referenceId);
}

function markCaptured(paypalOrderId, captureResult) {
  db.prepare(`
    UPDATE orders SET status = 'CAPTURED', capture_result_json = ?, updated_at = datetime('now')
    WHERE paypal_order_id = ?
  `).run(JSON.stringify(captureResult), paypalOrderId);
}

function markFulfilled(paypalOrderId, fulfillments) {
  db.prepare(`
    UPDATE orders SET status = 'FULFILLED', fulfillments_json = ?, updated_at = datetime('now')
    WHERE paypal_order_id = ?
  `).run(JSON.stringify(fulfillments), paypalOrderId);
}

function markFailed(paypalOrderId, errorMessage) {
  db.prepare(`
    UPDATE orders SET status = 'FAILED', fulfillments_json = ?, updated_at = datetime('now')
    WHERE paypal_order_id = ?
  `).run(JSON.stringify({ error: errorMessage }), paypalOrderId);
}

module.exports = {
  createOrder,
  attachPaypalOrderId,
  getByPaypalOrderId,
  getByReferenceId,
  markCaptured,
  markFulfilled,
  markFailed,
  upsertUser,
  getUserById,
  getOrdersByUserId,
  raw: db,
};
