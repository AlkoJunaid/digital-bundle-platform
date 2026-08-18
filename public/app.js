const state = {
  products: [],
  cart: {}, // { productId: quantity }
  config: null,
};

async function init() {
  const [configRes, productsRes] = await Promise.all([
    fetch('/api/config').then((r) => r.json()),
    fetch('/api/products').then((r) => r.json()),
  ]);

  state.config = configRes;
  state.products = productsRes.products;

  renderModeBanner(productsRes.source, configRes.liveMode);
  renderCatalog();
  loadPaypalSdk();
}

function renderModeBanner(source, liveMode) {
  const banner = document.getElementById('mode-banner');
  const paypalMode = liveMode.paypal ? 'PayPal: live' : 'PayPal: demo mode (no keys yet)';
  const reloadlyMode = liveMode.reloadly ? 'Fulfillment: live' : 'Fulfillment: demo mode (no keys yet)';
  banner.textContent = `Catalog: ${source} · ${paypalMode} · ${reloadlyMode}`;
}

function renderCatalog() {
  const el = document.getElementById('catalog');
  el.innerHTML = state.products
    .map(
      (p) => `
      <div class="product-card">
        <h3>${p.name}</h3>
        <p class="brand">${p.brand}</p>
        <p class="price">$${p.price.toFixed(2)}</p>
        <button data-id="${p.id}" class="add-btn">Add to cart</button>
      </div>`
    )
    .join('');

  el.querySelectorAll('.add-btn').forEach((btn) => {
    btn.addEventListener('click', () => addToCart(btn.dataset.id));
  });
}

function addToCart(id) {
  state.cart[id] = (state.cart[id] || 0) + 1;
  renderCart();
}

function removeFromCart(id) {
  delete state.cart[id];
  renderCart();
}

function cartTotal() {
  return Object.entries(state.cart).reduce((sum, [id, qty]) => {
    const p = state.products.find((p) => p.id === id);
    return sum + (p ? p.price * qty : 0);
  }, 0);
}

function renderCart() {
  const list = document.getElementById('cart-items');
  const entries = Object.entries(state.cart);

  list.innerHTML = entries
    .map(([id, qty]) => {
      const p = state.products.find((p) => p.id === id);
      if (!p) return '';
      return `<li>${p.name} x${qty} — $${(p.price * qty).toFixed(2)}
        <button data-id="${id}" class="remove-btn">✕</button></li>`;
    })
    .join('');

  list.querySelectorAll('.remove-btn').forEach((btn) => {
    btn.addEventListener('click', () => removeFromCart(btn.dataset.id));
  });

  document.getElementById('cart-total').textContent = cartTotal().toFixed(2);

  const hasTopup = entries.some(([id]) => {
    const p = state.products.find((p) => p.id === id);
    return p && p.type === 'topup';
  });
  document.getElementById('phone-fields').style.display = hasTopup ? 'block' : 'none';

  // Re-render PayPal buttons since the amount (or phone requirement) changed
  renderPaypalButtons();
}

function getPhoneInfo() {
  return {
    phoneCountryCode: document.getElementById('phone-country-code').value.trim(),
    phoneNumber: document.getElementById('phone-number').value.trim(),
  };
}

function loadPaypalSdk() {
  const clientId = state.config.paypalClientId || 'sb'; // 'sb' = PayPal's public sandbox test id
  const script = document.createElement('script');
  script.src = `https://www.paypal.com/sdk/js?client-id=${clientId}&currency=USD`;
  script.onload = renderPaypalButtons;
  document.body.appendChild(script);
}

function renderPaypalButtons() {
  const container = document.getElementById('paypal-button-container');
  if (!container || !window.paypal) return;
  container.innerHTML = '';

  if (Object.keys(state.cart).length === 0) return;

  window.paypal
    .Buttons({
      createOrder: async () => {
        const cart = Object.entries(state.cart).map(([id, quantity]) => ({ id, quantity }));
        const phone = getPhoneInfo();
        const res = await fetch('/api/paypal/create-order', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cart, ...phone }),
        });
        const data = await res.json();
        if (data.error) throw new Error(data.error);
        return data.id;
      },
      onApprove: async (data) => {
        const res = await fetch('/api/paypal/capture-order', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ orderId: data.orderID }),
        });
        const result = await res.json();
        showResult(result);
        state.cart = {};
        renderCart();
      },
      onError: (err) => {
        showResult({ error: err.message || String(err) });
      },
    })
    .render('#paypal-button-container');
}

function showResult(result) {
  const el = document.getElementById('result');
  if (result.error) {
    el.textContent = `Error: ${result.error}`;
    el.className = 'result error';
    return;
  }
  const lines = (result.fulfillments || []).map(
    (f) => `${f.product}: ${f.status}${f.code ? ' (' + f.code + ')' : ''}`
  );
  el.textContent = `Order complete!\n${lines.join('\n')}`;
  el.className = 'result success';
}

init();
