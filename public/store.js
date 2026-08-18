const state = {
  products: [],
  cart: {}, // key: `${id}:${denomination}` -> { id, denomination, quantity }
  selectedDenomination: {}, // productId -> currently selected denomination
};

async function init() {
  await Auth.renderAuthArea('auth-area');

  const [configRes, productsRes] = await Promise.all([
    fetch('/api/config').then((r) => r.json()),
    fetch('/api/products').then((r) => r.json()),
  ]);

  state.products = productsRes.products;
  state.products.forEach((p) => {
    state.selectedDenomination[p.id] = p.denominations[0];
  });

  renderModeBanner(productsRes.source, configRes.liveMode);
  renderCatalog();
  renderCart();
}

function renderModeBanner(source, liveMode) {
  const banner = document.getElementById('mode-banner');
  banner.textContent = `catalog: ${source} · paypal: ${liveMode.paypal ? 'live' : 'demo'} · fulfillment: ${liveMode.reloadly ? 'live' : 'demo'}`;
}

function initials(brand) {
  return brand.split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase();
}

function voucherCardHtml(p) {
  const selected = state.selectedDenomination[p.id];
  const denomButtons = p.denominations
    .map(
      (d) => `<button class="denom-btn ${d === selected ? 'denom-selected' : ''}" data-product="${p.id}" data-denom="${d}">$${d}</button>`
    )
    .join('');

  return `
    <div class="voucher-card">
      <div class="voucher-main">
        <div class="voucher-brand-chip" style="background:${p.accent || '#6B6858'}">${initials(p.brand)}</div>
        <h3>${p.name}</h3>
        <p class="voucher-brand-name">${p.brand}</p>
        <div class="denom-row" data-product="${p.id}">${denomButtons}</div>
      </div>
      <div class="voucher-perf"></div>
      <div class="voucher-stub">
        <span class="voucher-price" data-price-for="${p.id}">$${selected.toFixed(2)}</span>
        <button data-id="${p.id}" class="add-btn">Add</button>
      </div>
    </div>`;
}

function renderCatalog() {
  const giftcards = state.products.filter((p) => p.type === 'giftcard');
  const topups = state.products.filter((p) => p.type === 'topup');

  document.getElementById('catalog-giftcards').innerHTML = giftcards.map(voucherCardHtml).join('');
  document.getElementById('catalog-topups').innerHTML = topups.map(voucherCardHtml).join('');

  document.querySelectorAll('.denom-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const productId = btn.dataset.product;
      const denom = Number(btn.dataset.denom);
      state.selectedDenomination[productId] = denom;

      document.querySelectorAll(`.denom-row[data-product="${productId}"] .denom-btn`).forEach((b) => {
        b.classList.toggle('denom-selected', Number(b.dataset.denom) === denom);
      });
      document.querySelector(`[data-price-for="${productId}"]`).textContent = `$${denom.toFixed(2)}`;
    });
  });

  document.querySelectorAll('.add-btn').forEach((btn) => {
    btn.addEventListener('click', () => addToCart(btn.dataset.id));
  });
}

function addToCart(productId) {
  const denomination = state.selectedDenomination[productId];
  const key = `${productId}:${denomination}`;
  if (!state.cart[key]) {
    state.cart[key] = { id: productId, denomination, quantity: 0 };
  }
  state.cart[key].quantity += 1;
  renderCart();
}

function removeFromCart(key) {
  delete state.cart[key];
  renderCart();
}

function cartTotal() {
  return Object.values(state.cart).reduce((sum, item) => sum + item.denomination * item.quantity, 0);
}

function renderCart() {
  const list = document.getElementById('cart-items');
  const entries = Object.entries(state.cart);

  if (entries.length === 0) {
    list.innerHTML = '<li class="empty-cart">Nothing in your order yet.</li>';
  } else {
    list.innerHTML = entries
      .map(([key, item]) => {
        const p = state.products.find((p) => p.id === item.id);
        if (!p) return '';
        return `<li>${p.name} ($${item.denomination}) x${item.quantity} — $${(item.denomination * item.quantity).toFixed(2)}
          <button data-key="${key}" class="remove-btn">✕</button></li>`;
      })
      .join('');
  }

  list.querySelectorAll('.remove-btn').forEach((btn) => {
    btn.addEventListener('click', () => removeFromCart(btn.dataset.key));
  });

  document.getElementById('cart-total').textContent = cartTotal().toFixed(2);

  const hasTopup = Object.values(state.cart).some((item) => {
    const p = state.products.find((p) => p.id === item.id);
    return p && p.type === 'topup';
  });
  document.getElementById('phone-fields').style.display = hasTopup ? 'block' : 'none';

  renderCheckoutArea();
}

function getPhoneInfo() {
  return {
    phoneCountryCode: document.getElementById('phone-country-code').value.trim(),
    phoneNumber: document.getElementById('phone-number').value.trim(),
  };
}

function renderCheckoutArea() {
  const container = document.getElementById('checkout-area');
  const me = Auth.getMe();

  if (Object.keys(state.cart).length === 0) {
    container.innerHTML = '';
    return;
  }

  if (!me.user) {
    container.innerHTML = `<p class="login-prompt">Log in above to check out — your codes are saved to your account.</p>`;
    return;
  }

  container.innerHTML = '<div id="paypal-button-container"></div>';
  loadPaypalSdk();
}

function loadPaypalSdk() {
  if (window.paypal) return renderPaypalButtons();
  const existing = document.getElementById('paypal-sdk-script');
  if (existing) return;

  fetch('/api/config')
    .then((r) => r.json())
    .then((config) => {
      const clientId = config.paypalClientId || 'sb';
      const script = document.createElement('script');
      script.id = 'paypal-sdk-script';
      script.src = `https://www.paypal.com/sdk/js?client-id=${clientId}&currency=USD`;
      script.onload = renderPaypalButtons;
      document.body.appendChild(script);
    });
}

function renderPaypalButtons() {
  const container = document.getElementById('paypal-button-container');
  if (!container || !window.paypal) return;
  container.innerHTML = '';

  window.paypal
    .Buttons({
      createOrder: async () => {
        const cart = Object.values(state.cart).map(({ id, denomination, quantity }) => ({ id, denomination, quantity }));
        const phone = getPhoneInfo();
        const res = await fetch('/api/paypal/create-order', {
          method: 'POST',
          headers: Auth.csrfHeaders(),
          body: JSON.stringify({ cart, ...phone }),
        });
        const data = await res.json();
        if (data.error) throw new Error(data.error);
        return data.id;
      },
      onApprove: async (data) => {
        const res = await fetch('/api/paypal/capture-order', {
          method: 'POST',
          headers: Auth.csrfHeaders(),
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
  el.textContent = `Order complete! Check your account for codes.\n${lines.join('\n')}`;
  el.className = 'result success';
}

window.addEventListener('auth-changed', () => renderCheckoutArea());

init();
