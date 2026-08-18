require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const session = require('express-session');
const rateLimit = require('express-rate-limit');
const path = require('path');
const crypto = require('crypto');

const paypal = require('./services/paypal');
const reloadly = require('./services/reloadly');
const googleAuth = require('./services/googleAuth');
const db = require('./services/db');
const SqliteStore = require('./services/sqliteSessionStore');

const app = express();
app.set('trust proxy', 1); // needed for secure cookies behind Railway/Render's proxy

const isProduction = process.env.NODE_ENV === 'production';

const hasReloadlyKeys = Boolean(
  process.env.RELOADLY_CLIENT_ID && process.env.RELOADLY_CLIENT_ID !== 'your_reloadly_client_id'
);
const hasPaypalKeys = Boolean(
  process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_ID !== 'your_paypal_client_id'
);
const hasWebhookId = Boolean(
  process.env.PAYPAL_WEBHOOK_ID && process.env.PAYPAL_WEBHOOK_ID !== 'your_paypal_webhook_id'
);

if (isProduction && (!process.env.SESSION_SECRET || process.env.SESSION_SECRET === 'change_me')) {
  console.warn('\n⚠️  SESSION_SECRET is missing or using the default value in production.');
  console.warn('   Sessions are NOT secure until you set a real random SESSION_SECRET.\n');
}

// ---- Security headers ----
// Locked to 'self' by default, with narrow, named exceptions for the
// three external services this app actually talks to (PayPal, Google
// Sign-In, Google Fonts). Nothing else is allowed to load or connect.
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", 'https://www.paypal.com', 'https://accounts.google.com'],
        styleSrc: ["'self'", 'https://fonts.googleapis.com', "'unsafe-inline'"],
        fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        imgSrc: ["'self'", 'data:', 'https:'],
        connectSrc: ["'self'", 'https://www.paypal.com', 'https://accounts.google.com'],
        frameSrc: ['https://www.paypal.com', 'https://accounts.google.com'],
      },
    },
  })
);

app.use(cors());
app.use(express.json());

// ---- Sessions, backed by the same SQLite database as everything else ----
app.use(
  session({
    store: new SqliteStore(),
    secret: process.env.SESSION_SECRET || 'dev-insecure-secret-change-me',
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: isProduction,
      maxAge: 1000 * 60 * 60 * 24 * 7, // 7 days
    },
  })
);

// Every session gets a CSRF token the moment it's created. State-changing
// requests must echo it back in a header — a plain <form> POST from
// another site can't do that, which is what actually blocks CSRF here.
app.use((req, res, next) => {
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(24).toString('hex');
  }
  next();
});

function requireCsrf(req, res, next) {
  const token = req.headers['x-csrf-token'];
  if (!token || token !== req.session.csrfToken) {
    return res.status(403).json({ error: 'Invalid or missing CSRF token' });
  }
  next();
}

// ---- Rate limiting: blunt but real protection against brute-forcing
// login or hammering checkout ----
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts. Please try again in a few minutes.' },
});
const checkoutLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many checkout attempts. Please try again shortly.' },
});

app.use(express.static(path.join(__dirname, 'public')));

function publicUser(u) {
  return { id: u.id, email: u.email, name: u.name, picture: u.picture };
}

