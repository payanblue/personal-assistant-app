import { NextRequest, NextResponse } from "next/server";
import {
  CALENDAR_SCOPE, CalendarError, getOrCreateCalendar, listCalendarEvents, readCalendarEvent, setCalendarEventCompletion, writeCalendarEvent, type NativeEvent,
} from "../../../../lib/assistant-calendar";
import { calendarKey, makePkce, sameState, seal, unseal, type CalendarSession, type OAuthState } from "../../../../lib/calendar-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const SESSION = "__Host-assistant-calendar";
const STATE = "__Host-assistant-calendar-state";
const COOKIE = { secure: true, httpOnly: true, sameSite: "lax", path: "/" } as const;
const STATE_SECONDS = 10 * 60;
const SESSION_SECONDS = 180 * 86400;
const HEADERS = { "Cache-Control": "private, no-store, max-age=0", "Referrer-Policy": "no-referrer" };
const API_PATH = "/api/google-calendar";
type TokenResponse = { access_token?: string; refresh_token?: string; scope?: string; error?: string };

function config(request: NextRequest) {
  const id = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  const secret = process.env.GOOGLE_CALENDAR_CLIENT_SECRET;
  const key = calendarKey(process.env.GOOGLE_CALENDAR_SESSION_KEY);
  const preferred = process.env.GOOGLE_CALENDAR_ORIGIN || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? "https://" + process.env.VERCEL_PROJECT_PRODUCTION_URL : "");
  if (!id || !secret || !key || !preferred) return null;
  try {
    const site = new URL(preferred);
    if (site.protocol !== "https:" || site.origin !== preferred.replace(/\/$/, "") || request.headers.get("host") !== site.host) return null;
    return { id, secret, key, origin: site.origin, redirectUri: site.origin + API_PATH + "/callback" };
  } catch {
    return null;
  }
}
type Config = NonNullable<ReturnType<typeof config>>;
function json(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: HEADERS });
}
function resultRedirect(c: Config, code: string) {
  const response = NextResponse.redirect(new URL("/?calendar-connect=" + code, c.origin), { status: 303, headers: HEADERS });
  response.cookies.set(STATE, "", { ...COOKIE, maxAge: 0 });
  return response;
}
function getSession(req: NextRequest, c: Config) {
  const data = unseal<CalendarSession>(req.cookies.get(SESSION)?.value, c.key, SESSION);
  return data?.refreshToken && data.calendarId ? data : null;
}
async function googleToken(c: Config, fields: Record<string, string>) {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", cache: "no-store", signal: AbortSignal.timeout(12000),
    body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, ...fields }),
  });
  const data = await response.json() as TokenResponse;
  if (!response.ok || !data.access_token) throw new CalendarError(data.error === "invalid_grant" ? 401 : 502);
  if (data.scope && CALENDAR_SCOPE.split(" ").some(scope => !data.scope!.split(" ").includes(scope)))
    throw new CalendarError(403);
  return { ...data, access_token: data.access_token };
}

function safeCalendarId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_.+@%-]{1,254}$/.test(value);
}
function safeEventId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,300}$/.test(value);
}
function isNativeEvent(input: unknown): input is NativeEvent {
  if (!input || typeof input !== "object") return false;
  const e = input as Partial<NativeEvent>;
  if (typeof e.date !== "string" || !/^20\d{2}-\d{2}-\d{2}$/.test(e.date)) return false;
  const day = new Date(e.date + "T00:00:00Z");
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === e.date &&
    typeof e.title === "string" && Boolean(e.title.trim()) && e.title.length <= 1024 &&
    typeof e.content === "string" && e.content.length <= 16384 &&
    typeof e.allDay === "boolean" && typeof e.time === "string" &&
    (e.allDay || /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(e.time)) &&
    typeof e.reminder1Day === "boolean" && typeof e.reminder3Days === "boolean";
}
function errorResponse(error: unknown) {
  const status = error instanceof CalendarError && [401, 403, 404, 409, 412].includes(error.status) ? error.status : 502;
  const response = json({ error: status === 401 ? "reconnect" : "request_failed" }, status);
  if (status === 401) response.cookies.set(SESSION, "", { ...COOKIE, maxAge: 0 });
  return response;
}

