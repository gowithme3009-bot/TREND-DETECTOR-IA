const COOKIE_NAME = "__Host-trend_detector_session";
const SESSION_SECONDS = 8 * 60 * 60;

function bytesToHex(bytes) {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex) {
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function hmac(secret, value) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
}

function constantTimeEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function page(message = "") {
  const safeMessage = message ? '<p class="message">' + message + '</p>' : "";
  return new Response(`<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Accès sécurisé — Trend Detector IA</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;background:#0b1220;color:#eaf0ff;font:16px system-ui,sans-serif}
main{width:min(100%,390px);padding:28px;border:1px solid #29364d;border-radius:18px;background:#121d30;box-shadow:0 18px 60px #0006}
h1{font-size:23px;margin:0 0 8px}p{color:#aebbd0;line-height:1.5}label{display:block;margin:20px 0 8px;font-size:14px}
input{width:100%;padding:14px;border-radius:10px;border:1px solid #40516d;background:#0b1220;color:white;font-size:16px}
button{width:100%;margin-top:16px;padding:14px;border:0;border-radius:10px;background:#3b82f6;color:white;font-weight:700;font-size:16px}
.message{color:#fca5a5}.foot{font-size:12px;text-align:center;margin-top:18px}
</style></head><body><main><h1>Trend Detector IA</h1><p>Ce laboratoire est privé. Saisis ton mot de passe pour continuer.</p>
${safeMessage}
<form method="post" action="/__auth/login">
<label for="password">Mot de passe</label><input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
<button type="submit">Déverrouiller le laboratoire</button></form>
<p class="foot">Accès personnel sécurisé · Session de 8 heures</p></main></body></html>`, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store, max-age=0" }
  });
}

function redirect(path, cookie = "") {
  const headers = new Headers({ Location: path, "Cache-Control": "no-store" });
  if (cookie) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 303, headers });
}

function getCookie(request, name) {
  const raw = request.headers.get("Cookie") || "";
  for (const part of raw.split(";")) {
    const item = part.trim();
    const index = item.indexOf("=");
    if (index > 0 && item.slice(0, index) === name) return item.slice(index + 1);
  }
  return "";
}

async function validSession(request, secret) {
  const token = getCookie(request, COOKIE_NAME);
  const [expiresText, signatureText, extra] = token.split(".");
  if (!expiresText || !signatureText || extra !== undefined || !/^\d+$/.test(expiresText)) return false;
  const expires = Number(expiresText);
  const now = Math.floor(Date.now() / 1000);
  if (expires <= now || expires > now + SESSION_SECONDS + 60) return false;
  const expected = await hmac(secret, "trend-detector-session:" + expiresText);
  return constantTimeEqual(expected, hexToBytes(signatureText));
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const password = env.AUTH_PASSWORD;
  const secret = env.AUTH_SESSION_SECRET;

  if (!password || !secret) {
    return new Response("Protection non configurée : ajoute AUTH_PASSWORD et AUTH_SESSION_SECRET dans Cloudflare Pages > Settings > Variables and Secrets.", {
      status: 503, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
    });
  }

  if (url.pathname === "/__auth/login" && request.method === "POST") {
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin) return new Response("Requête refusée.", { status: 403 });
    let form;
    try {
      form = await request.formData();
    } catch {
      return page("Requête invalide.");
    }
    const submitted = String(form.get("password") || "");
    if (submitted.length > 1024) return page("Mot de passe incorrect.");
    const submittedHash = await hmac(secret, "trend-detector-password:" + submitted);
    const actualHash = await hmac(secret, "trend-detector-password:" + password);
    if (!constantTimeEqual(submittedHash, actualHash)) return page("Mot de passe incorrect.");
    const expires = String(Math.floor(Date.now() / 1000) + SESSION_SECONDS);
    const signature = bytesToHex(await hmac(secret, "trend-detector-session:" + expires));
    const cookie = COOKIE_NAME + "=" + expires + "." + signature + "; Path=/; Max-Age=" + SESSION_SECONDS + "; HttpOnly; Secure; SameSite=Strict";
    return redirect("/", cookie);
  }

  if (url.pathname === "/__auth/logout") {
    return redirect("/", COOKIE_NAME + "=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict");
  }

  if (await validSession(request, secret)) return context.next();
  return page();
}
