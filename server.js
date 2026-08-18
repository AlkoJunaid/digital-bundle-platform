require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');

const paypal = require('./services/paypal');
const reloadly = require('./services/reloadly');
const db = require('./services/db');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const hasReloadlyKeys = Boolean(
  process.env.RELOADLY_CLIENT_ID && process.env.RELOADLY_CLIENT_ID !== 'your_reloadly_client_id'
);
const hasPaypalKeys = Boolean(
  process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_ID !== 'your_paypal_client_id'
);
const hasWebhookId = Boolean(
  process.env.PAYPAL_WEBHOOK_ID && process.env.PAYPAL_WEBHOOK_ID !== 'your_paypal_webhook_id'
);

const MOCK_CATALOG = [
  { id: 'gc-amazon-25', type: 'giftcard', name: 'Amazon Gift Card', denomination: 25, price: 25.0, brand: 'Amazon', accent: '#FF9900' },
  { id: 'gc-steam-20', type: 'giftcard', name: 'Steam Wallet Code', denomination: 20, price: 20.0, brand: 'Steam', accent: '#1B2838' },
  { id: 'gc-google-15', type: 'giftcard', name: 'Google Play Gift Card', denomination: 15, price: 15.0, brand: 'Google Play', accent: '#00A94F' },
  { id: 'gc-playstation-20', type: 'giftcard', name: 'PlayStation Store Card', denomination: 20, price: 20.0, brand: 'PlayStation', accent: '#0070D1' },
  { id: 'gc-xbox-25', type: 'giftcard', name: 'Xbox Gift Card', denomination: 25, price: 25.0, brand: 'Xbox', accent: '#107C10' },
  { id: 'gc-netflix-30', type: 'giftcard', name: 'Netflix Gift Card', denomination: 30, price: 30.0, brand: 'Netflix', accent: '#E50914' },
  { id: 'gc-spotify-10', type: 'giftcard', name: 'Spotify Gift Card', denomination: 10, price: 10.0, brand: 'Spotify', accent: '#1DB954' },
  { id: 'gc-apple-25', type: 'giftcard', name: 'Apple Gift Card', denomination: 25, price: 25.0, brand: 'Apple', accent: '#555555' },
  { id: 'topup-generic-10', type: 'topup', name: 'Mobile Top-up', denomination: 10, price: 10.0, brand: 'Any Carrier', accent: '#6B6858' },
  { id: 'topup-generic-25', type: 'topup', name: 'Mobile Top-up', denomination: 25, price: 25.0, brand: 'Any Carrier', accent: '#6B6858' },
];

app.get('/api/config', (req, res) => {
  res.json({
    paypalClientId: hasPaypalKeys ? process.env.PAYPAL_CLIENT_ID : null,
    liveMode: { paypal: hasPaypalKeys, reloadly: hasReloadlyKeys, webhook: hasWebhookId },
  });
});

app.get('/api/products', async (req, res) => {
  if (!hasReloadlyKeys) {
    return res.json({ source: 'mock', products: MOCK_CATALOG });
  }
  try {
    const live = await reloadly.listGiftCardProducts();
    res.json({ source: 'reloadly-live', products: live });
  } catch (err) {
    console.error('Falling back to mock catalog:', err.message);
    res.json({ source: 'mock (live fetch failed)', products: MOCK_CATALOG });
  }
});

function cartHasTopup(cart) {
  return cart.some((item) => {
    const p = MOCK_CATALOG.find((p) => p.id === item.id);
    return p && p.type === 'topup';
  });
}