// ---- Catalog: each entry is a brand with multiple denominations ----
const MOCK_CATALOG = [
  { id: 'gc-amazon', type: 'giftcard', name: 'Amazon Gift Card', brand: 'Amazon', accent: '#FF9900', denominations: [10, 25, 50, 100] },
  { id: 'gc-steam', type: 'giftcard', name: 'Steam Wallet Code', brand: 'Steam', accent: '#1B2838', denominations: [10, 20, 50] },
  { id: 'gc-google', type: 'giftcard', name: 'Google Play Gift Card', brand: 'Google Play', accent: '#00A94F', denominations: [10, 15, 25, 50] },
  { id: 'gc-playstation', type: 'giftcard', name: 'PlayStation Store Card', brand: 'PlayStation', accent: '#0070D1', denominations: [10, 20, 50] },
  { id: 'gc-xbox', type: 'giftcard', name: 'Xbox Gift Card', brand: 'Xbox', accent: '#107C10', denominations: [10, 25, 50] },
  { id: 'gc-netflix', type: 'giftcard', name: 'Netflix Gift Card', brand: 'Netflix', accent: '#E50914', denominations: [15, 30, 50] },
  { id: 'gc-spotify', type: 'giftcard', name: 'Spotify Gift Card', brand: 'Spotify', accent: '#1DB954', denominations: [10, 30, 60] },
  { id: 'gc-apple', type: 'giftcard', name: 'Apple Gift Card', brand: 'Apple', accent: '#555555', denominations: [10, 25, 50, 100] },
  { id: 'topup-generic', type: 'topup', name: 'Mobile Top-up', brand: 'Any Carrier', accent: '#6B6858', denominations: [5, 10, 25, 50] },
];

function findProduct(id) {
  return MOCK_CATALOG.find((p) => p.id === id);
}

