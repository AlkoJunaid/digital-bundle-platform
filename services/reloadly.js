const fetch = require('node-fetch');

// NOTE: Reloadly's gift card and top-up products live behind two
// separate APIs with separate OAuth "audiences." Verify exact field
// names against https://developers.reloadly.com before going live —
// API providers do change field names/endpoints over time, and this
// was written from documentation patterns, not a live call.

const AUTH_URL = 'https://auth.reloadly.com/oauth/token';

const GIFTCARD_BASE = process.env.RELOADLY_ENV === 'live'
  ? 'https://giftcards.reloadly.com'
  : 'https://giftcards-sandbox.reloadly.com';

const TOPUP_BASE = process.env.RELOADLY_ENV === 'live'
  ? 'https://topups.reloadly.com'
  : 'https://topups-sandbox.reloadly.com';

async function getToken(audience) {
  const res = await fetch(AUTH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: process.env.RELOADLY_CLIENT_ID,
      client_secret: process.env.RELOADLY_CLIENT_SECRET,
      grant_type: 'client_credentials',
      audience,
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Reloadly auth failed (${res.status}): ${text}`);
  }

  const data = await res.json();
  return data.access_token;
}

// ---- Gift cards ----

async function listGiftCardProducts() {
  const token = await getToken(GIFTCARD_BASE);
  const res = await fetch(`${GIFTCARD_BASE}/products`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/com.reloadly.giftcards-v1+json',
    },
  });
  if (!res.ok) throw new Error(`Reloadly giftcard product list failed (${res.status})`);
  return res.json();
}

async function orderGiftCard({ productId, quantity, unitPrice, recipientEmail, customIdentifier }) {
  const token = await getToken(GIFTCARD_BASE);
  const res = await fetch(`${GIFTCARD_BASE}/orders`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/com.reloadly.giftcards-v1+json',
      Accept: 'application/com.reloadly.giftcards-v1+json',
    },
    body: JSON.stringify({
      productId,
      quantity,
      unitPrice,
      customIdentifier,
      senderName: 'Digital Bundle Store',
      recipientEmail,
    }),
  });

  const data = await res.json();
  if (!res.ok) throw new Error(`Reloadly giftcard order failed (${res.status}): ${JSON.stringify(data)}`);
  return data;
}

// ---- Mobile top-ups ----

async function listOperators(countryCode) {
  const token = await getToken(TOPUP_BASE);
  const res = await fetch(`${TOPUP_BASE}/operators/countries/${countryCode}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`Reloadly operator list failed (${res.status})`);
  return res.json();
}

async function orderTopup({ operatorId, amount, recipientNumber, recipientCountryCode, customIdentifier }) {
  const token = await getToken(TOPUP_BASE);
  const res = await fetch(`${TOPUP_BASE}/topups`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      operatorId,
      amount,
      useLocalAmount: false,
      customIdentifier,
      recipientPhone: { countryCode: recipientCountryCode, number: recipientNumber },
      recipientEmail: null,
    }),
  });

  const data = await res.json();
  if (!res.ok) throw new Error(`Reloadly topup order failed (${res.status}): ${JSON.stringify(data)}`);
  return data;
}

module.exports = { listGiftCardProducts, orderGiftCard, listOperators, orderTopup };
