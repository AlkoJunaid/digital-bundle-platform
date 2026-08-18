const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, '..', 'data.sqlite'));
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS orders (
    reference_id TEXT PRIMARY KEY,
    paypal_order_id TEXT,
    cart_json TEXT NOT NULL,
    total REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'CREATED',
    customer_email TEXT,
    customer_phone_country_code TEXT,
    customer_phone_number TEXT,
    capture_result_json TEXT,
    fulfillments_json TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Lets us look an order up by the PayPal order id too, since the
  -- capture step only receives that, not our internal reference_id.
  CREATE INDEX IF NOT EXISTS idx_paypal_order_id ON orders(paypal_order_id);
`);

function createOrder({ referenceId, cart, total, customerEmail, phoneCountryCode, phoneNumber }) {
  db.prepare(`
    INSERT INTO orders (reference_id, cart_json, total, status, customer_email, customer_phone_country_code, customer_phone_number)
    VALUES (@referenceId, @cartJson, @total, 'CREATED', @customerEmail, @phoneCountryCode, @phoneNumber)
  `).run({
    referenceId,
    cartJson: JSON.stringify(cart),
    total,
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
};
