const Auth = (() => {
  let me = { user: null, csrfToken: null, googleClientId: null, demoLoginAvailable: false };

  async function fetchMe() {
    const res = await fetch('/api/auth/me');
    me = await res.json();
    return me;
  }

  function csrfHeaders() {
    return { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken };
  }

  async function demoLogin() {
    const res = await fetch('/api/auth/demo-login', { method: 'POST', headers: csrfHeaders() });
    const data = await res.json();
    if (data.user) me.user = data.user;
    return data;
  }

  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST', headers: csrfHeaders() });
    me.user = null;
  }

  async function handleGoogleCredential(response) {
    const res = await fetch('/api/auth/google', {
      method: 'POST',
      headers: csrfHeaders(),
      body: JSON.stringify({ idToken: response.credential }),
    });
    const data = await res.json();
    if (data.user) {
      me.user = data.user;
      window.dispatchEvent(new CustomEvent('auth-changed'));
    }
  }

  function loadGoogleButton(containerId) {
    if (!me.googleClientId) return;
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => {
      window.google.accounts.id.initialize({
        client_id: me.googleClientId,
        callback: handleGoogleCredential,
      });
      window.google.accounts.id.renderButton(document.getElementById(containerId), {
        theme: 'outline',
        size: 'medium',
        shape: 'pill',
      });
    };
    document.body.appendChild(script);
  }

  // Renders the header auth area: avatar+logout if logged in, otherwise
  // a Google button (or a demo-login button while Google isn't configured).
  async function renderAuthArea(containerId) {
    await fetchMe();
    const el = document.getElementById(containerId);

    if (me.user) {
      el.innerHTML = `
        <a href="/account.html" class="auth-user">
          ${me.user.picture ? `<img src="${me.user.picture}" class="auth-avatar" />` : `<span class="auth-avatar-fallback">${me.user.name?.[0] || '?'}</span>`}
          <span class="auth-name">${me.user.name || me.user.email}</span>
        </a>
        <button id="logout-btn" class="logout-btn">Log out</button>`;
      document.getElementById('logout-btn').addEventListener('click', async () => {
        await logout();
        location.reload();
      });
      return;
    }

    if (me.googleClientId) {
      el.innerHTML = `<div id="google-btn-${containerId}"></div>`;
      loadGoogleButton(`google-btn-${containerId}`);
    } else {
      el.innerHTML = `<button id="demo-login-btn" class="demo-login-btn">Continue with Demo Account</button>
        <span class="demo-note">(Google Sign-In not configured yet)</span>`;
      document.getElementById('demo-login-btn').addEventListener('click', async () => {
        await demoLogin();
        location.reload();
      });
    }
  }

  return { fetchMe, csrfHeaders, demoLogin, logout, renderAuthArea, getMe: () => me };
})();
