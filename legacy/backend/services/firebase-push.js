import crypto from "node:crypto";

const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
let cachedAccessToken;

function serviceAccount() {
  const serialized = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!serialized) return null;
  const account = JSON.parse(serialized);
  if (!account.client_email || !account.private_key || !account.project_id) {
    throw new Error("Firebase service account configuration is incomplete");
  }
  return account;
}

function encodeBase64Url(value) {
  return Buffer.from(value).toString("base64url");
}

async function accessToken(account) {
  if (cachedAccessToken && cachedAccessToken.expiresAt > Date.now() + 60_000) {
    return cachedAccessToken.value;
  }

  const now = Math.floor(Date.now() / 1000);
  const unsigned = [
    encodeBase64Url(JSON.stringify({ alg: "RS256", typ: "JWT" })),
    encodeBase64Url(JSON.stringify({
      iss: account.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: TOKEN_ENDPOINT,
      iat: now,
      exp: now + 3600,
    })),
  ].join(".");
  const signature = crypto.sign("RSA-SHA256", Buffer.from(unsigned), account.private_key).toString("base64url");
  const assertion = `${unsigned}.${signature}`;
  const response = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    signal: AbortSignal.timeout(7000),
  });
  if (!response.ok) throw new Error(`Firebase OAuth failed with status ${response.status}`);
  const result = await response.json();
  cachedAccessToken = {
    value: result.access_token,
    expiresAt: Date.now() + Number(result.expires_in || 3600) * 1000,
  };
  return cachedAccessToken.value;
}

async function sendToDevice(account, token, request) {
  const bearer = await accessToken(account);
  const response = await fetch(
    `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bearer}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message: {
          token,
          notification: {
            title: "طلب تواصل جديد",
            body: `${request.name} يريد التواصل معك.`,
          },
          data: { request_id: String(request.id) },
          android: {
            priority: "high",
            notification: { channel_id: "contact_requests" },
          },
        },
      }),
      signal: AbortSignal.timeout(7000),
    }
  );

  if (response.ok) return { sent: true };
  let errorBody = {};
  try {
    errorBody = await response.json();
  } catch (_) {
    // FCM may return an empty response for some gateway failures.
  }
  const details = errorBody.error?.details || [];
  const invalid = details.some((detail) => detail.errorCode === "UNREGISTERED");
  return { sent: false, invalid, status: response.status };
}

export async function sendContactRequestPush(pool, request) {
  const account = serviceAccount();
  if (!account) return { configured: false, sent: 0 };

  const { rows } = await pool.query("SELECT registration_token FROM sheikh_push_devices");
  if (!rows.length) return { configured: true, sent: 0 };

  const results = await Promise.all(rows.map(async ({ registration_token: token }) => {
    try {
      const result = await sendToDevice(account, token, request);
      if (result.invalid) {
        await pool.query("DELETE FROM sheikh_push_devices WHERE registration_token = $1", [token]);
      }
      return result;
    } catch (error) {
      // Do not include request fields, device tokens, or credentials in logs.
      console.warn("Contact request push delivery failed", error?.message || "unknown error");
      return { sent: false };
    }
  }));
  return { configured: true, sent: results.filter((result) => result.sent).length };
}
