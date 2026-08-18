const { OAuth2Client } = require('google-auth-library');

const hasGoogleKeys = Boolean(
  process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_ID !== 'your_google_client_id'
);

const client = hasGoogleKeys ? new OAuth2Client(process.env.GOOGLE_CLIENT_ID) : null;

// Verifies a Google ID token SERVER-SIDE against Google's own public
// keys. This is the part that actually matters for security: we never
// trust an email/name the browser hands us directly, because anyone
// can fake a JSON blob in a request body. Only a token that verifies
// against Google's signature is trusted.
async function verifyGoogleToken(idToken) {
  if (!hasGoogleKeys) {
    throw new Error('Google Sign-In is not configured (GOOGLE_CLIENT_ID missing)');
  }
  const ticket = await client.verifyIdToken({
    idToken,
    audience: process.env.GOOGLE_CLIENT_ID,
  });
  const payload = ticket.getPayload();
  return {
    id: payload.sub,
    email: payload.email,
    name: payload.name,
    picture: payload.picture,
  };
}

module.exports = { verifyGoogleToken, hasGoogleKeys };