app.get('/api/config', (req, res) => {
  res.json({
    paypalClientId: hasPaypalKeys ? process.env.PAYPAL_CLIENT_ID : null,
    liveMode: { paypal: hasPaypalKeys, reloadly: hasReloadlyKeys, webhook: hasWebhookId, google: googleAuth.hasGoogleKeys },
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

// ---- Auth ----

app.get('/api/auth/me', (req, res) => {
  const user = req.session.userId ? db.getUserById(req.session.userId) : null;
  res.json({
    user: user ? publicUser(user) : null,
    csrfToken: req.session.csrfToken,
    googleClientId: googleAuth.hasGoogleKeys ? process.env.GOOGLE_CLIENT_ID : null,
    demoLoginAvailable: !googleAuth.hasGoogleKeys,
  });
});

app.post('/api/auth/google', requireCsrf, authLimiter, async (req, res) => {
  try {
    const { idToken } = req.body;
    if (!idToken) return res.status(400).json({ error: 'Missing idToken' });
    // The actual security-critical step: verify the token's signature
    // against Google's public keys server-side. We never trust a
    // name/email the browser sends us directly.
    const profile = await googleAuth.verifyGoogleToken(idToken);
    const user = db.upsertUser(profile);
    req.session.userId = user.id;
    res.json({ user: publicUser(user) });
  } catch (err) {
    console.error('Google auth failed:', err.message);
    res.status(401).json({ error: 'Google sign-in verification failed' });
  }
});

// Demo login only exists while Google Sign-In isn't configured yet, so
// the rest of the app (account page, order history) is testable without
// real Google credentials. It's automatically disabled the moment
// GOOGLE_CLIENT_ID is set — see the check below.
app.post('/api/auth/demo-login', requireCsrf, authLimiter, (req, res) => {
  if (googleAuth.hasGoogleKeys) {
    return res.status(400).json({ error: 'Demo login is disabled once Google Sign-In is configured' });
  }
  const demoUser = db.upsertUser({
    id: 'demo-user',
    email: 'demo@example.com',
    name: 'Demo User',
    picture: null,
  });
  req.session.userId = demoUser.id;
  res.json({ user: publicUser(demoUser) });
});

app.post('/api/auth/logout', requireCsrf, (req, res) => {
  req.session.destroy(() => res.json({ loggedOut: true }));
});

app.get('/api/account/orders', (req, res) => {
  if (!req.session.userId) return res.status(401).json({ error: 'Not logged in' });
  const orders = db.getOrdersByUserId(req.session.userId).map((o) => ({
    referenceId: o.reference_id,
    total: o.total,
    status: o.status,
    createdAt: o.created_at,
    cart: JSON.parse(o.cart_json),
    fulfillments: o.fulfillments_json ? JSON.parse(o.fulfillments_json) : null,
  }));
  res.json({ orders });
});

function cartHasTopup(cart) {
  return cart.some((item) => {
    const p = findProduct(item.id);
    return p && p.type === 'topup';
  });
}

function validateCart(cart) {
  for (const item of cart) {
    const product = findProduct(item.id);
    if (!product) throw new Error(`Unknown product: ${item.id}`);
    if (!product.denominations.includes(item.denomination)) {
      throw new Error(`Invalid denomination for ${product.name}: ${item.denomination}`);
    }
  }
}

function cartTotal(cart) {
  return cart.reduce((sum, item) => sum + item.denomination * (item.quantity || 1), 0);
}

async function fulfillOrder(order) {
  if (order.status === 'FULFILLED') {
    return JSON.parse(order.fulfillments_json);
  }

  const cart = JSON.parse(order.cart_json);
  const fulfillments = [];

  for (const item of cart) {
    const product = findProduct(item.id);
    if (!product) continue;
    const label = `${product.name} ($${item.denomination})`;

    if (!hasReloadlyKeys) {
      fulfillments.push({
        product: label,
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
          unitPrice: item.denomination,
          recipientEmail: order.customer_email,
          customIdentifier: order.reference_id,
        });
        fulfillments.push({ product: label, status: 'FULFILLED', result });
      } else if (product.type === 'topup') {
        if (!order.customer_phone_number || !order.customer_phone_country_code) {
          fulfillments.push({ product: label, status: 'FAILED', error: 'No recipient phone number on file' });
          continue;
        }
        const result = await reloadly.orderTopup({
          operatorId: product.reloadlyOperatorId,
          amount: item.denomination,
          recipientNumber: order.customer_phone_number,
          recipientCountryCode: order.customer_phone_country_code,
          customIdentifier: order.reference_id,
        });
        fulfillments.push({ product: label, status: 'FULFILLED', result });
      }
    } catch (err) {
      fulfillments.push({ product: label, status: 'FAILED', error: err.message });
    }
  }

  db.markFulfilled(order.paypal_order_id, fulfillments);
  return fulfillments;
}

app.post('/api/paypal/create-order', requireCsrf, checkoutLimiter, async (req, res) => {
  try {
    if (!req.session.userId) {
      return res.status(401).json({ error: 'Please log in to check out' });
    }
    const user = db.getUserById(req.session.userId);
    const { cart, phoneCountryCode, phoneNumber } = req.body;
    if (!Array.isArray(cart) || cart.length === 0) {
      return res.status(400).json({ error: 'Cart is empty' });
    }
    validateCart(cart);
    if (cartHasTopup(cart) && (!phoneCountryCode || !phoneNumber)) {
      return res.status(400).json({ error: 'Phone number required for top-up purchases' });
    }

    const total = cartTotal(cart);
    const referenceId = crypto.randomUUID();
    db.createOrder({ referenceId, cart, total, userId: user.id, customerEmail: user.email, phoneCountryCode, phoneNumber });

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
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/paypal/capture-order', requireCsrf, checkoutLimiter, async (req, res) => {
  try {
    const { orderId } = req.body;
    const order = db.getByPaypalOrderId(orderId);
    if (!order) return res.status(404).json({ error: 'Unknown order' });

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

app.post('/api/paypal/webhook', express.json(), async (req, res) => {
  try {
    if (!hasWebhookId) {
      console.warn('Webhook received but PAYPAL_WEBHOOK_ID not configured — ignoring.');
      return res.status(200).send();
    }
    const verified = await paypal.verifyWebhookSignature(req.headers, req.body, process.env.PAYPAL_WEBHOOK_ID);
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
    res.status(200).send();
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\nThe Bundle Counter running at http://localhost:${PORT}`);
  console.log(`PayPal live mode: ${hasPaypalKeys ? 'YES' : 'no (demo mode)'}`);
  console.log(`Reloadly live mode: ${hasReloadlyKeys ? 'YES' : 'no (demo mode)'}`);
  console.log(`Google Sign-In: ${googleAuth.hasGoogleKeys ? 'YES' : 'no (demo login active)'}`);
  console.log(`Webhook verification: ${hasWebhookId ? 'YES' : 'no (webhook ID not set)'}\n`);
});