// ---- Shared fulfillment logic, used by both the direct capture route
// and the webhook (belt-and-suspenders: whichever fires first wins,
// the other is a no-op thanks to the idempotency check). ----
async function fulfillOrder(order) {
  // Idempotency guard: never fulfill the same order twice.
  if (order.status === 'FULFILLED') {
    return JSON.parse(order.fulfillments_json);
  }

  const cart = JSON.parse(order.cart_json);
  const fulfillments = [];

  for (const item of cart) {
    const product = MOCK_CATALOG.find((p) => p.id === item.id);
    if (!product) continue;

    if (!hasReloadlyKeys) {
      fulfillments.push({
        product: product.name,
        status: 'DEMO_FULFILLED',
        code: `DEMO-CODE-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      });
      continue;
    }

    try {
      if (product.type === 'giftcard') {
        const result = await reloadly.orderGiftCard({
          productId: product.reloadlyProductId || product.id,
          quantity: item.quantity || 1,
          unitPrice: product.price,
          recipientEmail: order.customer_email,
          customIdentifier: order.reference_id,
        });
        fulfillments.push({ product: product.name, status: 'FULFILLED', result });
      } else if (product.type === 'topup') {
        if (!order.customer_phone_number || !order.customer_phone_country_code) {
          fulfillments.push({
            product: product.name,
            status: 'FAILED',
            error: 'No recipient phone number on file for this order',
          });
          continue;
        }
        const result = await reloadly.orderTopup({
          operatorId: product.reloadlyOperatorId, // must be resolved from listOperators() before going live
          amount: product.price,
          recipientNumber: order.customer_phone_number,
          recipientCountryCode: order.customer_phone_country_code,
          customIdentifier: order.reference_id,
        });
        fulfillments.push({ product: product.name, status: 'FULFILLED', result });
      }
    } catch (err) {
      fulfillments.push({ product: product.name, status: 'FAILED', error: err.message });
    }
  }

  db.markFulfilled(order.paypal_order_id, fulfillments);
  return fulfillments;
}

// Step 1: customer clicks PayPal button -> we create the order server-side
app.post('/api/paypal/create-order', async (req, res) => {
  try {
    const { cart, customerEmail, phoneCountryCode, phoneNumber } = req.body;
    if (!Array.isArray(cart) || cart.length === 0) {
      return res.status(400).json({ error: 'Cart is empty' });
    }
    if (cartHasTopup(cart) && (!phoneCountryCode || !phoneNumber)) {
      return res.status(400).json({ error: 'Phone number required for top-up purchases' });
    }

    const total = cart.reduce((sum, item) => {
      const product = MOCK_CATALOG.find((p) => p.id === item.id);
      if (!product) throw new Error(`Unknown product: ${item.id}`);
      return sum + product.price * (item.quantity || 1);
    }, 0);

    const referenceId = crypto.randomUUID();
    db.createOrder({ referenceId, cart, total, customerEmail, phoneCountryCode, phoneNumber });

    if (!hasPaypalKeys) {
      const demoId = `DEMO-${referenceId}`;
      db.attachPaypalOrderId(referenceId, demoId);
      return res.json({ id: demoId, demo: true });
    }

    const order = await paypal.createOrder(total, referenceId);
    db.attachPaypalOrderId(referenceId, order.id);
    res.json(order);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// Step 2: PayPal popup approves -> capture payment -> fulfill products
app.post('/api/paypal/capture-order', async (req, res) => {
  try {
    const { orderId } = req.body;
    const order = db.getByPaypalOrderId(orderId);
    if (!order) return res.status(404).json({ error: 'Unknown order' });

    // Idempotency: if this order was already captured+fulfilled
    // (e.g. the webhook beat this request to it, or the client
    // retried), just return what we already have.
    if (order.status === 'FULFILLED') {
      return res.json({
        captureResult: JSON.parse(order.capture_result_json || '{}'),
        fulfillments: JSON.parse(order.fulfillments_json || '[]'),
        note: 'Already processed (idempotent return)',
      });
    }

    let captureResult;
    if (!hasPaypalKeys || String(orderId).startsWith('DEMO-')) {
      captureResult = { status: 'DEMO_COMPLETED', note: 'No real PayPal keys configured yet' };
    } else {
      captureResult = await paypal.captureOrder(orderId);
      if (captureResult.status !== 'COMPLETED') {
        return res.status(402).json({ error: 'Payment not completed', captureResult });
      }
    }

    db.markCaptured(orderId, captureResult);
    const refreshedOrder = db.getByPaypalOrderId(orderId);
    const fulfillments = await fulfillOrder(refreshedOrder);

    res.json({ captureResult, fulfillments });
  } catch (err) {
    console.error(err);
    if (req.body?.orderId) db.markFailed(req.body.orderId, err.message);
    res.status(500).json({ error: err.message });
  }
});

// ---- Webhook: PayPal's own confirmation, independent of the
// customer's browser completing the round trip. This is the safety
// net if onApprove never fires (closed tab, network drop, etc). ----
app.post('/api/paypal/webhook', express.json(), async (req, res) => {
  try {
    if (!hasWebhookId) {
      console.warn('Webhook received but PAYPAL_WEBHOOK_ID not configured — ignoring.');
      return res.status(200).send(); // ack anyway so PayPal doesn't retry forever
    }

    const verified = await paypal.verifyWebhookSignature(
      req.headers,
      req.body,
      process.env.PAYPAL_WEBHOOK_ID
    );

    if (!verified) {
      console.error('Webhook signature verification FAILED — ignoring event.');
      return res.status(400).json({ error: 'Signature verification failed' });
    }

    const event = req.body;
    if (event.event_type === 'PAYMENT.CAPTURE.COMPLETED') {
      const paypalOrderId = event.resource?.supplementary_data?.related_ids?.order_id;
      if (paypalOrderId) {
        const order = db.getByPaypalOrderId(paypalOrderId);
        if (order) {
          db.markCaptured(paypalOrderId, event.resource);
          const refreshed = db.getByPaypalOrderId(paypalOrderId);
          await fulfillOrder(refreshed);
          console.log(`Webhook fulfilled order ${paypalOrderId}`);
        }
      }
    }

    res.status(200).send();
  } catch (err) {
    console.error('Webhook handling error:', err.message);
    // Still 200 so PayPal doesn't hammer retries on a bug on our end
    // while we investigate — swap to 500 if you'd rather it retries.
    res.status(200).send();
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\nDigital Bundle Platform running at http://localhost:${PORT}`);
  console.log(`PayPal live mode: ${hasPaypalKeys ? 'YES' : 'no (demo mode)'}`);
  console.log(`Reloadly live mode: ${hasReloadlyKeys ? 'YES' : 'no (demo mode)'}`);
  console.log(`Webhook verification: ${hasWebhookId ? 'YES' : 'no (webhook ID not set)'}\n`);
});
