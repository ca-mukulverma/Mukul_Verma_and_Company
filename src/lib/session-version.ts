import { NextRequest, NextResponse } from "next/server";
import { encode, getToken } from "next-auth/jwt";
import { authOptions } from "@/lib/auth";

// A password change or reset, and "Log out of all devices" (api/auth/logout-everywhere),
// raise the user's sessionVersion; for a password it happens in the same
// database update (`sessionVersion: { increment: 1 }`). Every session signed in
// with the older value is then logged out by the JWT callback in lib/auth.ts
// within a minute: on other phones, computers and the installed app.
//
// When people change their own password, the device they did it on should stay
// signed in: keepThisDeviceSignedIn re-issues this request's session cookie
// with the new sessionVersion. It is called only from the server, after the
// password was changed, so an old session can never adopt the new value itself.

const SESSION_MAX_AGE = authOptions.session?.maxAge ?? 30 * 24 * 60 * 60;
const COOKIE = authOptions.cookies?.sessionToken;

export async function keepThisDeviceSignedIn(
  req: NextRequest,
  response: NextResponse,
  sessionVersion: number
) {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret || !COOKIE) return response;

  const token = await getToken({ req, secret, cookieName: COOKIE.name });
  if (!token) return response;

  const value = await encode({
    token: { ...token, sessionVersion, checkedAt: Date.now() },
    secret,
    maxAge: SESSION_MAX_AGE,
  });

  response.cookies.set(COOKIE.name, value, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: Boolean(COOKIE.options.secure),
    maxAge: SESSION_MAX_AGE,
  });
  return response;
}