export async function GET(req: NextRequest) {
  const c = config(req);
  const query = req.nextUrl.searchParams;
  const action = req.nextUrl.pathname.endsWith("/callback") ? "callback" : (query.get("action") || "session");
  if (!c) return action === "session" ? json({ enabled: false, calendarId: null }) : json({ error: "not_configured" }, 503);

  if (action === "callback") {
    const state = unseal<OAuthState>(req.cookies.get(STATE)?.value, c.key, STATE);
    const code = query.get("code");
    if (!state || !sameState(state.state, query.get("state")) || !code || code.length > 2048) return resultRedirect(c, "retry");
    try {
      const token = await googleToken(c, {
        grant_type: "authorization_code", code, code_verifier: state.verifier, redirect_uri: c.redirectUri,
      });
      const refreshToken = token.refresh_token;
      if (!refreshToken) return resultRedirect(c, "permission");
      const calendarId = await getOrCreateCalendar(token.access_token, state.previousCalendarId);
      const encoded = seal({ refreshToken, calendarId, expiresAt: Date.now() + SESSION_SECONDS * 1000 }, c.key, SESSION);
      if (encoded.length > 3800) return resultRedirect(c, "retry");
      const response = resultRedirect(c, "connected");
      response.cookies.set(SESSION, encoded, { ...COOKIE, maxAge: SESSION_SECONDS });
      return response;
    } catch (error) {
      return resultRedirect(c, error instanceof CalendarError && error.status === 404 ? "account" : "retry");
    }
  }

  const session = getSession(req, c);
  if (action === "session") return json({ enabled: true, calendarId: session?.calendarId ?? null });
  if (!session) return json({ error: "reconnect" }, 401);
  try {
    const eventId = query.get("id");
    const month = query.get("month");
    if (action === "list" && month && /^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) {
      const token = await googleToken(c, { grant_type: "refresh_token", refresh_token: session.refreshToken });
      return json({ events: await listCalendarEvents(token.access_token, session.calendarId, month, req.signal) });
    }
    if (action === "event" && safeEventId(eventId)) {
      const token = await googleToken(c, { grant_type: "refresh_token", refresh_token: session.refreshToken });
      return json(await readCalendarEvent(token.access_token, session.calendarId, eventId));
    }
    return json({ error: "invalid_request" }, 400);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(req: NextRequest) {
  const c = config(req);
  if (!c) return json({ error: "not_configured" }, 503);
  if (req.headers.get("origin") !== c.origin || !req.headers.get("content-type")?.startsWith("application/json"))
    return json({ error: "forbidden" }, 403);
  const raw = await req.text();
  if (raw.length > 24000) return json({ error: "too_large" }, 413);
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error(); }
  catch { return json({ error: "invalid_request" }, 400); }

  if (body.action === "disconnect") {
    const response = json({ disconnected: true });
    response.cookies.set(SESSION, "", { ...COOKIE, maxAge: 0 });
    response.cookies.set(STATE, "", { ...COOKIE, maxAge: 0 });
    return response;
  }
  if (body.action === "connect") {
    const existing = getSession(req, c);
    const previousCalendarId = existing?.calendarId || (safeCalendarId(body.previousCalendarId) ? body.previousCalendarId : undefined);
    const { state, verifier, challenge, expiresAt } = makePkce(previousCalendarId);
    const params = new URLSearchParams({
      client_id: c.id, redirect_uri: c.redirectUri, scope: CALENDAR_SCOPE, response_type: "code",
      access_type: "offline", prompt: "consent", include_granted_scopes: "false",
      state, code_challenge: challenge, code_challenge_method: "S256",
    });
    const response = json({ authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth?" + params });
    response.cookies.set(STATE, seal({ state, verifier, previousCalendarId, expiresAt }, c.key, STATE), { ...COOKIE, maxAge: STATE_SECONDS });
    return response;
  }
  const session = getSession(req, c);
  if (!session) return json({ error: "reconnect" }, 401);
  if (body.action === "complete") {
    if (!safeEventId(body.id) || typeof body.etag !== "string" || body.etag.length > 150 || typeof body.completed !== "boolean")
      return json({ error: "invalid_request" }, 400);
    try {
      const token = await googleToken(c, { grant_type: "refresh_token", refresh_token: session.refreshToken });
      return json(await setCalendarEventCompletion(token.access_token, session.calendarId, { id: body.id, etag: body.etag }, body.completed));
    } catch (error) {
      return errorResponse(error);
    }
  }
  if (body.action !== "save" || !isNativeEvent(body.event)) return json({ error: "invalid_request" }, 400);
  const editing = body.id !== undefined;
  if ((editing && (!safeEventId(body.id) || typeof body.etag !== "string" || body.etag.length > 150)) ||
      (!editing && (typeof body.insertId !== "string" || !/^[a-v0-9]{5,100}$/.test(body.insertId))))
    return json({ error: "invalid_request" }, 400);

  try {
    const token = await googleToken(c, { grant_type: "refresh_token", refresh_token: session.refreshToken });
    const previous = editing ? await readCalendarEvent(token.access_token, session.calendarId, body.id as string) : undefined;
    if (previous?.recurringEventId || previous?.startTimeUnspecified) return json({ error: "cannot_edit" }, 409);
    if (previous && previous.etag !== body.etag) return json({ error: "changed" }, 412);
    const event = await writeCalendarEvent(token.access_token, session.calendarId, body.event, {
      previous, repeatYearly: body.repeatYearly === true, insertId: editing ? undefined : body.insertId as string,
    });
    return json(event);
  } catch (error) {
    return errorResponse(error);
  }
}
