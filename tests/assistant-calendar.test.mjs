import assert from "node:assert/strict";
import { test } from "node:test";
import { CalendarError, getOrCreateCalendar, eventResource, formatGoogleDate, listCalendarEvents, writeCalendarEvent } from "../src/lib/assistant-calendar.ts";
const marker = "나의 비서 앱 전용 캘린더 (personal-assistant-app)";
const preferred = { id: "my-calendar", accessRole: "owner", description: marker };
const local = { title: "테스트", content: "", date: "2026-12-31", time: "23:45", reminder1Day: false, reminder3Days: false };
test("all-day end is exclusive; timed values round-trip in Korea", () => {
  assert.deepEqual(eventResource({ ...local, allDay: true }).end, { date: "2027-01-01" });
  assert.deepEqual(formatGoogleDate({ dateTime: "2026-12-31T14:45:00Z" }), { date: "2026-12-31", time: "23:45", allDay: false });
  assert.equal(eventResource(local).end.dateTime, "2026-12-31T15:15:00.000Z");
});
test("calendar reuse trusts marker, owner and pagination; creation not implicit on mismatch", async t => {
  let n = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.method, undefined);
    assert.equal(new URL(url).pathname, "/calendar/v3/users/me/calendarList");
    n++;
    return Response.json(new URL(url).searchParams.has("pageToken") ? { items: [preferred] } : { items: [{ id: "not-it", primary: true, description: marker }], nextPageToken: "next" });
  });
  assert.equal(await getOrCreateCalendar("fake"), "my-calendar");
  await assert.rejects(getOrCreateCalendar("fake", "wrong-id"), { status: 404 });
  assert.equal(n, 4);
});
test("explicit connection creates an isolated Seoul calendar and not another", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([new URL(url).pathname, init.method, init.body ? JSON.parse(init.body) : null]);
    return Response.json(init.method === "POST" ? { id: "calendar-from-google" } : { items: [] });
  });
  assert.equal(await getOrCreateCalendar("fake"), "calendar-from-google");
  assert.deepEqual(calls[1], ["/calendar/v3/calendars", "POST", { summary: "나의 비서", description: marker, timeZone: "Asia/Seoul" }]);
});
test("monthly list uses Korea time, follows pages and filters cancelled records", async t => {
  t.mock.method(globalThis,"fetch",async url => {
    const u = new URL(url);
    assert.equal(u.searchParams.get("timeMin"), "2026-11-24T00:00:00+09:00");
    assert.equal(u.searchParams.get("timeMax"), "2027-01-08T00:00:00+09:00");
    assert.equal(u.searchParams.get("singleEvents"), "true");
    return Response.json(u.searchParams.has("pageToken")
      ? {items: [{ id:"2", start:{date:"2026-12-09"} }]}
      : {items: [{ id:"1", start:{date:"2026-12-01"} }, { id:"x", status:"cancelled", start:{date:"2026-12-09"} }], nextPageToken:"next"});
  });
  assert.deepEqual((await listCalendarEvents("fake", "my-calendar", "2026-12")).map(x=>x.id), ["1","2"]);
});
test("create uses stable client ID; editing patches the same record with etag and preserves duration", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return calls.length < 3 ? Response.json({ id:"abc" }) : new Response(null, { status: 412 });
  });
  const previous = { id:"abc", etag:'"one"',start:{dateTime:"2026-12-20T08:00:00+09:00"},end:{dateTime:"2026-12-20T10:00:00+09:00"} };
  await writeCalendarEvent("fake", "my-calendar", local, { repeatYearly:true, insertId:"abc" });
  await writeCalendarEvent("fake", "my-calendar", local, { previous });
  await assert.rejects(writeCalendarEvent("fake", "my-calendar", local, { previous }), CalendarError);
  assert.equal(calls[0].body.id, "abc");
  assert.deepEqual(calls[0].body.recurrence, ["RRULE:FREQ=YEARLY"]);
  assert.equal(calls[1].init.headers["If-Match"], '"one"');
  assert.equal(calls[1].init.method, "PATCH");
  assert.ok(calls[1].url.endsWith("/my-calendar/events/abc"));
  assert.equal(calls[1].body.end.dateTime, "2026-12-31T16:45:00.000Z");
});

test("completion patches only private metadata; undo clears the marker without deleting the appointment", async t => {
  const { calendarCompletedAt, setCalendarEventCompletion } = await import("../src/lib/assistant-calendar.ts");
  const calls = [];
  t.mock.method(globalThis,"fetch",async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({url:new URL(url),init,body});
    return Response.json({id:"existing",summary:"회식",extendedProperties:body.extendedProperties});
  });
  const previous = {id:"existing",etag:'"original"'};
  const completed = await setCalendarEventCompletion("fake","assistant-calendar",previous,true);
  assert.ok(calendarCompletedAt(completed));
  const undone = await setCalendarEventCompletion("fake","assistant-calendar",previous,false);
  assert.equal(calendarCompletedAt(undone),undefined);
  assert.equal(calls[0].url.pathname,"/calendar/v3/calendars/assistant-calendar/events/existing");
  assert.equal(calls[0].url.searchParams.get("sendUpdates"),"none");
  assert.equal(calls[0].init.method,"PATCH");
  assert.equal(calls[0].init.headers["If-Match"],'"original"');
  assert.deepEqual(Object.keys(calls[0].body),["extendedProperties"]);
  assert.equal(Object.values(calls[1].body.extendedProperties.private)[0],null);
  assert.equal(calls.length,2);
});
