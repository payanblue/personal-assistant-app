const API = "https://www.googleapis.com/calendar/v3";
const NAME = "나의 비서";
const MARKER = "나의 비서 앱 전용 캘린더 (personal-assistant-app)";
export const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.app.created https://www.googleapis.com/auth/calendar.calendarlist.readonly";
type DateValue = { date?: string; dateTime?: string; timeZone?: string };
type Reminders = { useDefault?: boolean; overrides?: { method: string; minutes: number }[] };
export type GoogleEvent = {
  id: string; etag?: string; htmlLink?: string; summary?: string; description?: string;
  start?: DateValue; end?: DateValue; reminders?: Reminders; recurringEventId?: string;
  status?: string; startTimeUnspecified?: boolean;
  extendedProperties?: { private?: Record<string, string> };
};
export type NativeEvent = {
  title: string; date: string; time: string; allDay?: boolean; content: string;
  reminder3Days: boolean; reminder1Day: boolean;
};
export class CalendarError extends Error {
  constructor(public status: number) { super(`Google Calendar: ${status}`); }
}
async function request<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(API + path, {
    ...init, cache: "no-store",
    headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers },
  });
  if (!response.ok) throw new CalendarError(response.status);
  return response.json() as Promise<T>;
}
export async function getOrCreateCalendar(token: string, expectedId?: string) {
  type CalendarEntry = { id: string; summary?: string; description?: string; accessRole?: string; primary?: boolean };
  const matches: CalendarEntry[] = [];
  let pageToken: string | undefined;
  do {
    const params = new URLSearchParams({ maxResults: "250", minAccessRole: "owner", showHidden: "true" });
    if (pageToken) params.set("pageToken", pageToken);
    const response = await request<{ items?: CalendarEntry[]; nextPageToken?: string }>(token, `/users/me/calendarList?${params}`);
    for (const item of response.items ?? [])
      if (!item.primary && item.accessRole === "owner" && item.description === MARKER) matches.push(item);
    pageToken = response.nextPageToken;
  } while (pageToken);
  if (expectedId) {
    if (matches.some(item => item.id === expectedId)) return expectedId;
    throw new CalendarError(404);
  }
  if (matches.length > 1) throw new CalendarError(409);
  if (matches.length === 1) return matches[0].id;
  const created = await request<{ id: string }>(token, "/calendars", {
    method: "POST", body: JSON.stringify({ summary: NAME, description: MARKER, timeZone: "Asia/Seoul" }),
  });
  return created.id;
}
export async function listCalendarEvents(token: string, calendarId: string, month: string, signal?: AbortSignal) {
  const after = addDays(`${month}-01`, -7);
  const [year, monthNumber] = month.split("-").map(Number);
  const nextMonthDate = new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10);
  const before = addDays(nextMonthDate, 7);
  const params = new URLSearchParams({
    singleEvents: "true", orderBy: "startTime", timeZone: "Asia/Seoul", showDeleted: "false",
    maxResults: "250", timeMin: `${after}T00:00:00+09:00`, timeMax: `${before}T00:00:00+09:00`,
  });
  const all: GoogleEvent[] = [];
  do {
    const response = await request<{ items?: GoogleEvent[]; nextPageToken?: string }>(
      token, `/calendars/${encodeURIComponent(calendarId)}/events?${params}`, { signal },
    );
    all.push(...(response.items ?? []).filter(event => event.status !== "cancelled" && Boolean(event.start?.date || event.start?.dateTime)));
    if (!response.nextPageToken) break;
    params.set("pageToken", response.nextPageToken);
  } while (true);
  return all;
}
function addDays(date: string, days: number) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}
export function formatGoogleDate(value: DateValue) {
  if (value.date) return { date: value.date, time: "", allDay: true };
  const instant = new Date(value.dateTime ?? "");
  if (!Number.isFinite(instant.getTime())) return null;
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const parts = Object.fromEntries(fmt.formatToParts(instant).map(part => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}`, allDay: false };
}
export function eventResource(event: NativeEvent, previous?: GoogleEvent, repeatYearly = false, insertId?: string) {
  const startTime = `${event.date}T${event.time}:00+09:00`;
  const oldDuration = Date.parse(previous?.end?.dateTime ?? "") - Date.parse(previous?.start?.dateTime ?? "");
  const oldDays = Math.round((Date.parse(previous?.end?.date ?? "") - Date.parse(previous?.start?.date ?? "")) / 86400000);
  const preserved = previous?.reminders?.overrides?.filter(r => r.method !== "popup" || ![1440, 4320].includes(r.minutes)) ?? [];
  const overrides = [...preserved, ...(event.reminder3Days ? [{ method: "popup", minutes: 4320 }] : []), ...(event.reminder1Day ? [{ method: "popup", minutes: 1440 }] : [])];
  const reminders = previous?.reminders?.useDefault && !event.reminder1Day && !event.reminder3Days ? { useDefault: true } : { useDefault: false, overrides };
  return {
    ...(insertId ? { id: insertId } : {}),
    summary: event.title, description: event.content,
    start: event.allDay ? { date: event.date } : { dateTime: startTime, timeZone: "Asia/Seoul" },
    end: event.allDay ? { date: addDays(event.date, oldDays > 0 ? oldDays : 1) }
      : { dateTime: new Date(Date.parse(startTime) + (oldDuration > 0 ? oldDuration : 1800000)).toISOString(), timeZone: "Asia/Seoul" },
    reminders,
    ...(repeatYearly && !previous ? { recurrence: ["RRULE:FREQ=YEARLY"] } : {}),
  };
}
export function writeCalendarEvent(
  token: string, calendarId: string, event: NativeEvent,
  options: { previous?: GoogleEvent; repeatYearly?: boolean; insertId?: string } = {},
) {
  const { previous, repeatYearly, insertId } = options;
  const path = `/calendars/${encodeURIComponent(calendarId)}/events${previous ? `/${encodeURIComponent(previous.id)}` : ""}`;
  return request<GoogleEvent>(token, path, {
    method: previous ? "PATCH" : "POST",
    headers: previous?.etag ? { "If-Match": previous.etag } : undefined,
    body: JSON.stringify(eventResource(event, previous, repeatYearly, insertId)),
  });
}
export function readCalendarEvent(token: string, calendarId: string, eventId: string) {
  return request<GoogleEvent>(token, `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`);
}

const COMPLETION_PROPERTY = "na-ui-completed-at";

export function calendarCompletedAt(event: GoogleEvent): string | undefined {
  const value = event.extendedProperties?.private?.[COMPLETION_PROPERTY];
  return value && Number.isFinite(Date.parse(value)) ? value : undefined;
}

export function setCalendarEventCompletion(token: string, calendarId: string, event: GoogleEvent, completed: boolean) {
  if (!event.etag) throw new CalendarError(412);
  const path = "/calendars/" + encodeURIComponent(calendarId) + "/events/" + encodeURIComponent(event.id);
  return request<GoogleEvent>(token, path + "?sendUpdates=none", {
    method: "PATCH", headers: { "If-Match": event.etag },
    body: JSON.stringify({ extendedProperties: { private: { [COMPLETION_PROPERTY]: completed ? new Date().toISOString() : null } } }),
  });
}
export type CalendarConnection =
  | { kind: "persistent"; id: string }
  | { kind: "temporary"; id: string; token: string };

const SERVER_API = (process.env.NEXT_PUBLIC_BASE_PATH ?? "") + "/api/google-calendar";
async function calendarServer<T>(query = "", body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(SERVER_API + query, {
    method: body ? "POST" : "GET", credentials: "same-origin", cache: "no-store", signal,
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw new CalendarError(response.status);
  return response.json() as Promise<T>;
}

export async function findCalendarSession(signal?: AbortSignal) {
  return calendarServer<{ enabled: boolean; calendarId: string | null }>("?action=session", undefined, signal);
}
export async function startCalendarSession(previousCalendarId?: string) {
  const { authorizationUrl } = await calendarServer<{ authorizationUrl: string }>("", { action: "connect", previousCalendarId });
  const url = new URL(authorizationUrl);
  if (url.origin !== "https://accounts.google.com" || url.pathname !== "/o/oauth2/v2/auth") throw new Error("Unexpected OAuth origin");
  return url.href;
}
export function endCalendarSession() {
  return calendarServer("", { action: "disconnect" });
}
export async function listConnectedCalendar(connection: CalendarConnection, month: string, signal?: AbortSignal) {
  if (connection.kind === "temporary") return listCalendarEvents(connection.token, connection.id, month, signal);
  const { events } = await calendarServer<{ events: GoogleEvent[] }>("?action=list&month=" + encodeURIComponent(month), undefined, signal);
  return events;
}
export function readConnectedCalendarEvent(connection: CalendarConnection, eventId: string) {
  return connection.kind === "temporary" ? readCalendarEvent(connection.token, connection.id, eventId)
    : calendarServer<GoogleEvent>("?action=event&id=" + encodeURIComponent(eventId));
}
export function writeConnectedCalendarEvent(
  connection: CalendarConnection, event: NativeEvent,
  options: { previous?: GoogleEvent; repeatYearly?: boolean; insertId?: string },
) {
  if (connection.kind === "temporary") return writeCalendarEvent(connection.token, connection.id, event, options);
  return calendarServer<GoogleEvent>("", {
    action: "save", event, id: options.previous?.id, etag: options.previous?.etag,
    repeatYearly: options.repeatYearly, insertId: options.insertId,
  });
}

export function setConnectedCalendarCompletion(connection: CalendarConnection, event: GoogleEvent, completed: boolean) {
  if (!event.etag) throw new CalendarError(412);
  if (connection.kind === "temporary") return setCalendarEventCompletion(connection.token, connection.id, event, completed);
  return calendarServer<GoogleEvent>("", { action: "complete", id: event.id, etag: event.etag, completed });
}

// Earlier offline workers cached every GET, even when the response said no-store.
export async function calendarWorkerIsSafe() {
  if (!("serviceWorker" in navigator)) return true;
  const controller = navigator.serviceWorker.controller;
  if (!controller) return true;
  return new Promise<boolean>(resolve => {
    const channel = new MessageChannel();
    const finish = (allowed: boolean) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(allowed);
    };
    const timer = setTimeout(() => finish(false), 900);
    channel.port1.onmessage = event => finish(event.data === "network-only");
    try { controller.postMessage("assistant-calendar-private-api", [channel.port2]); }
    catch { finish(false); }
  });
}
