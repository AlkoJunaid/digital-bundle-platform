async function init() {
  await Auth.renderAuthArea('auth-area');
  const me = Auth.getMe();
  const content = document.getElementById('account-content');

  if (!me.user) {
    content.innerHTML = `
      <div class="account-card">
        <h2>You're not logged in</h2>
        <p class="muted">Log in from the header above to see your profile and order history.</p>
      </div>`;
    return;
  }

  content.innerHTML = `
    <div class="account-card profile-card">
      ${me.user.picture ? `<img src="${me.user.picture}" class="profile-avatar" />` : `<span class="profile-avatar-fallback">${me.user.name?.[0] || '?'}</span>`}
      <div>
        <h2>${me.user.name || 'Account'}</h2>
        <p class="muted">${me.user.email}</p>
      </div>
    </div>

    <div class="account-card">
      <h2>Security</h2>
      <ul class="security-list">
        <li>Signed in with Google — no password is stored for your account.</li>
        <li>Your Google identity is verified server-side on every login.</li>
        <li>Card payment details are handled entirely by PayPal; this site never sees or stores them.</li>
      </ul>
    </div>

    <div class="account-card">
      <h2>My Cards</h2>
      <div id="orders-list">Loading…</div>
    </div>`;

  const res = await fetch('/api/account/orders');
  const data = await res.json();
  renderOrders(data.orders || []);
}

function renderOrders(orders) {
  const el = document.getElementById('orders-list');
  if (orders.length === 0) {
    el.innerHTML = `<p class="muted">No orders yet — <a href="/store.html">browse the store</a> to get started.</p>`;
    return;
  }

  el.innerHTML = orders
    .map((order) => {
      const date = new Date(order.createdAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
      const codeLines = (order.fulfillments || [])
        .map((f) => `<li>${f.product}: <strong>${f.status}</strong>${f.code ? ` — <code>${f.code}</code>` : ''}</li>`)
        .join('');
      return `
        <div class="order-card">
          <div class="order-header">
            <span>${date}</span>
            <span>$${order.total.toFixed(2)}</span>
            <span class="order-status">${order.status}</span>
          </div>
          <ul class="order-codes">${codeLines || '<li class="muted">Fulfillment pending…</li>'}</ul>
        </div>`;
    })
    .join('');
}

init();
