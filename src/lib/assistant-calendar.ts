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
