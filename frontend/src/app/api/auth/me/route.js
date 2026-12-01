import { OWN_AUTH, readSessionToken, sessionUser } from '@/lib/ownAuth.mjs';

// Our own sign-in: who is signed in on this browser → { user } or { user: null }
export async function GET(request) {
  // Read before anything else: an answer that doesn't depend on the request would be frozen when the site is built
  // (a build without AUTH_MODE froze a 404 here, so the sign-in screen came back on every reload)
  const token = readSessionToken(request);
  if (!OWN_AUTH) return new Response(null, { status: 404 });
  try {
    const user = await sessionUser(token);
    return Response.json({ user }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error(`[auth] session check failed: ${e.message}`);
    return Response.json({ user: null, error: 'Sign-in is not available right now.' }, { status: 503 });
  }
}
