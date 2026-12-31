"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { regionMatches, restaurantNameMatches, roadIdentity, type RestaurantCandidate } from "../lib/restaurant-identification";
import { CALENDAR_SCOPE, CalendarError, calendarCompletedAt, calendarWorkerIsSafe, endCalendarSession, findCalendarSession, formatGoogleDate, getOrCreateCalendar, listConnectedCalendar, readConnectedCalendarEvent, setConnectedCalendarCompletion, startCalendarSession, writeConnectedCalendarEvent, type CalendarConnection, type GoogleEvent } from "../lib/assistant-calendar";
import KoreanLunarCalendar from "korean-lunar-calendar";
import { decryptBackup, encryptBackup, isEncryptedBackup } from "../lib/encrypted-backup";
import { requestBackupPassword } from "../lib/backup-password-dialog";
import RestaurantVectorMap, { distanceKm, validMapPoint, type MapBounds, type RestaurantMapController } from "../components/restaurant-vector-map";

// Keep the router's native history metadata even before Next.js patches history.
// Replacing it with only our overlay flag makes Next.js reload on browser Back.
function assistantHistoryState(state: Record<string, unknown>) {
  const previous = { ...window.history.state };
  for (const key of Object.keys(previous)) {
    if (key.startsWith("personalAssistant")) delete previous[key];
  }
  return { ...previous, ...state };
}

type Tab = "care" | "home" | "memo" | "work" | "calendar" | "restaurants" | "more" | "weather" | "charge";
type VoiceKind = "memo" | "work" | "calendar";

type SpeechRecognitionResultEventLike = Event & {
  results: { 0: { 0: { transcript: string } } };
};
type SpeechRecognitionErrorEventLike = Event & { error: string };
type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((event: SpeechRecognitionResultEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  start: () => void;
  stop: () => void;
};

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;
type GoogleTokenResponse = {
  access_token?: string;
  error?: string;
  error_description?: string;
};
type GoogleTokenClient = {
  requestAccessToken: (options?: { prompt?: string }) => void;
};

type TesseractApi = {
  recognize: (
    image: File,
    language: string,
    options?: { logger?: (message: { status?: string; progress?: number }) => void },
  ) => Promise<{ data: { text: string } }>;
  createWorker?: (
    languages: string,
    engineMode?: number,
    options?: { logger?: (message: { status?: string; progress?: number }) => void },
  ) => Promise<{
    setParameters?: (parameters: Record<string, string>) => Promise<unknown>;
    recognize: (image: File, options?: { rectangle: { left: number; top: number; width: number; height: number } }) => Promise<{ data: { text: string } }>;
    terminate: () => Promise<void>;
  }>;
};

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
    Tesseract?: TesseractApi;
    google?: {
      accounts: {
        oauth2: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            include_granted_scopes?: boolean;
            error_callback?: () => void;
            callback: (response: GoogleTokenResponse) => void;
          }) => GoogleTokenClient;
        };
      };
    };
  }
}

type WeatherDaily = {
  time: string[];
  weather_code: number[];
  temperature_2m_max: number[];
  temperature_2m_min: number[];
  precipitation_sum: number[];
  wind_speed_10m_max: number[];
  sunrise?: string[];
  sunset?: string[];
  precipitation_probability_max?: number[];
};

type WeatherResponse = {
  current?: {
    temperature_2m: number;
    apparent_temperature: number;
    relative_humidity_2m: number;
    wind_speed_10m: number;
    weather_code: number;
  };
  hourly?: {
    time: string[];
    temperature_2m: number[];
    relative_humidity_2m: number[];
    precipitation_probability: number[];
    precipitation: number[];
    weather_code: number[];
    wind_speed_10m: number[];
  };
  daily: WeatherDaily;
};

type AirQualityResponse = {
  hourly: { time: string[]; pm10: number[]; pm2_5: number[] };
};

type WeatherLocation = {
  name: string;
  area: string;
  latitude: number;
  longitude: number;
  timezone: string;
};
type GreetingWeather = { code: number; rainChance: number; temperature: number };
type GeocodingResult = {
  name: string;
  admin1?: string;
  country?: string;
  latitude: number;
  longitude: number;
  timezone: string;
};
type PlaceSearchResult = {
  display_name: string;
  lat: string;
  lon: string;
  address?: {
    quarter?: string;
    suburb?: string;
    neighbourhood?: string;
    village?: string;
    town?: string;
    city?: string;
    state?: string;
    country?: string;
  };
};
const defaultWeatherLocation: WeatherLocation = {
  name: "서울",
  area: "대한민국",
  latitude: 37.5665,
  longitude: 126.978,
  timezone: "Asia/Seoul",
};
const quickWeatherLocations: WeatherLocation[] = [
  {
    name: "성안동",
    area: "울산광역시 중구",
    latitude: 35.576,
    longitude: 129.326,
    timezone: "Asia/Seoul",
  },
  defaultWeatherLocation,
  {
    name: "부산",
    area: "대한민국",
    latitude: 35.1796,
    longitude: 129.0756,
    timezone: "Asia/Seoul",
  },
  {
    name: "대구",
    area: "대한민국",
    latitude: 35.8714,
    longitude: 128.6014,
    timezone: "Asia/Seoul",
  },
  {
    name: "인천",
    area: "대한민국",
    latitude: 37.4563,
    longitude: 126.7052,
    timezone: "Asia/Seoul",
  },
  {
    name: "광주",
    area: "대한민국",
    latitude: 35.1595,
    longitude: 126.8526,
    timezone: "Asia/Seoul",
  },
  {
    name: "대전",
    area: "대한민국",
    latitude: 36.3504,
    longitude: 127.3845,
    timezone: "Asia/Seoul",
  },
  {
    name: "제주",
    area: "대한민국",
    latitude: 33.4996,
    longitude: 126.5312,
    timezone: "Asia/Seoul",
  },
];

type Memo = {
  color?: NoteColor;
  todayDate?: string;
  revisions?: {title:string;content:string;category:Memo["category"];savedAt:string}[];
  id: number;
  title: string;
  content: string;
  category: "개인" | "아이디어" | "생활";
  pinned: boolean;
  deleted: boolean;
  completed?: boolean;
  completedAt?: string;
  createdAt: string;
  updatedAt?: string;
};

const sampleMemos: Memo[] = [];

type WorkItem = {
  color?: NoteColor;
  todayDate?: string;
  revisions?: { title: string; savedAt: string }[];
  id: number;
  title: string;
  details: string;
  project: string;
  completed: boolean;
  archived?: boolean;
  pinned?: boolean;
  completedAt?: string;
  createdAt: string;
  updatedAt?: string;
};

const sampleWorkItems: WorkItem[] = [];

type CalendarEvent = {
  id: number;
  title: string;
  date: string;
  time: string;
  allDay?: boolean;
  content: string;
  repeatYearly: boolean;
  calendarType: "solar" | "lunar";
  reminder3Days: boolean;
  reminder1Day: boolean;
  googleEventId?: string;
  googleEventUrl?: string;
  assistantCalendarId?: string;
  remote?: GoogleEvent;
  deleted?: boolean;
  completed?: boolean;
  completedAt?: string;
  archivedAt?: string;
};

type BackupPayload = {
  app: "personal-assistant-app";
  version: 1;
  exportedAt: string;
  memos: Memo[];
  workItems: WorkItem[];
  events: Array<CalendarEvent & { duration?: string; category?: string }>;
  weatherLocation?: WeatherLocation;
  savedWeatherLocations?: WeatherLocation[];
  chargers?: ChargerFavorite[];
  restaurants?: Restaurant[];
  appSettings?: AppSettings;
  care?:CareItem[];
};

type AppSettings = {
  restaurantSearchRegion?: string;
  autoDeleteCompletedMemos: boolean;
  lastBackupAttemptAt?: string;
  lastBackupFileName?: string;
  lastBackupOutcome?: "shared" | "downloaded" | "cancelled";
};

const defaultAppSettings: AppSettings = {
  autoDeleteCompletedMemos: false,
};

const extraPlaces = [
  {id:"여행지",icon:"🌊"},{id:"산책",icon:"🚶"},{id:"자전거",icon:"🚲"},{id:"주차",icon:"🅿️"},
  {id:"충전",icon:"⚡"},{id:"사진 명소",icon:"📷"},{id:"기타 장소",icon:"📍"}
] as const;
type RestaurantCategory =
  | typeof extraPlaces[number]["id"]
  | "전체"
  | "한식"
  | "국밥"
  | "면"
  | "고기"
  | "회·해산물"
  | "일식"
  | "중식"
  | "양식"
  | "치킨·분식"
  | "카페·디저트"
  | "기타";

type Restaurant = {
  id: number;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  category: Exclude<RestaurantCategory, "전체">;
  tags: string[];
  memo: string;
  mapUrl?: string;
  rating?: number;
  visited: boolean;
  revisit?: boolean;
  createdAt: string;
  sourceUrl?: string;
  sourceAttribution?: string;
};

type RestaurantImportRecord = {
  name: string;
  address: string;
  category: Exclude<RestaurantCategory, "전체">;
  tags?: string[];
  memo?: string;
  mapUrl?: string;
  rating?: number;
  visited?: boolean;
  revisit?: boolean;
  latitude?: number;
  longitude?: number;
};

type RestaurantImportPayload = {
  app: "personal-assistant-app";
  type: "restaurants";
  version: 1;
  exportedAt: string;
  restaurants: RestaurantImportRecord[];
};

type LegacyRestaurant = Omit<Restaurant, "category"> & {
  category: Restaurant["category"] | "국밥·면";
};

const restaurantCategories: Array<{ id: RestaurantCategory; icon: string }> = [
  { id: "전체", icon: "🍽️" },
  { id: "한식", icon: "🍚" },
  { id: "국밥", icon: "🍲" },
  { id: "면", icon: "🍜" },
  { id: "고기", icon: "🥩" },
  { id: "회·해산물", icon: "🐟" },
  { id: "일식", icon: "🍣" },
  { id: "중식", icon: "🥟" },
  { id: "양식", icon: "🍝" },
  { id: "치킨·분식", icon: "🍗" },
  { id: "카페·디저트", icon: "☕" },
  { id: "기타", icon: "📍" },
];

const allPlaceKinds=[...restaurantCategories,...extraPlaces];
const placeGroup=(category:RestaurantCategory)=>extraPlaces.some(x=>x.id===category)?category:"맛집";
const categoryIcon = (category: RestaurantCategory) =>
  allPlaceKinds.find((item) => item.id === category)?.icon ?? "📍";

function normalizeRestaurant(restaurant: LegacyRestaurant): Restaurant {
  if (restaurant.category !== "국밥·면") return restaurant as Restaurant;
  const searchableText = `${restaurant.name} ${(restaurant.tags ?? []).join(" ")} ${restaurant.memo ?? ""}`;
  const isNoodle = /(면|국수|냉면|짬뽕|짜장|우동|라멘|라면|쌀국수|소바|메밀)/.test(searchableText);
  return { ...restaurant, category: isNoodle ? "면" : "국밥" };
}

type SharedRestaurantImage = {
  id?: number;
  blob: Blob;
  name: string;
  type: string;
  lastModified: number;
};

type SharedRestaurantPlace = {
  title: string;
  text: string;
  url: string;
};

type ResolvedMapPlace = {
  name: string;
  address: string;
  latitude: number | null;
  longitude: number | null;
};

function takeSharedRestaurantContent(): Promise<{ files: File[]; place: SharedRestaurantPlace | null }> {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open("personal-assistant-share-target", 2);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("restaurant-images"))
        database.createObjectStore("restaurant-images", { keyPath: "id", autoIncrement: true });
      if (!database.objectStoreNames.contains("restaurant-places"))
        database.createObjectStore("restaurant-places", { keyPath: "id", autoIncrement: true });
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction(["restaurant-images", "restaurant-places"], "readwrite");
      const imageStore = transaction.objectStore("restaurant-images");
      const placeStore = transaction.objectStore("restaurant-places");
      const getRequest = imageStore.getAll();
      const getPlaceRequest = placeStore.getAll();
      let records: SharedRestaurantImage[] = [];
      let places: SharedRestaurantPlace[] = [];
      getRequest.onsuccess = () => {
        records = getRequest.result as SharedRestaurantImage[];
        imageStore.clear();
      };
      getPlaceRequest.onsuccess = () => {
        places = getPlaceRequest.result as SharedRestaurantPlace[];
        placeStore.clear();
      };
      transaction.oncomplete = () => {
        database.close();
        resolve({
          files: records.map((record, index) => new File(
            [record.blob],
            record.name || `맛집-공유-${index + 1}.jpg`,
            { type: record.type || record.blob.type || "image/jpeg", lastModified: record.lastModified || Date.now() },
          )),
          place: places.at(-1) ?? null,
        });
      };
      transaction.onerror = () => {
        database.close();
        reject(transaction.error);
      };
    };
  });
}

const sampleEvents: CalendarEvent[] = [];
const COMPLETED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

function retainRecentCompleted<T extends { completed?: boolean; completedAt?: string }>(
  items: T[],
  autoDelete = false,
): T[] {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  return items
    .map((item) =>
      item.completed && !item.completedAt ? { ...item, completedAt: nowIso } : item,
    )
    .filter(
      (item) =>
        !autoDelete ||
        !item.completed ||
        !item.completedAt ||
        now - Date.parse(item.completedAt) < COMPLETED_RETENTION_MS,
    );
}

function isPastCompletionMonth(event: CalendarEvent, now = new Date()) {
  if (!event.completed) return false;
  const completedDate = event.completedAt ? new Date(event.completedAt) : now;
  if (Number.isNaN(completedDate.getTime())) return false;
  return (
    completedDate.getFullYear() < now.getFullYear() ||
    (completedDate.getFullYear() === now.getFullYear() && completedDate.getMonth() < now.getMonth())
  );
}

function calendarEventIsVisible(event: CalendarEvent, now = new Date()) {
  return !event.deleted && (Boolean(event.remote) || !event.completed || !isPastCompletionMonth(event, now));
}

function retainCompletedEvents(items: CalendarEvent[]): CalendarEvent[] {
  const now = new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  return items
    .map((item) => {
      if (!item.completed) return item;
      const withCompletedAt = item.completedAt ? item : { ...item, completedAt: nowIso };
      return isPastCompletionMonth(withCompletedAt, now) && !withCompletedAt.archivedAt
        ? { ...withCompletedAt, archivedAt: nowIso }
        : withCompletedAt;
    })
    .filter(
      (item) =>
        !item.completed ||
        !item.archivedAt ||
        nowMs - Date.parse(item.archivedAt) < COMPLETED_RETENTION_MS,
    );
}

function normalizeCalendarEvent(
  event: CalendarEvent & { duration?: string; category?: string },
): CalendarEvent {
  return {
    id: event.id,
    title: event.title,
    date: event.date,
    time: event.time,
    allDay: Boolean(event.allDay),
    content:
      event.content ??
      [event.duration, event.category].filter(Boolean).join(" · "),
    repeatYearly: Boolean(event.repeatYearly),
    calendarType: event.calendarType ?? "solar",
    reminder3Days: Boolean(event.reminder3Days),
    reminder1Day: Boolean(event.reminder1Day),
    googleEventId: event.googleEventId,
    googleEventUrl: event.googleEventUrl,
    assistantCalendarId: event.assistantCalendarId,
    deleted: Boolean(event.deleted),
    completed: Boolean(event.completed),
    completedAt: event.completedAt,
    archivedAt: event.archivedAt,
  };
}

let googleIdentityPromise: Promise<void> | null = null;
function loadGoogleIdentity() {
  if (window.google) return Promise.resolve();
  if (googleIdentityPromise) return googleIdentityPromise;
  googleIdentityPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Google Identity load failed"));
    document.head.appendChild(script);
  });
  return googleIdentityPromise;
}

function localDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function solarToLunar(dateKey: string) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const calendar = new KoreanLunarCalendar();
  if (!calendar.setSolarDate(year, month, day)) return null;
  return calendar.getLunarCalendar();
}

function lunarToSolar(year: number, month: number, day: number) {
  const calendar = new KoreanLunarCalendar();
  if (!calendar.setLunarDate(year, month, day, false)) return null;
  const solar = calendar.getSolarCalendar();
  return `${solar.year}-${String(solar.month).padStart(2, "0")}-${String(solar.day).padStart(2, "0")}`;
}

function addDays(dateKey: string, amount: number) {
  const date = new Date(`${dateKey}T12:00:00`);
  date.setDate(date.getDate() + amount);
  return localDateKey(date);
}

const holidayCache = new Map<number, Map<string, string>>();

function koreanHolidays(year: number) {
  const cached = holidayCache.get(year);
  if (cached) return cached;

  const base = new Map<string, string[]>();
  const substitutes = new Map<string, string>();
  const add = (date: string | null, name: string) => {
    if (!date) return;
    base.set(date, [...(base.get(date) ?? []), name]);
  };

  add(`${year}-01-01`, "신정");
  add(`${year}-03-01`, "삼일절");
  if (year >= 2026) add(`${year}-05-01`, "근로자의 날");
  add(`${year}-05-05`, "어린이날");
  add(`${year}-06-06`, "현충일");
  if (year >= 2026) add(`${year}-07-17`, "제헌절");
  add(`${year}-08-15`, "광복절");
  add(`${year}-10-03`, "개천절");
  add(`${year}-10-09`, "한글날");
  add(`${year}-12-25`, "성탄절");

  const seollal = lunarToSolar(year, 1, 1);
  const buddha = lunarToSolar(year, 4, 8);
  const chuseok = lunarToSolar(year, 8, 15);
  if (seollal) {
    add(addDays(seollal, -1), "설날 연휴");
    add(seollal, "설날");
    add(addDays(seollal, 1), "설날 연휴");
  }
  add(buddha, "부처님오신날");
  if (chuseok) {
    add(addDays(chuseok, -1), "추석 연휴");
    add(chuseok, "추석");
    add(addDays(chuseok, 1), "추석 연휴");
  }

  const isWeekend = (dateKey: string) => {
    const day = new Date(`${dateKey}T12:00:00`).getDay();
    return day === 0 || day === 6;
  };
  const addSubstitute = (after: string, name: string) => {
    let candidate = addDays(after, 1);
    while (base.has(candidate) || substitutes.has(candidate) || isWeekend(candidate)) {
      candidate = addDays(candidate, 1);
    }
    substitutes.set(candidate, `${name} 대체공휴일`);
  };

  const substituteEligible = new Set([
    "삼일절", "광복절", "개천절", "한글날", "부처님오신날", "어린이날", "성탄절",
    ...(year >= 2026 ? ["근로자의 날", "제헌절"] : []),
  ]);
  for (const [date, names] of base) {
    for (const name of names) {
      if (substituteEligible.has(name) && (isWeekend(date) || names.length > 1)) {
        addSubstitute(date, name);
      }
    }
  }
  for (const [center, name] of [[seollal, "설날"], [chuseok, "추석"]] as const) {
    if (!center) continue;
    const dates = [addDays(center, -1), center, addDays(center, 1)];
    const needsSubstitute = dates.some((date) =>
      new Date(`${date}T12:00:00`).getDay() === 0 || (base.get(date)?.length ?? 0) > 1,
    );
    if (needsSubstitute) addSubstitute(dates[2], name);
  }

  const holidays = new Map<string, string>();
  for (const [date, names] of base) holidays.set(date, names.join(" · "));
  for (const [date, name] of substitutes) holidays.set(date, name);
  holidayCache.set(year, holidays);
  return holidays;
}

function holidayName(dateKey: string) {
  return koreanHolidays(Number(dateKey.slice(0, 4))).get(dateKey) ?? "";
}

function isSunday(dateKey: string) {
  return new Date(`${dateKey}T12:00:00`).getDay() === 0;
}

function eventOccursOn(event: CalendarEvent, solarDate: string) {
  if (!event.repeatYearly) return event.date === solarDate;
  if (event.calendarType === "lunar") {
    const lunar = solarToLunar(solarDate);
    return Boolean(
      lunar &&
      `${String(lunar.month).padStart(2, "0")}-${String(lunar.day).padStart(2, "0")}` ===
        event.date.slice(5),
    );
  }
  return event.date.slice(5) === solarDate.slice(5);
}

function occurrenceInYear(event: CalendarEvent, year: number) {
  if (!event.repeatYearly) return event.date;
  const month = Number(event.date.slice(5, 7));
  const day = Number(event.date.slice(8, 10));
  if (event.calendarType === "lunar") return lunarToSolar(year, month, day);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function nextOccurrence(event: CalendarEvent, from = new Date()) {
  const today = localDateKey(from);
  if (!event.repeatYearly) return event.date >= today ? event.date : null;
  const thisYear = occurrenceInYear(event, from.getFullYear());
  if (thisYear && thisYear >= today) return thisYear;
  return occurrenceInYear(event, from.getFullYear() + 1);
}

function daysBetween(from: string, to: string) {
  const start = new Date(`${from}T00:00:00`).getTime();
  const end = new Date(`${to}T00:00:00`).getTime();
  return Math.round((end - start) / 86400000);
}

const menuItems: { icon: string; label: string; id: Tab }[] = [
  { icon: "⌂", label: "홈", id: "home" },
  { icon: "✎", label: "메모", id: "memo" },
  { icon: "✓", label: "업무", id: "work" },
  { icon: "●", label: "내 장소", id: "restaurants" },
  { icon: "•••", label: "더보기", id: "more" },
];

const validTabs: Tab[] = ["care",
  "home", "memo", "work", "calendar", "restaurants", "more", "weather", "charge",
];

type ChargerFavorite = {
  id: number;
  name: string;
  address: string;
  operator: string;
  speed: string;
  distance: string;
  memberPrice: string;
  guestPrice: string;
  ready: number;
  busy: number;
  down: number;
  slowCount: number;
  fastCount: number;
  latitude: number;
  longitude: number;
};

const defaultChargers: ChargerFavorite[] = [
  { id: 1, name: "성안동 공영주차장", address: "울산 중구 성안동 공영주차장", operator: "Turu Charger", speed: "완속 7kW", distance: "0.8km", memberPrice: "292원", guestPrice: "324원", ready: 2, busy: 1, down: 0, slowCount: 3, fastCount: 0, latitude: 35.5757, longitude: 129.3256 },
  { id: 2, name: "울산 중구청", address: "울산광역시 중구 중앙길 1", operator: "Turu Charger", speed: "급속 100kW", distance: "2.1km", memberPrice: "347원", guestPrice: "389원", ready: 3, busy: 2, down: 0, slowCount: 1, fastCount: 5, latitude: 35.5681, longitude: 129.3327 },
  { id: 3, name: "울산 종합운동장", address: "울산광역시 중구 염포로 55", operator: "Turu Charger", speed: "완속 7kW", distance: "4.7km", memberPrice: "292원", guestPrice: "324원", ready: 4, busy: 0, down: 1, slowCount: 5, fastCount: 0, latitude: 35.5615, longitude: 129.3499 },
  { id: 4, name: "부산 본가 주변", address: "부산광역시", operator: "현대 E-pit", speed: "급속 100kW", distance: "즐겨찾기", memberPrice: "확인 필요", guestPrice: "확인 필요", ready: 1, busy: 2, down: 0, slowCount: 0, fastCount: 3, latitude: 35.1796, longitude: 129.0756 },
  { id: 5, name: "자주 가는 업무 현장", address: "울산광역시", operator: "환경부", speed: "완속 7kW", distance: "즐겨찾기", memberPrice: "292원", guestPrice: "324원", ready: 1, busy: 0, down: 0, slowCount: 2, fastCount: 1, latitude: 35.576, longitude: 129.326 },
];

function greetingForNow(date = new Date()) {
  const hour = date.getHours();
  if (hour < 6) return "늦은 시간이네요";
  if (hour < 12) return "좋은 아침이에요";
  if (hour < 18) return "좋은 오후예요";
  return "편안한 저녁이에요";
}

function weatherGreeting(weather: GreetingWeather | null) {
  const base = greetingForNow();
  if (!weather) return { title: base, detail: "오늘의 날씨를 확인하는 중이에요" };
  if (weather.code >= 95)
    return { title: "천둥번개 가능성이 있어요", detail: "외출 전 기상 정보를 한 번 더 확인하세요" };
  if (weather.code >= 51 || weather.rainChance >= 60)
    return { title: base, detail: "오늘 비 가능성이 있어요 · 우산을 챙기세요" };
  if (weather.code <= 1)
    return { title: "맑은 " + base.replace("좋은 ", ""), detail: `${Math.round(weather.temperature)}° · 가볍게 하루를 시작해 볼까요` };
  return { title: "구름 낀 " + base.replace("좋은 ", ""), detail: `${Math.round(weather.temperature)}° · 필요한 일부터 가볍게 정리해요` };
}

function todayLabel(date = new Date()) {
  return new Intl.DateTimeFormat("ko-KR", {
    month: "long",
    day: "numeric",
    weekday: "long",
  }).format(date);
}

function openNaverMap(address: string) {
  window.open(
    `https://map.naver.com/p/search/${encodeURIComponent(address)}`,
    "_blank",
    "noopener,noreferrer",
  );
}

function openRestaurantMap(restaurant: Restaurant) {
  if (/^https:\/\/(naver\.me|map\.naver\.com)\//i.test(restaurant.mapUrl ?? "")) {
    window.open(restaurant.mapUrl, "_blank", "noopener,noreferrer");
    return;
  }
  openNaverMap(restaurant.name);
}

function analyzeVoiceText(text: string) {
  const now = new Date();
  let date = localDateKey(now);
  let time = "09:00";
  let kind: VoiceKind = "memo";
  if (/(업무|할\s?일|해야\s?할|작업)/.test(text)) kind = "work";
  if (
    /(일정|약속|회의|예약|생일|오늘|내일|모레|\d+월\s*\d+일|\d+시)/.test(text)
  )
    kind = "calendar";

  if (text.includes("모레")) {
    const target = new Date(now);
    target.setDate(target.getDate() + 2);
    date = localDateKey(target);
  } else if (text.includes("내일")) {
    const target = new Date(now);
    target.setDate(target.getDate() + 1);
    date = localDateKey(target);
  }

  const dateMatch = text.match(/(?:(\d{4})년\s*)?(\d{1,2})월\s*(\d{1,2})일/);
  if (dateMatch)
    date = `${dateMatch[1] ?? now.getFullYear()}-${String(Number(dateMatch[2])).padStart(2, "0")}-${String(Number(dateMatch[3])).padStart(2, "0")}`;
  const timeMatch = text.match(
    /(?:(오전|오후)\s*)?(\d{1,2})시(?:\s*(\d{1,2})분)?/,
  );
  if (timeMatch) {
    let hour = Number(timeMatch[2]);
    if (timeMatch[1] === "오후" && hour < 12) hour += 12;
    if (timeMatch[1] === "오전" && hour === 12) hour = 0;
    time = `${String(Math.min(hour, 23)).padStart(2, "0")}:${String(Number(timeMatch[3] ?? 0)).padStart(2, "0")}`;
  }
  return { kind, date, time };
}

function voiceTitle(text: string) {
  const cleaned = text
    .replace(/^(메모|업무|일정)\s*(해줘|추가|등록|작성)?\s*/g, "")
    .replace(/\s*(메모해줘|기록해줘|추가해줘|등록해줘)\s*$/g, "")
    .trim();
  return (cleaned || text.trim()).slice(0, 42);
}

function HomeWeather({
  location,
  onCurrentWeather,
}: {
  location: WeatherLocation;
  onCurrentWeather?: (weather: GreetingWeather) => void;
}) {
  const [forecast, setForecast] = useState<WeatherResponse | null>(null);
  const [air, setAir] = useState<AirQualityResponse | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const common = `latitude=${location.latitude}&longitude=${location.longitude}&timezone=${encodeURIComponent(location.timezone)}&forecast_days=16&wind_speed_unit=ms`;
    const forecastUrl = `https://api.open-meteo.com/v1/forecast?${common}&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code&hourly=temperature_2m,relative_humidity_2m,precipitation_probability,precipitation,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max,sunrise,sunset`;
    const airUrl = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${location.latitude}&longitude=${location.longitude}&timezone=${encodeURIComponent(location.timezone)}&hourly=pm10,pm2_5`;
    fetch(forecastUrl)
      .then(async (weatherResponse) => {
        if (!weatherResponse.ok) throw new Error("home weather request failed");
        const weatherValue = (await weatherResponse.json()) as WeatherResponse;
        setFailed(false);
        setForecast(weatherValue);
      })
      .catch(() => setFailed(true));
    fetch(airUrl)
      .then(async (airResponse) => {
        if (airResponse.ok) setAir((await airResponse.json()) as AirQualityResponse);
      })
      .catch(() => setAir(null));
  }, [location]);

  useEffect(() => {
    if (!forecast?.current || !forecast.hourly) return;
    const now = new Date();
    const currentHour = `${localDateKey(now)}T${String(now.getHours()).padStart(2, "0")}:00`;
    const currentIndex = Math.max(
      0,
      forecast.hourly.time.findIndex((time) => time >= currentHour),
    );
    onCurrentWeather?.({
      code: forecast.current.weather_code,
      rainChance: forecast.hourly.precipitation_probability[currentIndex] ?? 0,
      temperature: forecast.current.temperature_2m,
    });
  }, [forecast, onCurrentWeather]);

  if (failed)
    return (
      <div className="home-weather-error">오늘 날씨를 불러오지 못했어요</div>
    );
  if (!forecast?.hourly)
    return (
      <div className="home-weather-loading">
        오늘 날씨를 불러오는 중이에요
      </div>
    );

  const now = new Date();
  const currentHour = `${localDateKey(now)}T${String(now.getHours()).padStart(2, "0")}:00`;
  const startIndex = Math.max(
    0,
    forecast.hourly.time.findIndex((time) => time >= currentHour),
  );
  const airIndex = air?.hourly
    ? Math.max(0, air.hourly.time.findIndex((time) => time >= currentHour))
    : -1;
  const pm10 = airIndex >= 0 ? Math.round(air?.hourly.pm10[airIndex] ?? 0) : null;
  const pm25 = airIndex >= 0 ? Math.round(air?.hourly.pm2_5[airIndex] ?? 0) : null;
  const rainChance = forecast.hourly.precipitation_probability[startIndex] ?? 0;
  const rainAmount = forecast.hourly.precipitation[startIndex] ?? 0;

  return (
    <section
      className="home-weather home-weather-compact"
      aria-label={`${location.name} 오늘 날씨`}
    >
      <div className="home-weather-current">
        <div>
          <p>
            {location.name} ·{" "}
            {weatherLabel(forecast.current?.weather_code ?? 3)}
          </p>
          <strong>{Math.round(forecast.current?.temperature_2m ?? 0)}°</strong>
          <span>
            최고 {Math.round(forecast.daily.temperature_2m_max[0] ?? 0)}° · 최저{" "}
            {Math.round(forecast.daily.temperature_2m_min[0] ?? 0)}°
          </span>
        </div>
        <b>{weatherIcon(forecast.current?.weather_code ?? 3)}</b>
      </div>
      <div className="compact-weather-facts">
        <span>습도 {Math.round(forecast.current?.relative_humidity_2m ?? 0)}%</span>
        <span>바람 {(forecast.current?.wind_speed_10m ?? 0).toFixed(1)}m/s</span>
        {rainChance > 10 && <span>비 {rainChance}%</span>}
        {rainAmount > 1 && <span>강수 {rainAmount.toFixed(1)}mm</span>}
        {pm10 !== null && <span>미세 {pm10}</span>}
        {pm25 !== null && <span>초미세 {pm25}</span>}
      </div>
    </section>
  );
}

function VoiceCapture({
  close,
  save,
}: {
  close: () => void;
  save: (kind: VoiceKind, text: string, date: string, time: string) => void;
}) {
  const initial = analyzeVoiceText("");
  const [text, setText] = useState("");
  const [kind, setKind] = useState<VoiceKind>(initial.kind);
  const [date, setDate] = useState(initial.date);
  const [time, setTime] = useState(initial.time);
  const [listening, setListening] = useState(false);
  const [message, setMessage] = useState("마이크를 누르고 편하게 말씀하세요.");
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const applyAnalysis = (value: string) => {
    const analyzed = analyzeVoiceText(value);
    setKind(analyzed.kind);
    setDate(analyzed.date);
    setTime(analyzed.time);
  };
  const toggleListening = () => {
    if (listening) {
      recognitionRef.current?.stop();
      return;
    }
    const Recognition =
      window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!Recognition) {
      setMessage(
        "이 브라우저는 음성인식을 지원하지 않아요. 아래 칸에 직접 입력해 주세요.",
      );
      return;
    }
    const recognition = new Recognition();
    recognitionRef.current = recognition;
    recognition.lang = "ko-KR";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.onstart = () => {
      setListening(true);
      setMessage("듣고 있어요… 말씀을 마치면 자동으로 글자로 바뀝니다.");
    };
    recognition.onend = () => {
      setListening(false);
      recognitionRef.current = null;
    };
    recognition.onerror = (event) => {
      setListening(false);
      setMessage(
        event.error === "not-allowed"
          ? "마이크 권한을 허용한 뒤 다시 눌러 주세요."
          : "잘 듣지 못했어요. 다시 말하거나 직접 입력해 주세요.",
      );
    };
    recognition.onresult = (event) => {
      const transcript = event.results[0][0].transcript.trim();
      setText(transcript);
      applyAnalysis(transcript);
      setMessage("말씀하신 내용을 확인하고 저장 종류를 선택해 주세요.");
    };
    recognition.start();
  };
  return (
    <div
      className="voice-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="음성 빠른 입력"
    >
      <section className="voice-sheet">
        <header>
          <div>
            <p className="eyebrow">무료 음성 입력</p>
            <h2>말로 기록하기</h2>
          </div>
          <button onClick={close} aria-label="닫기">
            ×
          </button>
        </header>
        <button
          className={`listen-button ${listening ? "listening" : ""}`}
          onClick={toggleListening}
        >
          <span>{listening ? "■" : "●"}</span>
          {listening ? "듣기 멈추기" : "마이크로 말하기"}
        </button>
        <p className="voice-message">{message}</p>
        <label>
          인식된 내용
          <textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="예: 내일 오후 2시 치과 예약 일정 등록해줘"
            rows={4}
          />
        </label>
        <button className="analyze-button" onClick={() => applyAnalysis(text)}>
          내용 다시 분석
        </button>
        <div className="voice-kind">
          <button
            className={kind === "memo" ? "selected" : ""}
            onClick={() => setKind("memo")}
          >
            메모
          </button>
          <button
            className={kind === "work" ? "selected" : ""}
            onClick={() => setKind("work")}
          >
            업무
          </button>
          <button
            className={kind === "calendar" ? "selected" : ""}
            onClick={() => setKind("calendar")}
          >
            일정
          </button>
        </div>
        {kind === "calendar" && (
          <div className="voice-date">
            <label>
              날짜
              <input
                type="date"
                value={date}
                onChange={(event) => setDate(event.target.value)}
              />
            </label>
            <label>
              시간
              <input
                type="time"
                value={time}
                onChange={(event) => setTime(event.target.value)}
              />
            </label>
          </div>
        )}
        <footer>
          <button className="cancel" onClick={close}>
            취소
          </button>
          <button
            disabled={!text.trim()}
            onClick={() => save(kind, text.trim(), date, time)}
          >
            확인 후 저장
          </button>
        </footer>
      </section>
    </div>
  );
}

function HomeCalendar({
  events,
  openCalendar,
}: {
  events: CalendarEvent[];
  openCalendar: () => void;
}) {
  const [visibleMonth, setVisibleMonth] = useState(
    () => new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  );
  const monthSwipeStart = useRef<{
    x: number;
    y: number;
    pointerId: number;
  } | null>(null);
  const lastMonthSwipeAt = useRef(0);
  const year = visibleMonth.getFullYear();
  const month = visibleMonth.getMonth();
  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const today = localDateKey();
  const changeMonth = (amount: number) =>
    setVisibleMonth(
      (current) =>
        new Date(current.getFullYear(), current.getMonth() + amount, 1),
    );
  const startMonthSwipe = (event: React.PointerEvent<HTMLElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    monthSwipeStart.current = {
      x: event.clientX,
      y: event.clientY,
      pointerId: event.pointerId,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const finishMonthSwipe = (event: React.PointerEvent<HTMLElement>) => {
    const start = monthSwipeStart.current;
    monthSwipeStart.current = null;
    if (!start || start.pointerId !== event.pointerId) return;
    const horizontalDistance = event.clientX - start.x;
    const verticalDistance = event.clientY - start.y;
    if (
      Math.abs(horizontalDistance) < 48 ||
      Math.abs(horizontalDistance) <= Math.abs(verticalDistance) * 1.2
    )
      return;
    event.preventDefault();
    lastMonthSwipeAt.current = Date.now();
    changeMonth(horizontalDistance < 0 ? 1 : -1);
  };
  const cancelMonthSwipe = () => {
    monthSwipeStart.current = null;
  };
  const calendarClickWasSwipe = () =>
    Date.now() - lastMonthSwipeAt.current < 350;

  return (
    <section
      className="home-calendar swipe-month-card"
      onPointerDown={startMonthSwipe}
      onPointerUp={finishMonthSwipe}
      onPointerCancel={cancelMonthSwipe}
      aria-label="월간 캘린더, 좌우로 밀어 이전 달이나 다음 달로 이동"
    >
      <header>
        <button
          onClick={() => {
            if (!calendarClickWasSwipe()) changeMonth(-1);
          }}
          aria-label="이전 달"
        >
          ‹
        </button>
        <strong>{year}년 {month + 1}월</strong>
        <button
          onClick={() => {
            if (!calendarClickWasSwipe()) changeMonth(1);
          }}
          aria-label="다음 달"
        >
          ›
        </button>
      </header>
      <div className="home-calendar-weekdays">
        {["일", "월", "화", "수", "목", "금", "토"].map((day) => <span key={day}>{day}</span>)}
      </div>
      <div className="home-calendar-days">
        {Array.from({ length: 42 }, (_, index) => {
          const day = index - firstDay + 1;
          if (day < 1 || day > daysInMonth) return <span key={index} />;
          const dateKey = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
          const hasEvent = events.some(
            (event) => calendarEventIsVisible(event) && eventOccursOn(event, dateKey),
          );
          const holiday = holidayName(dateKey);
          return (
            <button
              className={`${dateKey === today ? "today" : ""} ${hasEvent ? "has-event" : ""} ${holiday || isSunday(dateKey) ? "holiday" : ""} ${holiday ? "public-holiday" : ""}`}
              onClick={() => {
                if (!calendarClickWasSwipe()) openCalendar();
              }}
              key={dateKey}
              title={holiday || undefined}
              aria-label={`${month + 1}월 ${day}일${holiday ? `, ${holiday}` : ""}${hasEvent ? ", 일정 있음" : ""}`}
            >
              {day}
            </button>
          );
        })}
      </div>
      <button
        className="home-calendar-manage"
        onClick={() => {
          if (!calendarClickWasSwipe()) openCalendar();
        }}
      >
        ＋ 일정 추가·관리
      </button>
    </section>
  );
}

function HomeView({
  workItems,setMemos,setWorkItems,
  go,
  memos,
  events,
  weatherLocation,
  openVoice,
}: {
  workItems:WorkItem[];
  setMemos: React.Dispatch<React.SetStateAction<Memo[]>>;
  setWorkItems: React.Dispatch<React.SetStateAction<WorkItem[]>>;
  go: (tab: Tab) => void;
  memos: Memo[];
  events: CalendarEvent[];
  weatherLocation: WeatherLocation;
  openVoice: () => void;
}) {
  const [currentWeather, setCurrentWeather] = useState<GreetingWeather | null>(null);
  const recentMemos = memos
    .filter((memo) => !memo.deleted && !memo.completed)
    .slice(0, 2);
  const greeting = weatherGreeting(currentWeather);
  const today = localDateKey();
  const todayEvents = events
    .filter(
      (event) => calendarEventIsVisible(event) && eventOccursOn(event, today),
    )
    .sort((a, b) => Number(Boolean(a.completed)) - Number(Boolean(b.completed)) || a.time.localeCompare(b.time));
  const weekEvents = events
    .flatMap((event) => {
      if (!calendarEventIsVisible(event)) return [];
      const occurrence = nextOccurrence(event);
      if (!occurrence) return [];
      const days = daysBetween(today, occurrence);
      return days >= 1 && days <= 7 ? [{ event, occurrence }] : [];
    })
    .sort((a, b) => `${a.occurrence}${a.event.time}`.localeCompare(`${b.occurrence}${b.event.time}`))
    .slice(0, 5);
  const reminderMessages = events.flatMap((event) => {
    if (event.deleted || event.completed) return [];
    const occurrence = nextOccurrence(event);
    if (!occurrence) return [];
    const days = daysBetween(today, occurrence);
    if (
      (days === 3 && event.reminder3Days) ||
      (days === 1 && event.reminder1Day)
    )
      return [{ event, days }];
    return [];
  });
  return (
    <>
      <header className="topbar">
        <div>
          <p className="eyebrow">{todayLabel()}</p>
          <h1>{greeting.title} 👋</h1>
          <p className="greeting-detail">{greeting.detail}</p>
        </div>
        <button className="profile-button" aria-label="내 정보">
          나
        </button>
      </header>
      <button className="quick-input" onClick={openVoice}>
        <span className="mic">●</span>
        <span>메모나 일정을 말해보세요</span>
        <strong>＋</strong>
      </button>
      <HomeWeather
        location={weatherLocation}
        onCurrentWeather={setCurrentWeather}
      />
      <HomeCalendar events={events} openCalendar={() => go("calendar")} />
      {reminderMessages.length > 0 && (
        <section className="reminder-messages" aria-label="일정 알림">
          {reminderMessages.map(({ event, days }) => (
            <button onClick={() => go("calendar")} key={event.id}>
              <span>🔔</span>
              <div>
                <strong>{days}일 후 일정이 있어요</strong>
                <p>
                  {event.title} · {event.allDay ? "종일" : event.time}
                </p>
              </div>
              <b>›</b>
            </button>
          ))}
        </section>
      )}
      <section className="section-block">
        <div className="section-title">
          <h2>오늘 일정</h2>
          <button onClick={() => go("calendar")}>전체보기</button>
        </div>
        {todayEvents.length > 0 ? (
          <article className={`schedule-card ${todayEvents[0].completed ? "completed-entry" : ""}`}>
            <div className="time">
              <strong>
                {todayEvents[0].allDay ? "종일" : todayEvents[0].time}
              </strong>
              {!todayEvents[0].allDay && (
                <span>
                  {Number(todayEvents[0].time.slice(0, 2)) < 12
                    ? "오전"
                    : "오후"}
                </span>
              )}
            </div>
            <div className="divider" />
            <div>
              <strong>{todayEvents[0].title}</strong>
              <p>
                {todayEvents[0].content ||
                  (todayEvents[0].repeatYearly
                    ? "매년 반복 일정"
                    : "내용 없음")}
              </p>
            </div>
          </article>
        ) : (
          <button className="empty-schedule" onClick={() => go("calendar")}>
            오늘 예정된 일정이 없어요 · 일정 추가
          </button>
        )}
      </section>
      <section className="section-block">
        <div className="section-title">
          <h2>이번 주 일정</h2>
          <button onClick={() => go("calendar")}>전체보기</button>
        </div>
        <div className="week-schedule-list">
          {weekEvents.map(({ event, occurrence }) => (
            <button onClick={() => go("calendar")} key={`${event.id}-${occurrence}`}>
              <time>{Number(occurrence.slice(5, 7))}/{Number(occurrence.slice(8, 10))}</time>
              <div><strong>{event.title}</strong><small>{event.allDay ? "종일" : event.time}</small></div>
              <span>›</span>
            </button>
          ))}
          {weekEvents.length === 0 && <p className="empty-week">앞으로 7일간 일정이 없어요.</p>}
        </div>
      </section>
      <section className="section-block">
        <div className="section-title">
          <h2>최근 메모</h2>
          <button onClick={() => go("memo")}>전체보기</button>
        </div>
        <div className="recent-memo-list">
          {recentMemos.map((memo) => (
            <button onClick={() => go("memo")} key={memo.id}>
              <div>
                <strong>{memo.title}</strong>
                <p>{memo.content || "내용 없음"}</p>
              </div>
              <span>›</span>
            </button>
          ))}
          {recentMemos.length === 0 && (
            <button className="empty-recent" onClick={() => go("memo")}>
              아직 메모가 없어요 · 메모 작성
            </button>
          )}
        </div>
      </section>
      <section className="section-block today-notes">
        <div className="section-title"><h2>오늘 볼 메모</h2></div>
        <p className="today-note-hint">메모의 ‘오늘 보기’로 추가 · 날짜가 바뀌면 오늘 목록에서만 숨겨져요.</p>
        {memos.filter((item) => item.todayDate === today && !item.deleted && !item.completed).map((item) => <article key={`memo-${item.id}`}>
          <button onClick={() => go("memo")}><small>일반 메모</small><strong>{item.title}</strong></button>
          <button aria-label={`${item.title} 오늘 목록에서 해제`} onClick={() => setMemos((current) => current.map((entry) => entry.id === item.id ? { ...entry, todayDate: undefined } : entry))}>해제</button>
        </article>)}
        {workItems.filter((item) => item.todayDate === today && !item.archived && !item.completed).map((item) => <article key={`work-${item.id}`}>
          <button onClick={() => { localStorage.setItem("my-assistant-last-work-tab", item.project === "생활" ? "life" : "work"); go("work"); }}><small>{item.project === "생활" ? "생활" : "업무"} 메모</small><strong>{item.title}</strong></button>
          <button aria-label={`${item.title} 오늘 목록에서 해제`} onClick={() => setWorkItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, todayDate: undefined } : entry))}>해제</button>
        </article>)}
        {!memos.some((item) => item.todayDate === today && !item.deleted && !item.completed) && !workItems.some((item) => item.todayDate === today && !item.archived && !item.completed) && <p>오늘 볼 메모를 아직 선택하지 않았어요.</p>}
      </section>
      <section className="shortcut-grid">
        <button onClick={()=>go("care")}><span>◷</span><strong>생활 관리</strong><small>점검·갱신 일정</small></button>
        <button onClick={() => go("memo")}>
          <span>📝</span>
          <strong>빠른 메모</strong>
          <small>바로 기록하기</small>
        </button>
      </section>
    </>
  );
}

function PageHeader({
  title,
  action,
  onAction,
}: {
  title: string;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <header className="page-header">
      <div>
        <p className="eyebrow">나의 비서</p>
        <h1>{title}</h1>
      </div>
      {action && (
        <button
          className="round-add"
          onClick={
            onAction ??
            (() =>
              document
                .querySelector<HTMLButtonElement>(".floating-button")
                ?.click())
          }
        >
          {action}
        </button>
      )}
    </header>
  );
}

function ContactActions({ title, text }: { title: string; text: string }) {
  const [copied, setCopied] = useState("");
  const actions = noteActions(`${title}\n${text}`);
  if (!actions.phones.length && !actions.urls.length && !actions.addresses.length) return null;
  return <details className="note-links"><summary>전화·지도·링크 바로 실행</summary><div>
    {actions.phones.map((phone) => <div className="note-phone" key={phone}><a href={`tel:${phone.replace(/[^+\d]/g, "")}`}>☎ {phone}</a><a href={`sms:${phone.replace(/[^+\d]/g, "")}`}>문자</a><button onClick={async () => { try { await navigator.clipboard.writeText(phone); setCopied(phone); } catch { window.alert("복사하지 못했어요."); } }}>{copied === phone ? "복사됨" : "복사"}</button></div>)}
    {actions.addresses.map((address) => <a key={address} href={`https://map.naver.com/p/search/${encodeURIComponent(address)}`} target="_blank" rel="noopener noreferrer">📍 {address} 검색</a>)}
    {actions.urls.map((url) => <a key={url} href={url} target="_blank" rel="noopener noreferrer">🔗 {url}</a>)}
  </div></details>;
}

function MemoView({
  memos,
  setMemos,
}: {
  memos: Memo[];
  setMemos: React.Dispatch<React.SetStateAction<Memo[]>>;
}) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "pinned" | "completed" | "trash">("all");
  const [editing, setEditing] = useState<Memo | null>(null);
  const [writing, setWriting] = useState(false);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [category, setCategory] = useState<Memo["category"]>("개인");
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const displayMemoTime = (value: string) => {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return value;
    return parsed.toLocaleString("ko-KR", {
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const saved = readDraft("my-assistant-memo-draft");
        if (!saved) return;
        const draft = JSON.parse(saved) as { editingId?: number; title?: string; content?: string; category?: Memo["category"] };
        setTitle(draft.title ?? "");
        setContent(draft.content ?? "");
        setCategory(draft.category ?? "개인");
        setEditing(draft.editingId ? memos.find((memo) => memo.id === draft.editingId) ?? null : null);
        if ((draft.title ?? "").trim() || (draft.content ?? "").trim()) setWriting(true);
      } catch {
        saveDraft("my-assistant-memo-draft",null);
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [memos]);

  useEffect(() => {
    if (!writing) return;
    saveDraft("my-assistant-memo-draft", JSON.stringify({
      editingId: editing?.id,
      title,
      content,
      category,
    }));
  }, [writing, editing, title, content, category]);

  const openNew = () => {
    setEditing(null);
    setTitle("");
    setContent("");
    setCategory("개인");
    setWriting(true);
  };
  const openEdit = (memo: Memo) => {
    setEditing(memo);
    setTitle(memo.title);
    setContent(memo.content);
    setCategory(memo.category);
    setWriting(true);
  };
  const closeEditor = () => {
    setWriting(false);
    setEditing(null);
    setTitle("");
    setContent("");
    saveDraft("my-assistant-memo-draft",null);
  };
  const saveMemo = () => {
    if (!title.trim() && !content.trim()) return;
    if (editing)
      setMemos((items) =>
        items.map((item) =>
          item.id === editing.id
            ? {
                ...item,
                revisions: item.title===(title.trim() || "제목 없는 메모") && item.content===content.trim() && item.category===category ? item.revisions :
                  [{title:item.title,content:item.content,category:item.category,savedAt:new Date().toISOString()},...(item.revisions??[])].slice(0,5),
                title: title.trim() || "제목 없는 메모",
                content: content.trim(),
                category,
                updatedAt: new Date().toISOString(),
              }
            : item,
        ),
      );
    else
      setMemos((items) => [
        {
          id: Date.now(),
          title: title.trim() || "제목 없는 메모",
          content: content.trim(),
          category,
          pinned: false,
          deleted: false,
          completed: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        ...items,
      ]);
    closeEditor();
  };
  const visibleMemos = memos
    .filter((memo) => {
      if (filter === "trash") return memo.deleted;
      if (filter === "completed") return !memo.deleted && memo.completed;
      return !memo.deleted && !memo.completed;
    })
    .filter((memo) => filter !== "pinned" || memo.pinned)
    .filter((memo) =>
      `${memo.title} ${memo.content}`
        .toLowerCase()
        .includes(search.toLowerCase()),
    )
    .sort((a, b) => Number(b.pinned) - Number(a.pinned));

  return (
    <>
      <PageHeader
        title={filter === "trash" ? "휴지통" : filter === "completed" ? "완료 메모" : "메모"}
        action={!writing && (filter === "all" || filter === "pinned") ? "＋" : undefined}
        onAction={openNew}
      />
      <label className="memo-search">
        ⌕
        <input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="제목이나 내용 검색"
        />
      </label>
      <div className="filter-row">
        <button
          className={filter === "all" ? "selected" : ""}
          onClick={() => setFilter("all")}
        >
          전체
        </button>
        <button
          className={filter === "pinned" ? "selected" : ""}
          onClick={() => setFilter("pinned")}
        >
          ★ 중요
        </button>
        <button
          className={filter === "completed" ? "selected" : ""}
          onClick={() => setFilter("completed")}
        >
          완료
        </button>
        <button
          className={filter === "trash" ? "selected" : ""}
          onClick={() => setFilter("trash")}
        >
          휴지통
        </button>
      </div>
      {writing && (
        <section className="memo-editor">
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="제목"
            autoFocus
          />
          <textarea
            value={content}
            onChange={(event) => setContent(event.target.value)}
            placeholder="내용을 입력하세요"
            rows={5}
          />
          {!!editing?.revisions?.length && <details className="note-links"><summary>수정 이력 · 최근 {editing.revisions.length}건</summary>
            <div>{editing.revisions.map((r,i)=><button type="button" key={i} onClick={()=>{
              if ((title!==editing.title || content!==editing.content || category!==editing.category) && !window.confirm("편집 중인 내용을 이전 내용으로 바꿀까요?")) return;
              setTitle(r.title);setContent(r.content);setCategory(r.category);
            }}>{displayMemoTime(r.savedAt)} 변경 전 · {r.title} · {r.content.slice(0,55)}</button>)}</div>
            <small>이전 내용을 선택한 뒤 저장하면 반영됩니다. 이력은 전체 백업에 포함됩니다.</small>
          </details>}
          <div className="editor-actions">
            <select
              value={category}
              onChange={(event) =>
                setCategory(event.target.value as Memo["category"])
              }
            >
              <option>개인</option>
              <option>아이디어</option>
              <option>생활</option>
            </select>
            <button className="cancel" onClick={closeEditor}>
              취소
            </button>
            <button onClick={saveMemo}>저장</button>
          </div>
        </section>
      )}
      <section className="card-list">
        {visibleMemos.map((memo) => (
          <article
            className={memo.completed ? "completed-entry" : ""}
            style={noteStripe(memo.color)}
            key={memo.id}
          >
            <div className="card-top">
              <span
                className={`tag ${memo.category === "아이디어" ? "idea" : "personal"}`}
              >
                {memo.category}
              </span>
              <small>
                {memo.pinned && "★ 중요 · "}
                {displayMemoTime(memo.updatedAt || memo.createdAt)}
              </small>
            </div>
            <h3>{memo.title}</h3>
            <p>{memo.content || "내용 없음"}</p>
            <ContactActions title={memo.title} text={memo.content} />
            {filter!=="trash" && <div className="note-tools">
              <ColorPicker color={memo.color} title={memo.title} change={color=>setMemos(rows=>rows.map(x=>x.id===memo.id?{...x,color}:x))}/>
              {!memo.completed && <button onClick={()=>setMemos(rows=>rows.map(x=>x.id===memo.id?{...x,todayDate:x.todayDate===localDateKey()?undefined:localDateKey()}:x))}>{memo.todayDate===localDateKey()?"오늘 해제":"오늘 보기"}</button>}
            </div>}
            <div className="memo-actions">
              {filter === "trash" ? (
                <>
                  <button
                    onClick={() =>
                      setMemos((items) =>
                        items.map((item) =>
                          item.id === memo.id
                            ? { ...item, deleted: false }
                            : item,
                        ),
                      )
                    }
                  >
                    복구
                  </button>
                  <button
                    className="danger"
                    onClick={() =>
                      setMemos((items) =>
                        items.filter((item) => item.id !== memo.id),
                      )
                    }
                  >
                    영구 삭제
                  </button>
                </>
              ) : (
                <>
                  <button
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText([memo.title, memo.content].filter(Boolean).join("\n"));
                        setCopiedId(memo.id);
                        window.setTimeout(() => setCopiedId(null), 1400);
                      } catch {
                        window.alert("복사하지 못했어요.");
                      }
                    }}
                  >
                    {copiedId === memo.id ? "복사됨" : "복사"}
                  </button>
                  <button
                    onClick={() =>
                      setMemos((items) =>
                        items.map((item) =>
                          item.id === memo.id
                            ? { ...item, pinned: !item.pinned }
                            : item,
                        ),
                      )
                    }
                  >
                    {memo.pinned ? "★ 고정 해제" : "☆ 중요"}
                  </button>
                  <button
                    className={memo.completed ? "complete-toggle active" : "complete-toggle"}
                    onClick={() =>
                      setMemos((items) =>
                        items.map((item) =>
                          item.id === memo.id
                            ? {
                                ...item,
                                completed: !item.completed,
                                completedAt: item.completed
                                  ? undefined
                                  : new Date().toISOString(),
                                updatedAt: new Date().toISOString(),
                              }
                            : item,
                        ),
                      )
                    }
                  >
                    {memo.completed ? "완료 해제" : "✓ 완료"}
                  </button>
                  <button onClick={() => openEdit(memo)}>수정</button>
                  <button
                    onClick={() =>
                      setMemos((items) =>
                        items.map((item) =>
                          item.id === memo.id
                            ? { ...item, deleted: true }
                            : item,
                        ),
                      )
                    }
                  >
                    삭제
                  </button>
                </>
              )}
            </div>
          </article>
        ))}
        {visibleMemos.length === 0 && (
          <div className="empty-memos">
            <strong>표시할 메모가 없어요</strong>
            <p>
              {search
                ? "다른 검색어를 입력해 보세요."
                : "새 메모를 작성해 보세요."}
            </p>
          </div>
        )}
      </section>
      {filter !== "trash" && filter !== "completed" && !writing && (
        <button className="floating-button" onClick={openNew}>
          ＋ 새 메모
        </button>
      )}
    </>
  );
}

function WorkView({
  items,
  setItems,
}: {
  items: WorkItem[];
  setItems: React.Dispatch<React.SetStateAction<WorkItem[]>>;
}) {
  const [filter, setFilter] = useState<"work" | "life" | "trash">("work");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [search, setSearch] = useState("");
  const [colorFilter,setColorFilter] = useState<NoteColor|"all"|"none">("all");
  const [picked,setPicked] = useState<number[]|null>(null);
  const [batchNotice,setBatchNotice] = useState("");
  const [menuLayout, setMenuLayout] = useState({above:false,height:260});
  const [menuId, setMenuId] = useState<number | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [quickDrafts, setQuickDrafts] = useState({ work: "", life: "" });
  const [undoMove, setUndoMove] = useState<{
    id: number;
    from: "work" | "life";
    project: string;
  } | null>(null);
  const workList=useRef<HTMLElement>(null);
  const skipInitialTabSave = useRef(true);
  const workPreferencesLoaded = useRef(false);
  const quickInputRef = useRef<HTMLInputElement | null>(null);
  const editInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (editingId === null) return;
    const input = editInputRef.current;
    input?.focus({preventScroll:true});
    input?.scrollIntoView({block:"nearest"});
  }, [editingId]);
  const isLifeItem = (item: WorkItem) => item.project === "생활";
  const activeLabel = filter === "trash" ? "휴지통" : filter === "life" ? "생활 메모" : "업무 메모";
  const categoryItems = items.filter((item) => {
    if (filter === "trash") return item.archived;
    if (item.archived) return false;
    return filter === "life" ? isLifeItem(item) : !isLifeItem(item);
  });
  const searchedItems = categoryItems.filter(item=>filter==="trash" || colorFilter==="all" || (colorFilter==="none" ? !item.color : item.color===colorFilter)).filter((item) =>
    [item.title,item.details].some(value=>value?.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())),
  );
  const orderedItems = filter === "trash"
    ? searchedItems
    : [
        ...searchedItems.filter((item) => item.pinned && !item.completed),
        ...searchedItems.filter((item) => !item.pinned && !item.completed),
        ...searchedItems.filter((item) => item.pinned && item.completed),
        ...searchedItems.filter((item) => !item.pinned && item.completed),
      ];
  const searching = Boolean(search.trim());
  const visibleItems = filter === "trash" || showCompleted || searching
    ? orderedItems
    : orderedItems.filter((item) => !item.completed);
  const moved = undoMove && items.find((item) => item.id === undoMove.id && !item.archived);
  const selectedIds = new Set(picked);
  const chosen = visibleItems.filter(x=>selectedIds.has(x.id));
  const batch = (kind:"move"|"complete"|"trash")=>{
    if(!chosen.length || filter==="trash" || editingId!==null) return;
    const destination = filter==="life" ? "업무" : "생활";
    const affected = chosen.filter(x=>kind!=="complete" || !x.completed);
    if(!affected.length) return;
    const ids=new Set(affected.map(x=>x.id));
    const action=kind==="move"?destination+" 메모로 이동":kind==="complete"?"완료 처리":"휴지통으로 이동";
    const preview=affected.slice(0,3).map(x=>"• "+x.title.slice(0,42)).join("\n");
    if(!window.confirm(activeLabel+" "+affected.length+"개를 "+action+"할까요?\n\n"+preview+
      (affected.length>3?"\n외 "+(affected.length-3)+"개":"")+(kind==="trash"?"\n휴지통에서 복구할 수 있어요.":""))) return;
    const now=new Date().toISOString();
    setItems(rows=>rows.map(x=>!ids.has(x.id)||x.archived?x:{
      ...x,updatedAt:now,...(kind==="move"?{project:destination}:kind==="trash"?{archived:true}:{completed:true,completedAt:now})
    }));
    setUndoMove(null);setPicked(null);
    setBatchNotice(affected.length+"개 · "+action);
  };
  const completedCount = searchedItems.filter((item) => item.completed).length;
  const visibleItemsRef = useRef<WorkItem[]>(visibleItems);
  useEffect(() => { visibleItemsRef.current = visibleItems; }, [visibleItems]);

  useEffect(() => {
    if (workPreferencesLoaded.current) return;
    const timer = window.setTimeout(() => {
      try {
        if (localStorage.getItem("my-assistant-last-work-tab") === "life") {
          setFilter("life");
        }
        const saved = JSON.parse(
          readDraft("my-assistant-work-drafts") || "{}",
        ) as Partial<typeof quickDrafts>;
        setQuickDrafts({ work: saved.work || "", life: saved.life || "" });
        const editDraft = JSON.parse(
          readDraft("my-assistant-work-edit-draft") || "null",
        ) as { id?: number; title?: string } | null;
        const draftItem = items.find((item) => item.id === editDraft?.id && !item.archived);
        if (draftItem && editDraft?.id && typeof editDraft.title === "string") {
          setFilter(draftItem.project === "생활" ? "life" : "work");
          if (draftItem.completed) setShowCompleted(true);
          setEditingId(editDraft.id);
          setEditTitle(editDraft.title || "");
        }
      } catch {
        // 손상된 임시 저장은 실제 메모 데이터에 영향을 주지 않는다.
      }
      workPreferencesLoaded.current = true;
    }, 0);
    return () => window.clearTimeout(timer);
  }, [items]);

  useEffect(() => {
    if (!workPreferencesLoaded.current) return;
    saveDraft("my-assistant-work-drafts", JSON.stringify(quickDrafts));
  }, [quickDrafts]);

  useEffect(() => {
    if (skipInitialTabSave.current) {
      skipInitialTabSave.current = false;
      return;
    }
    if (filter !== "trash") {
      localStorage.setItem("my-assistant-last-work-tab", filter);
    }
  }, [filter]);

  useEffect(() => {
    if (editingId === null) return;
    saveDraft(
      "my-assistant-work-edit-draft",
      JSON.stringify({ id: editingId, title: editTitle }),
    );
  }, [editingId, editTitle]);

  useEffect(() => {
    if (menuId === null) return;
    const closeMenu = (event: PointerEvent) => {
      if (!(event.target as HTMLElement).closest(".work-row-menu")) setMenuId(null);
    };
    document.addEventListener("pointerdown", closeMenu);
    return () => document.removeEventListener("pointerdown", closeMenu);
  }, [menuId]);

  const currentDraft = filter === "life" ? quickDrafts.life : quickDrafts.work;
  const setCurrentDraft = (value: string) =>
    setQuickDrafts((current) => ({
      ...current,
      [filter === "life" ? "life" : "work"]: value,
    }));
  const addItem = () => {
    if (filter === "trash" || !currentDraft.trim()) return;
    const now = new Date().toISOString();
    setItems((current) => [
      {
        id: Date.now(),
        title: currentDraft.trim(),
        details: "",
        project: filter === "life" ? "생활" : "업무",
        completed: false,
        archived: false,
        createdAt: now,
        updatedAt: now,
      },
      ...current,
    ]);
    setCurrentDraft("");
    setColorFilter("all");setSearch("");setBatchNotice("");
  };
  const openEditItem = (item: WorkItem) => {
    if (editingId !== null && !window.confirm("편집 중인 메모의 변경 내용을 버리고 다른 메모를 열까요?")) return;
    setEditingId(item.id);
    setEditTitle(item.title);
    setMenuId(null);
  };
  const saveEdit = () => {
    if (!editTitle.trim() || editingId === null) return;
    setItems((current) =>
      current.map((item) =>
        item.id === editingId
          ? item.title === editTitle.trim() ? item : {
              ...item,
              title: editTitle.trim(),
              revisions: [{ title: item.title, savedAt: new Date().toISOString() },
                ...(Array.isArray(item.revisions) ? item.revisions : [])].slice(0, 5),
              updatedAt: new Date().toISOString(),
            }
          : item,
      ),
    );
    setEditingId(null);
    setEditTitle("");
    saveDraft("my-assistant-work-edit-draft",null);
  };
  const cancelEdit = () => {
    setEditingId(null);
    setEditTitle("");
    saveDraft("my-assistant-work-edit-draft",null);
  };
  const trashItem = (id: number) => {
    if (
      window.confirm(
        `이 ${activeLabel}를 휴지통으로 옮길까요? 휴지통에서 복구할 수 있어요.`,
      )
    )
      setItems((current) =>
        current.map((item) =>
          item.id === id ? { ...item, archived: true } : item,
        ),
      );
  };
  const permanentlyDelete = (id: number) => {
    if (
      window.confirm(
        "이 메모를 영구 삭제할까요? 이 작업은 되돌릴 수 없습니다.",
      )
    )
      setItems((current) => current.filter((item) => item.id !== id));
  };
  const copyItem = async (item: WorkItem) => {
    try {
      await navigator.clipboard.writeText(item.title);
      setCopiedId(item.id);
      window.setTimeout(() => setCopiedId(null), 1400);
    } catch {
      window.alert("복사하지 못했어요. 브라우저의 클립보드 권한을 확인해 주세요.");
    }
    setMenuId(null);
  };
  const moveToOtherTab = (item: WorkItem) => {
    const from = isLifeItem(item) ? "life" : "work";
    const route = from === "life" ? "생활 메모 → 업무 메모" : "업무 메모 → 생활 메모";
    setMenuId(null);
    if (!window.confirm(`${route}\n\n“${item.title}”\n\n이 메모를 옮길까요? 고정과 완료 상태는 유지됩니다.`)) return;
    setItems((current) =>
      current.map((work) =>
        work.id === item.id
          ? {
              ...work,
              project: from === "life" ? "업무" : "생활",
              updatedAt: new Date().toISOString(),
            }
          : work,
      ),
    );
    setUndoMove({ id: item.id, from, project: item.project });
  };
  const undoLastMove = () => {
    if (!undoMove) return;
    setItems((current) =>
      current.map((item) =>
        item.id === undoMove.id
          ? { ...item, project: undoMove.project, updatedAt: new Date().toISOString() }
          : item,
      ),
    );
    setUndoMove(null);
  };
  const shortTime = (value: string) => {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return value;
    const today = new Date();
    if (parsed.toDateString() === today.toDateString()) {
      return parsed.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
    }
    return parsed.toLocaleDateString("ko-KR", { month: "numeric", day: "numeric" });
  };
  useEffect(() => {
    const list = workList.current;
    const pane = list?.closest<HTMLElement>(".view-content");
    if (!list || !pane || filter==="trash" || picked || editingId!==null) return;
    let cancel: (()=>void)|undefined;
    const start=(event:PointerEvent)=>{
      if(cancel || event.button!==0 || !event.isPrimary || !(event.target instanceof Element))return;
      const row=event.target.closest(".drag-handle")?.closest<HTMLElement>(".work-line");
      if(!row || row.parentElement!==list)return;
      const rows=Array.from(list.querySelectorAll<HTMLElement>(":scope > .work-line"));
      const index=rows.indexOf(row);
      const data=visibleItemsRef.current;
      const from=data[index];
      if(!from || rows.length!==data.length)return;
      event.preventDefault();
      setMenuId(null);
      const group=data.map((x,i)=>({x,el:rows[i]})).filter(({x})=>!!x.pinned===!!from.pinned && !!x.completed===!!from.completed);
      if(group.length<2)return;
      const src=group.findIndex(({el})=>el===row);
      const id=event.pointerId;
      const bounds=pane.getBoundingClientRect();
      const scroll=pane.scrollTop;
      const top=list.getBoundingClientRect().top;
      const boxes=group.map(({el})=>el.getBoundingClientRect());
      const gap=parseFloat(getComputedStyle(list).rowGap)||0;
      const stride=boxes[src].height+gap;
      let dest=src, y=event.clientY, frame=0, active=false;
      const initial=y;
      const targetTop=(n:number)=>n<=src?boxes[n].top:boxes[n].bottom-boxes[src].height;
      const paint=()=>{
        const dy=y-initial+pane.scrollTop-scroll;
        const position=Math.max(boxes[0].top,Math.min(boxes[src].top+dy,targetTop(group.length-1)));
        row.style.transform="translate3d(0,"+(position-boxes[src].top)+"px,0) scale(1.018)";
        let next=dest;
        while(next<group.length-1 && position>(targetTop(next)+targetTop(next+1))/2+3)next++;
        while(next>0 && position<(targetTop(next)+targetTop(next-1))/2-3)next--;
        if(next===dest)return;
        for(let i=Math.min(dest,next);i<=Math.max(dest,next);i++){
          if(i===src)continue;
          const offset=i>src && i<=next?-stride:i<src && i>=next?stride:0;
          group[i].el.style.transform=offset?"translate3d(0,"+offset+"px,0)":"";
        }
        dest=next;
        list.style.setProperty("--slot-y",targetTop(dest)-top+"px");
      };
      const tick=()=>{
        frame=0;
        if(!active)return;
        const speed=Math.min(15,Math.max(0,(y-bounds.bottom+62)/4))-Math.min(15,Math.max(0,(bounds.top+62-y)/4));
        if(speed && (speed>0?boxes.at(-1)!.bottom+scroll-pane.scrollTop>bounds.bottom:boxes[0].top+scroll-pane.scrollTop<bounds.top)){
          pane.scrollTop+=speed;
          frame=requestAnimationFrame(tick);
        }
        paint();
      };
      const move=(e:PointerEvent)=>{
        if(e.pointerId!==id)return;
        y=e.clientY;
        if(!active){
          if(Math.abs(y-initial)<4)return;
          active=true;
          list.style.setProperty("--slot-y",boxes[src].top-top+"px");
          list.style.setProperty("--slot-height",boxes[src].height+"px");
          list.classList.add("sorting");
          row.classList.add("dragging");
        }
        if(!frame)frame=requestAnimationFrame(tick);
      };
      const finish=(commit:boolean)=>{
        if(!cancel)return;
        cancel=undefined;
        cancelAnimationFrame(frame);
        row.removeEventListener("lostpointercapture",end);
        window.removeEventListener("pointermove",move);
        window.removeEventListener("pointerup",end);
        window.removeEventListener("pointercancel",end);
        window.removeEventListener("blur",abort);
        window.removeEventListener("resize",abort);
        document.removeEventListener("visibilitychange",abort);
        if(row.hasPointerCapture(id))row.releasePointerCapture(id);
        if(!active)return;
        if(commit)paint();
        const offset=row.getBoundingClientRect().top-(commit?targetTop(dest):boxes[src].top)-scroll+pane.scrollTop;
        list.classList.remove("sorting");
        row.classList.remove("dragging");
        group.forEach(({el})=>{el.style.transform="";});
        if(!window.matchMedia("(prefers-reduced-motion: reduce)").matches)
          row.animate([{transform:"translateY("+offset+"px) scale(1.018)"},{transform:"none"}],{duration:160,easing:"ease-out"});
        if(!commit || src===dest)return;
        const ids=group.map(({x})=>x.id);
        const order=[...ids];
        order.splice(dest,0,...order.splice(src,1));
        const positions=new Map(ids.map((key,i)=>[key,i]));
        setItems(current=>{
          const lookup=new Map(current.map(x=>[x.id,x]));
          if(ids.some(key=>!lookup.has(key)))return current;
          return current.map(x=>{
            const slot=positions.get(x.id);
            return slot===undefined?x:lookup.get(order[slot])!;
          });
        });
      };
      const abort=()=>finish(false);
      const end=(e:PointerEvent)=>{
        if(e.pointerId!==id)return;
        if(e.type==="pointerup")y=e.clientY;
        finish(e.type==="pointerup" && e.clientY>=bounds.top && e.clientY<=bounds.bottom);
      };
      row.setPointerCapture(id);
      cancel=abort;
      row.addEventListener("lostpointercapture",end);
      window.addEventListener("pointermove",move);
      window.addEventListener("pointerup",end);
      window.addEventListener("pointercancel",end);
      window.addEventListener("blur",abort);
      window.addEventListener("resize",abort);
      document.addEventListener("visibilitychange",abort);
    };
    list.addEventListener("pointerdown",start);
    return ()=>{cancel?.();list.removeEventListener("pointerdown",start);};
  },[filter,search,colorFilter,picked,editingId,showCompleted,items,setItems]);


  return (
    <>
      <PageHeader
        title={filter === "trash" ? "메모 휴지통" : activeLabel}
        action={filter !== "trash" && !picked ? "＋" : undefined}
        onAction={() => quickInputRef.current?.focus()}
      />
      <div className="filter-row work-filters">
        <button
          className={filter === "work" ? "selected" : ""}
          onClick={() => {
            setFilter("work");
            setColorFilter("all");setPicked(null);setBatchNotice("");
            setMenuId(null);
          }}
        >
          업무 메모
        </button>
        <button
          className={filter === "life" ? "selected" : ""}
          onClick={() => {
            setFilter("life");
            setColorFilter("all");setPicked(null);setBatchNotice("");
            setMenuId(null);
          }}
        >
          생활 메모
        </button>
        <button
          className={filter === "trash" ? "selected" : ""}
          onClick={() => {
            setFilter("trash");
            setColorFilter("all");setPicked(null);setBatchNotice("");
            setMenuId(null);
          }}
        >
          휴지통
        </button>
      </div>
      {filter !== "trash" && !picked && (
        <section className="work-quick-entry">
          <input
            ref={quickInputRef}
            value={currentDraft}
            onChange={(event) => setCurrentDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) addItem();
            }}
            placeholder={`${activeLabel}를 한 줄로 입력하세요`}
          />
          <button type="button" onClick={addItem}>
            추가
          </button>
        </section>
      )}
      <div className="work-toolbar">
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          disabled={picked!==null}
          placeholder={`${activeLabel} 검색`}
          aria-label={`${activeLabel} 검색`}
        />
        {!searching && filter !== "trash" && completedCount > 0 && (
          <button type="button" disabled={picked!==null} onClick={() => setShowCompleted((value) => !value)}>
            완료 {completedCount}개 {showCompleted ? "접기" : "보기"}
          </button>
        )}
      </div>
      {filter!=="trash" && !picked && <div className="tool-strip">
        <select aria-label="메모 색상 필터" value={colorFilter} style={noteStripe(colorFilter==="all"||colorFilter==="none"?undefined:colorFilter)}
          onChange={e=>{setColorFilter(e.target.value as typeof colorFilter);setBatchNotice("");}}>
          <option value="all">모든 색상</option>
          {Object.entries(noteColors).map(([id,[name,ink]])=><option key={id} value={id} style={{color:ink}}>● {name}</option>)}
          <option value="none">색상 없음</option>
        </select>
        <span>{visibleItems.length}개</span>
        <button disabled={!visibleItems.length || editingId!==null} onClick={()=>{setPicked([]);setMenuId(null);setBatchNotice("");}}>다중 선택</button>
      </div>}
      {batchNotice && <div role="status" className="undo-toast">{batchNotice}<button onClick={()=>setBatchNotice("")}>닫기</button></div>}
      {picked && <section className="batch-bar">
        <div><strong>{chosen.length}개 선택</strong>
          <button onClick={()=>setPicked(chosen.length===visibleItems.length?[]:visibleItems.map(x=>x.id))}>{chosen.length===visibleItems.length?"선택 해제":"결과 전체 선택"}</button>
          <button onClick={()=>setPicked(null)}>취소</button></div>
        <div><button disabled={!chosen.length} onClick={()=>batch("move")}>{filter==="life"?"업무":"생활"}로 이동</button>
          <button disabled={!chosen.some(x=>!x.completed)} onClick={()=>batch("complete")}>완료 처리</button>
          <button disabled={!chosen.length} className="to-bin" onClick={()=>batch("trash")}>휴지통으로</button></div>
      </section>}
      {searching && !picked && <div className="undo-toast" role="status">
        {visibleItems.length}개 일치{filter !== "trash" && " · 완료 포함"}
        <button type="button" onClick={() => setSearch("")}>검색 지우기</button>
      </div>}
      {!picked && undoMove && moved && (
        <div className="undo-toast">
          <span role="status" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
            {undoMove.from === "work" ? "생활" : "업무"} 메모로 이동 · {Array.from(moved.title).slice(0, 24).join("")}{Array.from(moved.title).length > 24 && "…"}
            {moved.completed && " (완료)"}
          </span>
          <button type="button" style={{ flexShrink: 0 }} onClick={undoLastMove}>되돌리기</button>
          <button type="button" aria-label="이동 안내 닫기" onClick={() => setUndoMove(null)}>✕</button>
        </div>
      )}
      <section ref={workList} className="work-line-list">
        {visibleItems.map((item) =>
          picked ? (
            <label key={item.id} className="batch-item" style={noteStripe(item.color)}>
              <input type="checkbox" checked={selectedIds.has(item.id)} onChange={()=>setPicked(current=>current?.includes(item.id)?current.filter(id=>id!==item.id):[...(current??[]),item.id])}/>
              <span>{item.pinned?"📌 ":""}{item.title}{item.completed?" · 완료":""}</span>
            </label>
          ) : editingId === item.id ? (
            <article className="work-line editing" key={item.id}>
              <span className="drag-handle">⠿</span>
              <input
                ref={editInputRef}
                value={editTitle}
                onChange={(event) => setEditTitle(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) saveEdit();
                  if (event.key === "Escape") cancelEdit();
                }}
                autoFocus
              />
              <button onClick={saveEdit}>저장</button>
              <button
                className="cancel"
                onClick={cancelEdit}
              >
                취소
              </button>
              {Array.isArray(item.revisions) && item.revisions.length > 0 && (
                <details style={{ gridColumn: "1 / -1", minWidth: 0 }}>
                  <summary style={{ padding: 8 }}>수정 이력 · 최근 {item.revisions.length}건</summary>
                  <small>이전 내용을 누르면 입력란에 불러옵니다. 저장해야 반영됩니다. 이력은 전체 백업에 포함됩니다.</small>
                  {item.revisions.map((revision, index) => (
                    <button type="button" key={index}
                      style={{ display: "block", width: "100%", textAlign: "left", whiteSpace: "normal", overflowWrap: "anywhere", marginTop: 6 }}
                      onClick={() => {
                        if (editTitle !== item.title && !window.confirm("편집 중인 내용을 이전 내용으로 바꿀까요?")) return;
                        setEditTitle(revision.title);
                      }}>
                      {new Date(revision.savedAt).toLocaleString("ko-KR")} 변경 전 · {revision.title}
                    </button>
                  ))}
                </details>
              )}
            </article>
          ) : (
            <article
              style={noteStripe(item.color)}
              className={`work-line ${item.completed ? "completed" : ""} ${item.pinned ? "pinned" : ""} ${menuId === item.id ? "menu-open" : ""}`}
              key={item.id}
            >
              <span className="drag-handle" aria-hidden="true">
                ⠿
              </span>
              <input
                aria-label={`${item.title} 완료`}
                type="checkbox"
                disabled={filter === "trash"}
                checked={item.completed}
                onChange={() =>
                  setItems((current) =>
                    current.map((work) =>
                      work.id === item.id
                        ? {
                            ...work,
                            completed: !work.completed,
                            completedAt: !work.completed
                              ? new Date().toISOString()
                              : undefined,
                            updatedAt: new Date().toISOString(),
                          }
                        : work,
                    ),
                  )
                }
              />
              <button
                className="work-line-title"
                disabled={filter === "trash"}
                onClick={() => openEditItem(item)}
              >
                <span>{item.pinned ? "📌 " : ""}{item.title}</span>
                <small>{item.todayDate===localDateKey() && !item.completed && "☀ 오늘 · "}{item.color && noteColors[item.color]?.[0] + " · "}{shortTime(item.updatedAt || item.createdAt)}</small>
              </button>
              {filter !== "trash" ? (
                <div className="work-row-menu">
                  <button
                    aria-label={`${item.title} 추가 메뉴`}
                    aria-expanded={menuId === item.id}
                    onClick={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect();
                      const pane = event.currentTarget.closest(".view-content")?.getBoundingClientRect();
                      const below = (pane?.bottom ?? window.innerHeight) - rect.bottom - 8;
                      const above = rect.top - (pane?.top ?? 0) - 8;
                      const openAbove = below < 260 && above > below;
                      setMenuLayout({above:openAbove,height:Math.max(48, Math.min(265,openAbove ? above : below))});
                      setMenuId((current) => current === item.id ? null : item.id);
                    }}
                  >
                    ⋮
                  </button>
                  {menuId === item.id && (
                    <div className="work-menu-popover" style={{maxHeight:menuLayout.height,overflowY:"auto",...(menuLayout.above ? { top: "auto", bottom: "100%" } : {top:"100%"})}}>
                      <ColorPicker title={item.title} color={item.color} change={color=>{setItems(rows=>rows.map(x=>x.id===item.id?{...x,color}:x));setMenuId(null);}}/>
                      {!item.completed && <button onClick={()=>{setItems(rows=>rows.map(x=>x.id===item.id?{...x,todayDate:x.todayDate===localDateKey()?undefined:localDateKey()}:x));setMenuId(null);}}>{item.todayDate===localDateKey()?"오늘 해제":"오늘 보기"}</button>}
                      <button onClick={() => copyItem(item)}>복사</button>
                      <button onClick={() => {
                        setItems((current) => current.map((work) => work.id === item.id ? { ...work, pinned: !work.pinned } : work));
                        setMenuId(null);
                      }}>{item.pinned ? "고정 해제" : "상단 고정"}</button>
                      <button onClick={() => moveToOtherTab(item)}>{isLifeItem(item) ? "업무로 이동" : "생활로 이동"}</button>
                      <button className="danger" onClick={() => { setMenuId(null); trashItem(item.id); }}>휴지통으로</button>
                    </div>
                  )}
                  {copiedId === item.id && <span className="copy-status">복사됨</span>}
                </div>
              ) : (
                <div className="line-actions">
                  <button
                    onClick={() =>
                      setItems((current) =>
                        current.map((work) =>
                          work.id === item.id
                            ? { ...work, archived: false }
                            : work,
                        ),
                      )
                    }
                  >
                    복구
                  </button>
                  <button
                    className="danger"
                    onClick={() => permanentlyDelete(item.id)}
                  >
                    영구 삭제
                  </button>
                </div>
              )}
              {filter!=="trash" && <div className="work-links"><ContactActions title={item.title} text={item.details}/></div>}
              {filter === "trash" && (
                <span className={`work-kind ${isLifeItem(item) ? "life" : ""}`}>
                  {isLifeItem(item) ? "생활" : "업무"}
                </span>
              )}
            </article>
          ),
        )}
        {visibleItems.length === 0 && (
          <div className="empty-memos">
            <strong>
              {searching || colorFilter!=="all" ? "검색 결과가 없어요" : filter === "trash"
                ? "휴지통이 비어 있어요"
                : `${activeLabel}가 없어요`}
            </strong>
            <p>
              {searching || colorFilter!=="all" ? "검색어나 색상 필터를 바꿔 보세요." : filter === "trash"
                ? "삭제한 업무·생활 메모가 여기 표시됩니다."
                : "위 입력칸에 한 줄씩 바로 추가해 보세요."}
            </p>
          </div>
        )}
      </section>
    </>
  );
}

const CLOUD_CALENDAR_KEY = "my-assistant-google-calendar";
function useAssistantCalendar() {
  const [connection, setConnection] = useState<CalendarConnection | null>(null);
  const [persistentEnabled, setPersistentEnabled] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [preferred, setPreferred] = useState(() => typeof window !== "undefined" && Boolean(window.localStorage.getItem(CLOUD_CALENDAR_KEY)));
  const [connecting, setConnecting] = useState(false);
  const [status, setStatus] = useState("");
  const [month, setMonth] = useState(() => localDateKey().slice(0, 7));
  const [generation, refresh] = useState(0);
  const [remote, setRemote] = useState<CalendarEvent[]>([]);
  const [completing, setCompleting] = useState<string | null>(null);
  const completingRef = useRef(false);
  const ids = useRef(new Map<string, number>());
  const connectingRef = useRef(false);
  const chooseAccountRef = useRef(false);
  const googleClientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  const fetchMonth = useCallback((date: Date) => setMonth(localDateKey(date).slice(0, 7)), []);
  const reload = useCallback(() => refresh(value => value + 1), []);
  const expire = useCallback(() => {
    setConnection(null);
    setRemote([]);
    setStatus("Google 연결이 만료됐어요. 다시 연결해 주세요.");
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const url = new URL(window.location.href);
    const result = url.searchParams.get("calendar-connect");
    if (result) {
      url.searchParams.delete("calendar-connect");
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    }
    const check = () => void calendarWorkerIsSafe().then(safe => {
      if (!safe || controller.signal.aborted) return null;
      return findCalendarSession(controller.signal);
    }).then(session => {
      if (!session || controller.signal.aborted) return;
      setPersistentEnabled(session.enabled);
      if (session.calendarId) {
        window.localStorage.setItem(CLOUD_CALENDAR_KEY, session.calendarId);
        setPreferred(true);
        setConnection({ kind: "persistent", id: session.calendarId });
        if (result === "connected") setStatus("Google 연결을 저장했어요. 다음에 앱을 열 때 자동으로 연결돼요.");
      } else if (result === "account") {
        setStatus("이 기기에 연결했던 캘린더를 찾지 못했어요. 같은 Google 계정을 선택해 주세요.");
      } else if (result) {
        setStatus("Google 연결을 완료하지 못했어요. 권한을 확인하고 다시 연결해 주세요.");
      }
    }).catch(() => {
      if (!controller.signal.aborted && result) setStatus("저장된 Google 연결을 확인하지 못했어요.");
    }).finally(() => {
      if (!controller.signal.aborted) setCheckingSession(false);
    });
    const onControllerChange = () => check();
    check();
    if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
    return () => {
      controller.abort();
      if ("serviceWorker" in navigator) navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
    };
  }, []);
  const connect = async () => {
    if (connectingRef.current || checkingSession) return;
    if (persistentEnabled) {
      connectingRef.current = true;
      setConnecting(true);
      try {
        const saved = window.localStorage.getItem(CLOUD_CALENDAR_KEY) || undefined;
        window.location.assign(await startCalendarSession(saved));
      } catch {
        connectingRef.current = false;
        setConnecting(false);
        setStatus("Google 연결을 시작하지 못했어요. 잠시 후 다시 시도해 주세요.");
      }
      return;
    }
    if (!googleClientId) {
      setStatus("이 배포본에 Google 앱 인증값을 먼저 설정해야 해요.");
      return;
    }
    connectingRef.current = true;
    setConnecting(true);
    setStatus("");
    const finish = () => { connectingRef.current = false; setConnecting(false); };
    try {
      await loadGoogleIdentity();
      const client = window.google?.accounts.oauth2.initTokenClient({
        client_id: googleClientId,
        scope: CALENDAR_SCOPE,
        include_granted_scopes: false,
        error_callback: () => { finish(); setStatus("Google 연결창을 완료하지 못했어요."); },
        callback: (response) => {
          if (!response.access_token) {
            finish();
            setStatus("Google 연결을 완료하지 못했어요.");
            return;
          }
          const token = response.access_token;
          const expectedId = window.localStorage.getItem(CLOUD_CALENDAR_KEY) || undefined;
          void getOrCreateCalendar(token, expectedId).then(id => {
            window.localStorage.setItem(CLOUD_CALENDAR_KEY, id);
            setPreferred(true);
            setConnection({ kind: "temporary", token, id });
            setStatus("‘나의 비서’ 전용 캘린더에 연결됐어요.");
          }).catch(error => {
            if (error instanceof CalendarError && error.status === 404) chooseAccountRef.current = true;
            setStatus(error instanceof CalendarError && error.status === 404
              ? "이 기기에 연결한 기존 캘린더를 찾을 수 없어요. 원래 사용한 Google 계정인지 확인해 주세요."
              : error instanceof CalendarError && error.status === 409
                ? "같은 전용 캘린더가 두 개 이상 있어 연결하지 않았어요."
                : "전용 캘린더에 연결하지 못했어요. Google 권한을 확인해 주세요.");
          }).finally(finish);
        },
      });
      if (!client) throw new Error("Google sign-in unavailable");
      const linkedBefore = Boolean(window.localStorage.getItem(CLOUD_CALENDAR_KEY));
      client.requestAccessToken({ prompt: linkedBefore && !chooseAccountRef.current ? "" : "select_account" });
    } catch {
      finish();
      setStatus("Google 연결 화면을 불러오지 못했어요.");
    }
  };
  useEffect(() => {
    if (!connection) return;
    const controller = new AbortController();
    const months = [...new Set([localDateKey().slice(0, 7), month])];
    void Promise.all(months.map(key => listConnectedCalendar(connection, key, controller.signal)))
      .then(results => {
        if (controller.signal.aborted) return;
        const unique = new Map(results.flat().map(item => [item.id, item]));
        const events: CalendarEvent[] = [];
        for (const item of unique.values()) {
          const start = item.start && formatGoogleDate(item.start);
          if (!start) continue;
          let number = ids.current.get(item.id);
          if (number === undefined) {
            number = -ids.current.size - 1;
            ids.current.set(item.id, number);
          }
          const completedAt = calendarCompletedAt(item);
          events.push({
            ...start, id: number, completedAt, completed: Boolean(completedAt), title: item.summary || "(제목 없음)", content: item.description || "",
            repeatYearly: false, calendarType: "solar", googleEventId: item.id,
            googleEventUrl: item.htmlLink, remote: item,
            reminder1Day: Boolean(item.reminders?.overrides?.some(r => r.method === "popup" && r.minutes === 1440)),
            reminder3Days: Boolean(item.reminders?.overrides?.some(r => r.method === "popup" && r.minutes === 4320)),
          });
        }
        setRemote(events);
      }).catch(error => {
        if (controller.signal.aborted) return;
        if (error instanceof CalendarError && error.status === 401) expire();
        else setStatus("Google 일정을 읽지 못했어요. 다시 불러오기를 눌러 주세요.");
      });
    return () => controller.abort();
  }, [connection, expire, month, generation]);
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible") reload(); };
    window.addEventListener("focus", reload);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", reload);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [reload]);
  const report = (error: unknown) => {
    if (error instanceof CalendarError && error.status === 401) expire();
    else if (error instanceof CalendarError && error.status === 412) {
      reload();
      setStatus("Google에서 먼저 수정된 일정이에요. 새 내용을 확인한 뒤 다시 수정해 주세요.");
    } else setStatus("Google 저장을 확인하지 못했어요. 같은 화면에서 다시 시도할 수 있어요.");
  };
  const markCompletion = async (event: CalendarEvent) => {
    if (!connection || !event.remote || completingRef.current) return;
    completingRef.current = true;
    setCompleting(event.remote.id);
    try {
      const updated = await setConnectedCalendarCompletion(connection, event.remote, !event.completed);
      const completedAt = calendarCompletedAt(updated);
      if (Boolean(completedAt) === Boolean(event.completed)) throw new Error("Completion change not confirmed");
      setRemote(current => current.map(item => item.remote?.id === updated.id
        ? { ...item, remote: updated, completedAt, completed: Boolean(completedAt) }
        : item));
      setStatus(completedAt ? "일정은 그대로 두고 완료로 표시했어요." : "완료 표시를 해제했어요.");
    } catch (error) { report(error); }
    finally {
      reload();
      completingRef.current = false;
      setCompleting(null);
    }
  };
  const disconnect = async () => {
    if (connectingRef.current) return;
    connectingRef.current = true;
    setConnecting(true);
    try {
      if (connection?.kind === "persistent") await endCalendarSession();
      setConnection(null);
      setRemote([]);
      setStatus("이 브라우저의 Google 연결을 해제했어요. 새 Google 일정은 다시 연결 후 저장할 수 있어요.");
    } catch {
      setStatus("Google 연결 해제를 확인하지 못했어요. 다시 시도해 주세요.");
    } finally { connectingRef.current = false; setConnecting(false); }
  };
  return { connection, preferred, connecting, checkingSession, status, setStatus, connect, disconnect, reload, report, remote, fetchMonth, completing, markCompletion };
}

type CalendarDraft = { title: string; date: string; time: string; content: string };

function CalendarView({
  events,
  setEvents,
  openVoice,
  google,
  voiceDraft,
  clearVoiceDraft,
}: {
  events: CalendarEvent[];
  setEvents: React.Dispatch<React.SetStateAction<CalendarEvent[]>>;
  openVoice: () => void;
  google: ReturnType<typeof useAssistantCalendar>;
  voiceDraft: CalendarDraft | null;
  clearVoiceDraft: () => void;
}) {
  const [selectedDate, setSelectedDate] = useState(voiceDraft?.date ?? localDateKey());
  const [visibleMonth, setVisibleMonth] = useState(() => {
    const now = voiceDraft ? new Date(voiceDraft.date + "T12:00:00") : new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [trash, setTrash] = useState(false);
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [writing, setWriting] = useState(Boolean(voiceDraft));
  const [editingId, setEditingId] = useState<number | null>(null);
  const [title, setTitle] = useState(voiceDraft?.title ?? "");
  const [date, setDate] = useState(selectedDate);
  const [time, setTime] = useState(voiceDraft?.time ?? "09:00");
  const [allDay, setAllDay] = useState(false);
  const [content, setContent] = useState(voiceDraft?.content ?? "");
  const [repeatYearly, setRepeatYearly] = useState(false);
  const [calendarType, setCalendarType] = useState<"solar" | "lunar">("solar");
  const [reminder3Days, setReminder3Days] = useState(true);
  const [reminder1Day, setReminder1Day] = useState(true);
  const [saving, setSaving] = useState(false);
  const saveGuard = useRef(false);
  const insertIdRef = useRef<string | undefined>(undefined);
  const syncGuard = useRef(false);
  const editBaseRef = useRef<GoogleEvent | undefined>(undefined);
  const [syncingId, setSyncingId] = useState<number | null>(null);
  const monthSwipeStart = useRef<{
    x: number;
    y: number;
    pointerId: number;
  } | null>(null);
  const lastMonthSwipeAt = useRef(0);
  const { fetchMonth } = google;
  useEffect(() => { fetchMonth(visibleMonth); }, [fetchMonth, visibleMonth]);
  const year = visibleMonth.getFullYear();
  const month = visibleMonth.getMonth();
  const startDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cellCount = Math.ceil((startDay + daysInMonth) / 7) * 7;
  const visibleEvents = onlyOpen && !trash ? events.filter(event => !event.completed) : events;
  const selectedEvents = visibleEvents
    .filter((event) =>
      trash
        ? event.deleted
        : calendarEventIsVisible(event) && eventOccursOn(event, selectedDate),
    )
    .sort(
      (a, b) =>
        Number(Boolean(a.completed)) - Number(Boolean(b.completed)) ||
        Number(Boolean(b.allDay)) - Number(Boolean(a.allDay)) ||
        a.time.localeCompare(b.time),
    );
  const monthEvents = visibleEvents.filter(event => {
    if (!calendarEventIsVisible(event)) return false;
    const occurrence = event.repeatYearly ? occurrenceInYear(event, year) : event.date;
    return occurrence?.startsWith(`${year}-${String(month + 1).padStart(2, "0")}`);
  }).sort((a, b) => (a.repeatYearly ? occurrenceInYear(a, year) ?? "" : a.date).localeCompare(b.repeatYearly ? occurrenceInYear(b, year) ?? "" : b.date) || a.time.localeCompare(b.time));
  const openNewEvent = () => {
    setEditingId(null);
    insertIdRef.current = undefined;
    editBaseRef.current = undefined;
    setTitle("");
    setDate(selectedDate);
    setTime("09:00");
    setAllDay(false);
    setContent("");
    setRepeatYearly(false);
    setCalendarType("solar");
    setReminder3Days(true);
    setReminder1Day(true);
    setWriting(true);
  };
  const openEditEvent = (event: CalendarEvent) => {
    setEditingId(event.id);
    editBaseRef.current = event.remote;
    setTitle(event.title);
    setDate(event.date);
    setTime(event.time || "09:00");
    setAllDay(Boolean(event.allDay));
    setContent(event.content ?? "");
    setRepeatYearly(Boolean(event.repeatYearly));
    setCalendarType(event.calendarType ?? "solar");
    setReminder3Days(Boolean(event.reminder3Days));
    setReminder1Day(Boolean(event.reminder1Day));
    setWriting(true);
  };
  const setPeriod = (period: "am" | "pm") => {
    const [hour, minute] = time.split(":").map(Number);
    const nextHour = period === "am" ? hour % 12 : (hour % 12) + 12;
    setTime(
      `${String(nextHour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
    );
  };
  const saveEvent = async () => {
    if (!title.trim() || !date || (!allDay && !time) || saveGuard.current || google.checkingSession) return;
    saveGuard.current = true;
    setSaving(true);
    try {
      const savedEvent = {
        title: title.trim(), date, time, allDay, content: content.trim(),
        repeatYearly, calendarType, reminder3Days, reminder1Day,
      };
      const useGoogle = editingId !== null ? Boolean(editBaseRef.current) : google.preferred && !(repeatYearly && calendarType === "lunar");
      if (useGoogle) {
        if (!google.connection) {
          google.setStatus("계속하려면 Google을 다시 연결해 주세요. 작성 내용은 그대로예요.");
          return;
        }
        const connection = google.connection;
        const previous = editBaseRef.current;
        if (previous?.recurringEventId) return;
        if (!previous && !insertIdRef.current) insertIdRef.current = "a" + crypto.randomUUID().replaceAll("-", "");
        try {
          await writeConnectedCalendarEvent(connection, savedEvent, { previous, repeatYearly, insertId: previous ? undefined : insertIdRef.current });
        } catch (error) {
          if (!previous && insertIdRef.current && error instanceof CalendarError && error.status === 409) {
            const found = await readConnectedCalendarEvent(connection, insertIdRef.current);
            const start = found.start && formatGoogleDate(found.start);
            if (found.summary !== savedEvent.title || (found.description || "") !== savedEvent.content ||
                start?.date !== savedEvent.date || start?.allDay !== savedEvent.allDay ||
                (!savedEvent.allDay && start?.time !== savedEvent.time)) throw new CalendarError(412);
          } else throw error;
        }
        google.setStatus("전용 Google 캘린더에 저장했어요.");
        google.reload();
      } else if (editingId !== null) {
        setEvents(current => current.map(event => event.id === editingId ? { ...event, ...savedEvent } : event));
      } else {
        setEvents(current => [...current, { id: Date.now(), ...savedEvent, deleted: false, completed: false }]);
        if (google.preferred && repeatYearly && calendarType === "lunar")
          google.setStatus("음력 반복은 기존 방식대로 이 기기에 저장했어요.");
      }
    const displayDate =
      repeatYearly && calendarType === "lunar"
        ? lunarToSolar(
            year,
            Number(date.slice(5, 7)),
            Number(date.slice(8, 10)),
          )
        : date;
    if (displayDate) {
      setSelectedDate(displayDate);
      const savedDate = new Date(`${displayDate}T12:00:00`);
      setVisibleMonth(
        new Date(savedDate.getFullYear(), savedDate.getMonth(), 1),
      );
    }
    setWriting(false);
    setEditingId(null);
    clearVoiceDraft();
    } catch (error) { google.report(error); }
    finally { saveGuard.current = false; setSaving(false); }
  };
  const syncEventToGoogle = async (event: CalendarEvent) => {
    if (!google.connection || syncGuard.current || event.googleEventId ||
        (event.repeatYearly && event.calendarType === "lunar")) return;
    syncGuard.current = true;
    setSyncingId(event.id);
    const connection = google.connection;
    const safeId = "b" + event.id.toString(16);
    try {
      let created: GoogleEvent;
      try {
        created = await writeConnectedCalendarEvent(connection, event, { repeatYearly: event.repeatYearly, insertId: safeId });
      } catch (error) {
        if (!(error instanceof CalendarError) || error.status !== 409) throw error;
        created = await readConnectedCalendarEvent(connection, safeId);
        const start = created.start && formatGoogleDate(created.start);
        if (created.summary !== event.title || (created.description || "") !== event.content ||
            start?.date !== event.date || start?.allDay !== Boolean(event.allDay) ||
            (!event.allDay && start?.time !== event.time)) throw new CalendarError(412);
      }
      setEvents(current => current.map(item => item.id === event.id ? {
        ...item, googleEventId: created.id, googleEventUrl: created.htmlLink, assistantCalendarId: connection.id,
      } : item));
      google.reload();
      google.setStatus("이 일정만 전용 Google 캘린더로 보냈어요. 기기 원본은 보관돼요.");
    } catch (error) { google.report(error); }
    finally { syncGuard.current = false; setSyncingId(null); }
  };
  const moveToTrash = (id: number) => {
    if (
      window.confirm(
        "이 일정을 휴지통으로 이동할까요? 휴지통에서 복구할 수 있습니다.",
      )
    )
      setEvents((current) =>
        current.map((event) =>
          event.id === id ? { ...event, deleted: true } : event,
        ),
      );
  };
  const changeMonth = (amount: number) =>
    setVisibleMonth(
      (current) =>
        new Date(current.getFullYear(), current.getMonth() + amount, 1),
    );
  const startMonthSwipe = (event: React.PointerEvent<HTMLElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    monthSwipeStart.current = {
      x: event.clientX,
      y: event.clientY,
      pointerId: event.pointerId,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const finishMonthSwipe = (event: React.PointerEvent<HTMLElement>) => {
    const start = monthSwipeStart.current;
    monthSwipeStart.current = null;
    if (!start || start.pointerId !== event.pointerId) return;
    const horizontalDistance = event.clientX - start.x;
    const verticalDistance = event.clientY - start.y;
    if (
      Math.abs(horizontalDistance) < 48 ||
      Math.abs(horizontalDistance) <= Math.abs(verticalDistance) * 1.2
    )
      return;
    event.preventDefault();
    lastMonthSwipeAt.current = Date.now();
    changeMonth(horizontalDistance < 0 ? 1 : -1);
  };
  const cancelMonthSwipe = () => {
    monthSwipeStart.current = null;
  };
  const calendarClickWasSwipe = () =>
    Date.now() - lastMonthSwipeAt.current < 350;

  return (
    <>
      <PageHeader
        title={trash ? "일정 휴지통" : "일정"}
        action={trash ? undefined : "＋"}
      />
      <div className="filter-row">
        <button
          className={!trash ? "selected" : ""}
          onClick={() => setTrash(false)}
        >
          일정 보기
        </button>
        <button
          className={trash ? "selected" : ""}
          onClick={() => setTrash(true)}
        >
          휴지통
        </button>
        {!trash && <button className={onlyOpen ? "selected" : ""} aria-pressed={onlyOpen} onClick={() => setOnlyOpen(open => !open)}>미완료만</button>}
      </div>
      {!trash && (
        <section className="google-calendar-bar">
          <div>
            <span>G</span>
            <p>
              <strong>Google Calendar</strong>
              <small>
                {google.connection
                  ? "연결됨 · 새 일정은 ‘나의 비서’ Google 캘린더에 저장"
                  : google.preferred ? "새 일정을 저장하려면 다시 연결해 주세요" : "연결하면 새 일정은 전용 Google 캘린더에 저장돼요"}
              </small>
            </p>
          </div>
          {google.connection ? <>
            <button onClick={google.reload}>다시 불러오기</button>
            <button disabled={google.connecting} onClick={google.disconnect}>{google.connection.kind === "persistent" ? "이 브라우저 연결 해제" : "연결 일시 해제"}</button>
          </> : <button disabled={google.connecting || google.checkingSession} onClick={google.connect}>{google.checkingSession ? "확인 중" : google.connecting ? "연결 중" : "연결"}</button>}
          {google.status && <p className="google-status" role="status">{google.status}</p>}
        </section>
      )}
      {!trash && (
        <section
          className="month-card swipe-month-card"
          onPointerDown={startMonthSwipe}
          onPointerUp={finishMonthSwipe}
          onPointerCancel={cancelMonthSwipe}
          aria-label="월간 달력, 좌우로 밀어 이전 달이나 다음 달로 이동"
        >
          <div className="month-title">
            <button
              onClick={() => {
                if (!calendarClickWasSwipe()) changeMonth(-1);
              }}
            >
              ‹
            </button>
            <strong>
              {year}년 {month + 1}월
            </strong>
            <button
              onClick={() => {
                if (!calendarClickWasSwipe()) changeMonth(1);
              }}
            >
              ›
            </button>
          </div>
          <div className="weekdays">
            {["일", "월", "화", "수", "목", "금", "토"].map((day) => (
              <span key={day}>{day}</span>
            ))}
          </div>
          <div className="days">
            {Array.from({ length: cellCount }, (_, index) => {
              const day = index - startDay + 1;
              if (day < 1 || day > daysInMonth) return <span key={index} />;
              const key = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
              const hasEvent = visibleEvents.some(
                (event) =>
                  calendarEventIsVisible(event) && eventOccursOn(event, key),
              );
              const lunar = solarToLunar(key);
              const showLunar = day === 1 || day % 5 === 0;
              const holiday = holidayName(key);
              return (
                <button
                  className={`${key === selectedDate ? "today" : ""} ${hasEvent ? "has-event" : ""} ${holiday || isSunday(key) ? "holiday" : ""} ${holiday ? "public-holiday" : ""}`}
                  onClick={() => {
                    if (!calendarClickWasSwipe()) setSelectedDate(key);
                  }}
                  key={key}
                  title={holiday || undefined}
                  aria-label={`${month + 1}월 ${day}일${holiday ? `, ${holiday}` : ""}${hasEvent ? ", 일정 있음" : ""}`}
                >
                  <span>{day}</span>
                  {holiday ? (
                    <small className="holiday-name">{holiday}</small>
                  ) : showLunar && lunar && (
                    <small>
                      음 {lunar.month}.{lunar.day}
                    </small>
                  )}
                </button>
              );
            })}
          </div>
        </section>
      )}
      {writing && (
        <section className="calendar-editor">
          <strong>{editingId ? "일정 수정" : "새 일정"}</strong>
          <label>
            일정 제목
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="예: 어머니 생신"
              autoFocus
            />
          </label>
          <div className="calendar-fields">
            <label>
              {repeatYearly && calendarType === "lunar" ? "음력 날짜" : "날짜"}
              <input
                type="date"
                value={date}
                onChange={(event) => setDate(event.target.value)}
              />
            </label>
            {!allDay && (
              <label>
                시간
                <input
                  type="time"
                  value={time}
                  onChange={(event) => setTime(event.target.value)}
                />
              </label>
            )}
          </div>
          <div className="time-mode-row">
            <button
              type="button"
              className={allDay ? "selected" : ""}
              onClick={() => setAllDay(true)}
            >
              종일
            </button>
            <button
              type="button"
              className={
                !allDay && Number(time.slice(0, 2)) < 12 ? "selected" : ""
              }
              onClick={() => {
                setAllDay(false);
                setPeriod("am");
              }}
            >
              오전
            </button>
            <button
              type="button"
              className={
                !allDay && Number(time.slice(0, 2)) >= 12 ? "selected" : ""
              }
              onClick={() => {
                setAllDay(false);
                setPeriod("pm");
              }}
            >
              오후
            </button>
          </div>
          <label>
            내용
            <textarea
              value={content}
              onChange={(event) => setContent(event.target.value)}
              placeholder="주소, 준비물, 자세한 메모 등을 길게 적을 수 있어요"
              rows={4}
            />
          </label>
          {!(editingId !== null && editingId < 0) && <label className="check-option">
            <input
              type="checkbox"
              checked={repeatYearly}
              onChange={(event) => setRepeatYearly(event.target.checked)}
            />
            <span>
              <strong>매년 반복</strong>
              <small>생일·기념일처럼 매년 자동으로 표시</small>
            </span>
          </label>}
          {repeatYearly && (
            <div className="calendar-type">
              <button
                className={calendarType === "solar" ? "selected" : ""}
                onClick={() => setCalendarType("solar")}
              >
                양력
              </button>
              <button
                className={calendarType === "lunar" ? "selected" : ""}
                onClick={() => setCalendarType("lunar")}
              >
                음력
              </button>
            </div>
          )}
          {repeatYearly && calendarType === "lunar" && (
            <p className="field-help">
              입력한 월·일을 음력으로 계산해 매년 양력 달력에 표시해요.
            </p>
          )}
          <div className="reminder-options">
            <strong>메시지 알림</strong>
            <label>
              <input
                type="checkbox"
                checked={reminder3Days}
                onChange={(event) => setReminder3Days(event.target.checked)}
              />
              3일 전 메시지
            </label>
            <label>
              <input
                type="checkbox"
                checked={reminder1Day}
                onChange={(event) => setReminder1Day(event.target.checked)}
              />
              1일 전 메시지
            </label>
            <small>소리는 나지 않고 앱 홈에 메시지 카드가 떠요.</small>
          </div>
          <p className="field-help">{(editingId !== null && editingId < 0) ||
            (editingId === null && google.preferred && !(repeatYearly && calendarType === "lunar"))
            ? "저장 위치: ‘나의 비서’ Google 캘린더" : "저장 위치: 이 기기"}</p>
          <footer>
            <button className="cancel" disabled={saving} onClick={() => { setWriting(false); clearVoiceDraft(); }}>
              취소
            </button>
            <button onClick={saveEvent} disabled={saving || google.checkingSession}>
              {editingId ? "수정 저장" : "저장"}
            </button>
          </footer>
        </section>
      )}
      {!trash && <section className="section-block month-event-list"><div className="section-title"><h2>이 달의 일정</h2><span className="count">{monthEvents.length}개</span></div>{monthEvents.length ? monthEvents.map(event => { const occurrence = event.repeatYearly ? occurrenceInYear(event, year) : event.date; return <button className={event.completed ? "completed-entry" : ""} key={event.id} onClick={() => { if (occurrence) setSelectedDate(occurrence); }}><span>{occurrence?.slice(5).replace("-", ".")}</span><div><strong>{event.title}</strong><small>{event.allDay ? "종일" : event.time}{event.repeatYearly ? " · 매년" : ""}</small></div><b>›</b></button>; }) : <p>이 달에 등록된 일정이 없어요.</p>}</section>}
      <section className="section-block calendar-list">
        <div className="section-title">
          <h2>
            {trash
              ? "삭제한 일정"
              : `${Number(selectedDate.slice(5, 7))}월 ${Number(selectedDate.slice(8, 10))}일 일정`}
          </h2>
          <span className="count">{selectedEvents.length}개</span>
        </div>
        {selectedEvents.map((event) => (
          <article
            className={`schedule-card ${event.completed ? "completed-entry" : ""}`}
            key={event.id}
          >
            <div className="time">
              <strong>{event.allDay ? "종일" : event.time}</strong>
              {!event.allDay && (
                <span>
                  {Number(event.time.slice(0, 2)) < 12 ? "오전" : "오후"}
                </span>
              )}
            </div>
            <div className="divider" />
            <div className="event-info">
              <strong>{event.title}</strong>
              <p>{event.content || "내용 없음"}</p>
              <div className="event-badges">
                {event.allDay && <span>종일</span>}
                {event.repeatYearly && (
                  <span>
                    매년 · {event.calendarType === "lunar" ? "음력" : "양력"}
                  </span>
                )}
                {event.reminder3Days && <span>3일 전 메시지</span>}
                {event.reminder1Day && <span>1일 전 메시지</span>}
                {event.googleEventId && <span>Google 저장됨</span>}
                {event.completed && <span>완료</span>}
              </div>
              <div>
                {trash ? (
                  <>
                    <button
                      onClick={() =>
                        setEvents((current) =>
                          current.map((item) =>
                            item.id === event.id
                              ? { ...item, deleted: false }
                              : item,
                          ),
                        )
                      }
                    >
                      복구
                    </button>
                    <button
                      className="danger"
                      onClick={() => {
                        if (window.confirm("이 일정을 영구 삭제할까요?"))
                          setEvents((current) =>
                            current.filter((item) => item.id !== event.id),
                          );
                      }}
                    >
                      영구 삭제
                    </button>
                  </>
                ) : (
                  <>
                    {google.connection && !event.googleEventId && !event.remote && !(event.repeatYearly && event.calendarType === "lunar") && (
                      <button
                        className="google-send"
                        disabled={syncingId === event.id}
                        onClick={() => syncEventToGoogle(event)}
                      >
                        {syncingId === event.id ? "전송 중" : "Google로 보내기"}
                      </button>
                    )}
                    {event.googleEventUrl && (
                      <a
                        className="google-open"
                        href={event.googleEventUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Google에서 보기
                      </a>
                    )}
                    <button
                      disabled={Boolean(event.remote && (!google.connection || google.completing))}
                      className={event.completed ? "complete-toggle active" : "complete-toggle"}
                      onClick={() => {
                        if (event.remote) { void google.markCompletion(event); return; }
                        setEvents(current => current.map(item => item.id === event.id ? {
                          ...item, completed: !item.completed,
                          completedAt: item.completed ? undefined : new Date().toISOString(),
                          archivedAt: undefined,
                        } : item));
                      }}
                    >
                      {event.remote && google.completing === event.remote.id ? "저장 중" : event.completed ? "완료 취소" : "✓ 완료"}
                    </button>
                    {!event.remote?.recurringEventId && !event.remote?.startTimeUnspecified && <button onClick={() => openEditEvent(event)}>수정</button>}
                    {!event.remote && <button onClick={() => moveToTrash(event.id)}>삭제</button>}
                  </>
                )}
              </div>
            </div>
          </article>
        ))}
        {selectedEvents.length === 0 && (
          <div className="empty-memos">
            <strong>
              {trash ? "휴지통이 비어 있어요" : onlyOpen ? "이날은 미완료 일정이 없어요" : "이날은 일정이 없어요"}
            </strong>
            <p>
              {trash
                ? "삭제한 일정이 이곳에 표시됩니다."
                : "새 일정을 추가해 보세요."}
            </p>
          </div>
        )}
      </section>
      {!trash && !writing && (
        <button className="floating-button" onClick={openNewEvent}>
          ＋ 새 일정
        </button>
      )}
      <button className="voice-button" onClick={openVoice}>
        ● 음성으로 일정 말하기
      </button>
    </>
  );

  /* Previous calendar layout kept temporarily for migration reference.
  return <><PageHeader title={trash ? "일정 휴지통" : "일정"} action={trash ? undefined : "＋"}/><div className="filter-row"><button className={!trash ? "selected" : ""} onClick={() => setTrash(false)}>일정 보기</button><button className={trash ? "selected" : ""} onClick={() => setTrash(true)}>휴지통</button></div>{!trash && <section className="month-card"><div className="month-title"><button onClick={() => changeMonth(-1)}>‹</button><strong>{year}년 {month + 1}월</strong><button onClick={() => changeMonth(1)}>›</button></div><div className="weekdays">{["일","월","화","수","목","금","토"].map(day => <span key={day}>{day}</span>)}</div><div className="days">{Array.from({ length: cellCount }, (_, index) => { const day = index - startDay + 1; if (day < 1 || day > daysInMonth) return <span key={index}/>; const key = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`; const hasEvent = events.some(event => !event.deleted && event.date === key); return <button className={`${key === selectedDate ? "today" : ""} ${hasEvent ? "has-event" : ""}`} onClick={() => setSelectedDate(key)} key={key}>{day}</button>; })}</div></section>}{writing && <section className="calendar-editor"><strong>{editingId ? "일정 수정" : "새 일정"}</strong><input value={title} onChange={event => setTitle(event.target.value)} placeholder="일정 제목" autoFocus/><div><input type="date" value={date} onChange={event => setDate(event.target.value)}/><input type="time" value={time} onChange={event => setTime(event.target.value)}/></div><div><input value={duration} onChange={event => setDuration(event.target.value)} placeholder="소요시간"/><input value={category} onChange={event => setCategory(event.target.value)} placeholder="분류"/></div><footer><button className="cancel" onClick={() => setWriting(false)}>취소</button><button onClick={saveEvent}>{editingId ? "수정 저장" : "저장"}</button></footer></section>}<section className="section-block calendar-list"><div className="section-title"><h2>{trash ? "삭제한 일정" : `${Number(selectedDate.slice(5, 7))}월 ${Number(selectedDate.slice(8, 10))}일 일정`}</h2><span className="count">{selectedEvents.length}개</span></div>{selectedEvents.map(event => <article className="schedule-card" key={event.id}><div className="time"><strong>{event.time}</strong><span>{Number(event.time.slice(0, 2)) < 12 ? "오전" : "오후"}</span></div><div className="divider"/><div className="event-info"><strong>{event.title}</strong><p>{event.duration} · {event.category}</p><div>{trash ? <><button onClick={() => setEvents(current => current.map(item => item.id === event.id ? { ...item, deleted: false } : item))}>복구</button><button className="danger" onClick={() => { if (window.confirm("이 일정을 영구 삭제할까요?")) setEvents(current => current.filter(item => item.id !== event.id)); }}>영구 삭제</button></> : <><button onClick={() => openEditEvent(event)}>수정</button><button onClick={() => moveToTrash(event.id)}>삭제</button></>}</div></div></article>)}{selectedEvents.length === 0 && <div className="empty-memos"><strong>{trash ? "휴지통이 비어 있어요" : "이날은 일정이 없어요"}</strong><p>{trash ? "삭제한 일정이 이곳에 표시됩니다." : "새 일정을 추가해 보세요."}</p></div>}</section>{!trash && !writing && <button className="floating-button" onClick={openNewEvent}>＋ 새 일정</button>}<button className="voice-button" disabled>● 음성 일정은 다음 단계에서 연결</button></>;
  */
}

function weatherLabel(code: number) {
  if (code === 0) return "맑음";
  if (code <= 3) return "구름";
  if (code === 45 || code === 48) return "안개";
  if (code >= 51 && code <= 67) return "비";
  if (code >= 71 && code <= 77) return "눈";
  if (code >= 80 && code <= 82) return "소나기";
  if (code >= 95) return "뇌우";
  return "흐림";
}

function weatherIcon(code: number) {
  if (code === 0) return "☀";
  if (code <= 3) return "⛅";
  if (code >= 71 && code <= 77) return "❄";
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return "☂";
  if (code >= 95) return "⚡";
  return "☁";
}

function locationShortName(location: WeatherLocation) {
  const region = location.area.includes("부산") ? "부산" : location.area.includes("울산") ? "울산" : location.area.includes("서울") ? "서울" : location.area.includes("대구") ? "대구" : location.area.includes("인천") ? "인천" : location.area.includes("광주") ? "광주" : location.area.includes("대전") ? "대전" : location.area.includes("제주") ? "제주" : location.area.split(" ")[0];
  return `${location.name}(${region || "저장"})`;
}

function WeatherView({
  back,
  location,
  setLocation,
  savedLocations,
  setSavedLocations,
}: {
  back: () => void;
  location: WeatherLocation;
  setLocation: (location: WeatherLocation) => void;
  savedLocations: WeatherLocation[];
  setSavedLocations: React.Dispatch<React.SetStateAction<WeatherLocation[]>>;
}) {
  const [data, setData] = useState<{
    best: WeatherResponse;
    models: WeatherResponse[];
  } | null>(null);
  const [air, setAir] = useState<AirQualityResponse | null>(null);
  const [error, setError] = useState(false);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<GeocodingResult[]>([]);
  const [noResults, setNoResults] = useState(false);
  const [candidate, setCandidate] = useState<WeatherLocation | null>(null);

  const searchLocation = async () => {
    if (query.trim().length < 2) return;
    setSearching(true);
    setNoResults(false);
    try {
      const keyword = query.trim();
      const [weatherResponse, placeResponse] = await Promise.all([
        fetch(
          `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(keyword)}&count=8&language=ko&format=json`,
        ),
        fetch(
          `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/api/place-search?q=${encodeURIComponent(`${keyword} 대한민국`)}&limit=8`,
        ),
      ]);
      const weatherValue = weatherResponse.ok
        ? ((await weatherResponse.json()) as { results?: GeocodingResult[] })
        : { results: [] };
      const placeValue = placeResponse.ok
        ? ((await placeResponse.json()) as PlaceSearchResult[])
        : [];
      const placeResults: GeocodingResult[] = placeValue
        .map((place) => ({
          name:
            place.address?.quarter ??
            place.address?.suburb ??
            place.address?.neighbourhood ??
            place.address?.village ??
            place.address?.town ??
            place.address?.city ??
            place.display_name.split(",")[0],
          admin1: place.display_name,
          country: place.address?.country ?? "대한민국",
          latitude: Number(place.lat),
          longitude: Number(place.lon),
          timezone: "Asia/Seoul",
        }))
        .filter(
          (place) =>
            Number.isFinite(place.latitude) && Number.isFinite(place.longitude),
        );
      const koreanPlaces = placeResults.filter((place) => /대한민국|Republic of Korea|South Korea/.test(place.country ?? ""));
      const merged = [...koreanPlaces, ...(weatherValue.results ?? [])].filter(
        (place, index, all) =>
          all.findIndex(
            (other) =>
              Math.abs(other.latitude - place.latitude) < 0.005 &&
              Math.abs(other.longitude - place.longitude) < 0.005,
          ) === index,
      );
      setResults(merged.sort((a, b) => Number(!a.name.includes(keyword)) - Number(!b.name.includes(keyword))));
      setNoResults(merged.length === 0);
    } catch {
      setResults([]);
      setNoResults(true);
    } finally {
      setSearching(false);
    }
  };

  useEffect(() => {
    const locationQuery = `latitude=${location.latitude}&longitude=${location.longitude}&timezone=${encodeURIComponent(location.timezone)}&forecast_days=16&wind_speed_unit=ms`;
    const modelLocationQuery = `latitude=${location.latitude}&longitude=${location.longitude}&timezone=${encodeURIComponent(location.timezone)}&forecast_days=5&wind_speed_unit=ms`;
    const modelDaily =
      "weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max";
    const bestUrl = `https://api.open-meteo.com/v1/forecast?${locationQuery}&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code&hourly=temperature_2m,relative_humidity_2m,precipitation_probability,precipitation,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max`;
    const airUrl = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${location.latitude}&longitude=${location.longitude}&timezone=${encodeURIComponent(location.timezone)}&hourly=pm10,pm2_5`;
    const modelUrls = ["ecmwf", "gfs", "jma"].map(
      (model) =>
        `https://api.open-meteo.com/v1/${model}?${modelLocationQuery}&daily=${modelDaily}`,
    );
    Promise.all([fetch(bestUrl), ...modelUrls.map((url) => fetch(url)), fetch(airUrl)])
      .then(async (responses) => {
        if (responses.some((response) => !response.ok))
          throw new Error("weather request failed");
        const forecastValues = (await Promise.all(
          responses.slice(0, 1 + modelUrls.length).map((response) => response.json()),
        )) as WeatherResponse[];
        const airValue = (await responses.at(-1)?.json()) as AirQualityResponse;
        setData({ best: forecastValues[0], models: forecastValues.slice(1) });
        setAir(airValue);
      })
      .catch(() => setError(true));
  }, [location]);

  const useGpsLocation = () => {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const latitude = position.coords.latitude;
        const longitude = position.coords.longitude;
        try {
          const response = await fetch(`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/api/place-search?lat=${latitude}&lon=${longitude}`);
          const place = await response.json() as PlaceSearchResult;
          const address = place.address ?? {};
          const inSeonganDong = latitude > 35.56 && latitude < 35.59 && longitude > 129.30 && longitude < 129.35;
          const name = inSeonganDong ? "성안동" : address.suburb ?? address.neighbourhood ?? address.village ?? address.town ?? address.city ?? "현재 위치";
          const area = place.display_name || "현재 위치";
          setCandidate({ name, area, latitude, longitude, timezone: "Asia/Seoul" });
        } catch {
          setCandidate({ name: "현재 위치", area: "GPS 위치", latitude, longitude, timezone: "Asia/Seoul" });
        }
      },
      () => window.alert("현재 위치를 가져오지 못했어요. 위치 권한을 허용해 주세요."),
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 300000 },
    );
  };
  const saveCandidate = () => {
    if (!candidate) return;
    setLocation(candidate);
    setSavedLocations((current) => [candidate, ...current.filter((item) => Math.abs(item.latitude - candidate.latitude) > 0.005 || Math.abs(item.longitude - candidate.longitude) > 0.005)].slice(0, 5));
    setCandidate(null);
    setResults([]);
  };
  const hourlyStartIndex = data?.best.hourly?.time
    ? Math.max(0, data.best.hourly.time.findIndex((time) => time >= `${localDateKey()}T${String(new Date().getHours()).padStart(2, "0")}:00`))
    : 0;
  const hourlyForecast = data?.best.hourly?.time
    .slice(hourlyStartIndex, hourlyStartIndex + 72)
    .map((time, offset) => {
      const index = hourlyStartIndex + offset;
      return (
      <article key={time}>
        <time>
          {offset === 0
            ? "지금"
            : `${new Date(time).getMonth() + 1}/${new Date(time).getDate()} ${new Date(time).getHours()}시`}
        </time>
        <b>{weatherIcon(data.best.hourly?.weather_code[index] ?? 3)}</b>
        <strong>
          {Math.round(data.best.hourly?.temperature_2m[index] ?? 0)}°
        </strong>
        {(data.best.hourly?.precipitation_probability[index] ?? 0) > 10 && <span className="hourly-rain">비 {data.best.hourly?.precipitation_probability[index] ?? 0}%</span>}
        {(data.best.hourly?.precipitation[index] ?? 0) > 1 && <span>강수 {(data.best.hourly?.precipitation[index] ?? 0).toFixed(1)}mm</span>}
        <span>
          바람 {Math.round(data.best.hourly?.wind_speed_10m[index] ?? 0)}m/s
        </span>
        <span>습도 {data.best.hourly?.relative_humidity_2m[index] ?? 0}%</span>
        {air && (() => {
          const airIndex = air.hourly.time.indexOf(time);
          return <><span>미세 {Math.round(air.hourly.pm10[airIndex] ?? 0)}</span><span>초미세 {Math.round(air.hourly.pm2_5[airIndex] ?? 0)}</span></>;
        })()}
      </article>
    );
    });

  return (
    <>
      <header className="weather-header">
        <button onClick={back}>‹</button>
        <div>
          <p className="eyebrow">무료 다중모델 예보</p>
          <h1><em className="location-name">{location.name}</em> 날씨</h1>
        </div>
        <span>{locationShortName(location)}</span>
      </header>
      <section className="location-search">
        <div>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") searchLocation();
            }}
            placeholder="동·읍·면 또는 도시 검색 (예: 성안동)"
          />
          <button onClick={searchLocation}>
            {searching ? "검색 중" : "검색"}
          </button>
        </div>
        <p className="location-hint">
          전국 동·읍·면, 시·군·구를 검색해 날씨 위치로 저장할 수 있어요.
        </p>
        <button className="gps-location-button" onClick={useGpsLocation}>⌖ 현재 위치(GPS) 찾기</button>
        {candidate && <div className="location-candidate"><strong>{locationShortName(candidate)}</strong><span>{candidate.area}</span><button onClick={saveCandidate}>이 위치 저장</button></div>}
        <p className="location-hint">저장한 위치 ({savedLocations.length}/5)</p>
        <div className="quick-locations">
          {savedLocations.map((item) => <span className="saved-location" key={`${item.latitude}-${item.longitude}`}><button className={item.name === location.name ? "selected" : ""} onClick={() => { setData(null); setError(false); setLocation(item); }}>{locationShortName(item)}</button><button className="remove-saved-location" aria-label={`${locationShortName(item)} 삭제`} onClick={() => setSavedLocations(current => current.filter(saved => saved.latitude !== item.latitude || saved.longitude !== item.longitude))}>×</button></span>)}
        </div>
        <div className="quick-locations">
          {quickWeatherLocations.map((item) => (
            <button
              className={item.name === location.name ? "selected" : ""}
              key={item.name}
              onClick={() => {
                setData(null);
                setError(false);
                setLocation(item);
              }}
            >
              {item.name}
            </button>
          ))}
        </div>
        {results.length > 0 && (
          <div className="location-results">
            {results.map((result) => (
              <button
                key={`${result.latitude}-${result.longitude}`}
                onClick={() => {
                  const searchedDong = query.trim().split(/\s+/).at(-1);
                  setCandidate({
                    name: searchedDong?.endsWith("동") ? searchedDong : result.name,
                    area: [result.admin1, result.country]
                      .filter(Boolean)
                      .join(" · "),
                    latitude: result.latitude,
                    longitude: result.longitude,
                    timezone: result.timezone,
                  });
                }}
              >
                <strong>{result.name}</strong>
                <span>
                  {[result.admin1, result.country].filter(Boolean).join(" · ")} · {result.latitude.toFixed(4)}, {result.longitude.toFixed(4)}
                </span>
              </button>
            ))}
          </div>
        )}
        {noResults && (
          <p className="location-empty">
            검색 결과가 없어요. `울산 중구 성안동`처럼 시·군·구를 함께 입력해
            보세요.
          </p>
        )}
      </section>
      {error ? (
        <div className="weather-state">
          <strong>날씨를 불러오지 못했어요</strong>
          <p>인터넷 연결을 확인하고 새로고침해 주세요.</p>
        </div>
      ) : !data ? (
        <div className="weather-state">
          <strong>최신 예보를 비교하고 있어요</strong>
          <p>ECMWF·GFS·JMA 자료를 불러오는 중입니다.</p>
        </div>
      ) : (
        <>
          <section className="weather-now">
            <div>
              <p>현재 · {weatherLabel(data.best.current?.weather_code ?? 3)}</p>
              <strong>
                {Math.round(data.best.current?.temperature_2m ?? 0)}°
              </strong>
              <span>
                체감 {Math.round(data.best.current?.apparent_temperature ?? 0)}°
                · 습도 {data.best.current?.relative_humidity_2m ?? 0}%
              </span>
            </div>
            <b>{weatherIcon(data.best.current?.weather_code ?? 3)}</b>
          </section>
          <div className="model-badge">
            3개 예보모델 비교 중 · ECMWF · GFS · JMA
          </div>
          <section className="hourly-detail">
            <div className="section-title">
              <h2>시간별 예보</h2>
              <span className="count">최대 16일</span>
            </div>
            <div className="hourly-detail-list">{hourlyForecast}</div>
          </section>
          <section className="forecast-list">
            {data.best.daily.time.map((date, index) => {
              const rainChance = data.best.daily.precipitation_probability_max?.[index] ?? 0;
              const rainAmount = data.best.daily.precipitation_sum[index] ?? 0;
              const rainVotes = data.models.filter(
                (model) => (model.daily.precipitation_sum[index] ?? 0) >= 1,
              ).length;
              const hasModelDay = data.models.some((model) => model.daily.time[index]);
              const confirmedRain = hasModelDay
                ? rainVotes === data.models.length && rainChance >= 70 && rainAmount >= 2
                : rainChance >= 70 && rainAmount >= 2;
              const dayIcon = confirmedRain
                ? weatherIcon(data.best.daily.weather_code[index])
                : weatherIcon(Math.min(data.best.daily.weather_code[index], 3));
              const agreement =
                rainVotes === 0 || rainVotes === data.models.length
                  ? "높음"
                  : "보통";
              const day = new Intl.DateTimeFormat("ko-KR", {
                weekday: "short",
              }).format(new Date(`${date}T12:00:00`));
              return (
                <article key={date}>
                  <div className="forecast-day">
                    <strong>{index === 0 ? "오늘" : day}</strong>
                    <small>{date.slice(5).replace("-", ".")}</small>
                  </div>
                  <span className="forecast-icon">
                    {dayIcon}
                  </span>
                  <div className="forecast-temp">
                    <strong>
                      {Math.round(data.best.daily.temperature_2m_max[index])}°
                    </strong>
                    <span>
                      {Math.round(data.best.daily.temperature_2m_min[index])}°
                    </span>
                  </div>
                  <div className="forecast-rain">
                    <strong>
                      {rainChance > 10 ? `비 ${rainChance}%` : "강수 가능성 낮음"}
                    </strong>
                    <small>{rainAmount > 1 ? `예상 ${rainAmount.toFixed(1)}mm · ` : ""}모델 {rainVotes}/3 · 일치도 {agreement}</small>
                  </div>
                </article>
              );
            })}
          </section>
          <div className="weather-source">
            <strong>예보를 읽는 방법</strong>
            <p>
              세 모델이 같은 방향이면 일치도 높음으로 표시합니다. 공식
              기상특보는 기상청 API 연결 후 별도로 최우선 표시합니다.
            </p>
          </div>
        </>
      )}
    </>
  );
}

function ChargerView({
  chargers,
  setChargers,
}: {
  chargers: ChargerFavorite[];
  setChargers: (chargers: ChargerFavorite[]) => void;
}) {
  const [editingId, setEditingId] = useState<number | null>(null);
  const [draft, setDraft] = useState<ChargerFavorite | null>(null);
  const beginEdit = (charger: ChargerFavorite) => {
    setDraft({ ...charger });
    setEditingId(charger.id);
  };
  const saveEdit = () => {
    if (!draft || !draft.name.trim()) return;
    setChargers(chargers.map((charger) => charger.id === draft.id ? draft : charger));
    setEditingId(null);
    setDraft(null);
  };
  return (
    <>
      <PageHeader title="충전" />
      <button className="charger-intro charger-nearby-button" onClick={() => openNaverMap("전기차 충전소")}>
        <div>
          <p>캐스퍼 일렉트릭</p>
          <h2>즐겨찾기 충전소</h2>
          <span>누르면 현재 위치 주변 충전소를 네이버지도에서 찾아요</span>
        </div>
        <b>⚡</b>
      </button>
      <section className="section-block charger-section">
        <div className="section-title">
          <h2>내 즐겨찾기</h2>
          <span className="count">{chargers.length}곳</span>
        </div>
        <div className="charger-list">
          {chargers.map((charger) => editingId === charger.id && draft ? (
            <article className="charger-card charger-edit" key={charger.id}>
              <label>충전소 이름<input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
              <div className="charger-edit-actions"><button onClick={() => { setEditingId(null); setDraft(null); }}>취소</button><button className="save" onClick={saveEdit}>저장</button></div>
            </article>
          ) : (
            <article className="charger-card" key={charger.id}>
              <div className="charger-card-head">
                <span>⚡</span>
                <div>
                  <strong>{charger.name}</strong>
                </div>
                <button className="charger-edit-button" onClick={() => beginEdit(charger)}>수정</button>
              </div>
              <button className="charger-route" onClick={() => openNaverMap(charger.name)}>네이버지도에서 확인하기 <b>›</b></button>
            </article>
          ))}
        </div>
      </section>
      <p className="charger-note">충전 가능 여부와 최신 정보는 네이버지도에서 확인하세요. 수정한 즐겨찾기는 이 기기에 저장됩니다.</p>
    </>
  );
}

let tesseractPromise: Promise<void> | null = null;
function loadTesseract() {
  if (window.Tesseract) return Promise.resolve();
  if (tesseractPromise) return tesseractPromise;
  tesseractPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("ocr load failed"));
    document.head.appendChild(script);
  });
  return tesseractPromise;
}

type RestaurantImportItem = {
  id: number;
  fileName: string;
  imageFile?: File;
  name: string;
  address?: string;
  status: "processing" | "ready" | "needs-review" | "confirmed";
  confirmed?: Omit<Restaurant, "id" | "createdAt">;
  candidates?: RestaurantCandidate[];
  message?: string;
  lookupAddress?: string;
};

function likelyRestaurantAddress(text: string) {
  const matches = text
    .split(/\n+/)
    .flatMap((line) => {
      const cleaned = line.replace(/[^0-9가-힣·\- ]/g, " ").replace(/\s+/g, " ").replace(/([로길])\s+(?=\d+번길)/g, "$1").trim();
      return [...cleaned.matchAll(/([가-힣0-9·]+(?:로|길)\s*\d+(?:-\d+)?)/g)].map((match) => {
        const prefix = cleaned.slice(0, match.index).match(/(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주)[가-힣 ]*$/)?.[0] ?? "";
        return `${prefix}${match[1]}`.trim();
      });
    })
    .filter((value) => value.length >= 5);
  const road = [...new Set(matches)].sort((a, b) => a.length - b.length)[0] ?? "";
  const region = text.match(/(서울|부산|대구|인천|광주|대전|울산|세종|제주)(?:광역시|특별시)?\s*([가-힣]{1,6}(?:구|군))/)?.[0] ?? "";
  return road && region && !road.includes(region.split(/\s/)[0]) ? `${region} ${road}` : road;
}

function likelyRestaurantLocationQuery(text: string) {
  return likelyRestaurantAddress(text) ||
    text.match(/[가-힣0-9·]+(?:동|읍|면|리)\s*\d+(?:-\d+)?/)?.[0]?.trim() ||
    "";
}

function parseSharedRestaurantPlace(place: SharedRestaurantPlace) {
  const combined = [place.title, place.text].filter(Boolean).join("\n");
  const url = (place.url || combined.match(/https?:\/\/\S+/)?.[0] || "").replace(/[),.]+$/, "");
  const lines = combined
    .split(/\n+/)
    .map((line) => line
      .replace(/https?:\/\/\S+/g, "")
      .replace(/^\s*(장소명|상호명|주소)\s*[:：]\s*/i, "")
      .replace(/\s*[:|\-]?\s*(네이버\s*지도|네이버맵|카카오맵|KakaoMap)\s*$/i, "")
      .replace(/\s+/g, " ")
      .trim())
    .filter(Boolean);
  const addressLine = lines.find((line) => /[가-힣0-9·]+(?:로|길)\s*\d+(?:-\d+)?/.test(line)) ?? "";
  const name = lines.find((line) =>
    line.length >= 2 &&
    line.length <= 50 &&
    !/^(\[|【)?\s*(네이버\s*지도|네이버맵|카카오맵|KakaoMap|장소 공유)\s*(\]|】)?$/i.test(line) &&
    line !== addressLine &&
    !/^(도로명|지번|주소)\s*/.test(line)
  ) ?? "";
  return { name, address: addressLine || likelyRestaurantAddress(combined), url };
}

async function resolveSharedMapPlace(url: string): Promise<ResolvedMapPlace | null> {
  if (!/^https:\/\/(naver\.me|map\.naver\.com)\//i.test(url)) return null;
  try {
    const response = await fetch(`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/api/resolve-map-share`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });
    if (!response.ok) return null;
    return await response.json() as ResolvedMapPlace;
  } catch {
    return null;
  }
}

function likelyRestaurantName(text: string) {
  const foodWords = /(식당|식탁|국밥|짬뽕|버거|마루|카페|커피|횟집|고기|냉면|치킨|분식|초밥|수제|한우|국수|우동|돈까스|돈가스|갈비|곱창|족발|보쌈|김밥|떡볶이|제과|베이커리)/;
  const hardIgnored = /(도로명|지번|리뷰\s*\d*|영업\s*(중|종료)?|라스트\s*오더|복사|\d+(?:\.\d+)?\s*km|지도|검색|SKT|LTE|광역시|남구|중구|진구)/i;
  const genericCategory = /^(한식|한식당|중식|중식당|일식|일식당|양식|양식당|음식점|카페|베이커리|돼지고기구이|소고기구이|육류 고기요리|커피전문점)(?:\s|$)/;
  const mapBackground = /(대학교|대학원|과학관|공학관|교육관|문화회관|학생회관|아파트|주차장|은행|호텔|어린이집|학교|초등|중등|고등|지하차도|교차로|사거리|삼거리|버스정류장|아울렛|GS25|CU|세븐일레븐)/i;
  const lines = text
    .split(/\n+/)
    .map((line) => line.replace(/[^0-9A-Za-z가-힣·&' ]/g, " ").replace(/\s+/g, " ").trim())
    .map((line) => line.replace(/\s+(?:리뷰|방문자|블로그|저장|공유).*$/, "").replace(/\s+\d+(?:\.\d+)?(?:\s+.*)?$/, "").trim())
    .map((line) => foodWords.test(line) ? line.replace(/\s+[A-Za-z ]+$/, "").replace(/(\S{3,})\s+[가-힣A-Za-z]$/, "$1") : line)
    .filter((line) => line.length >= 2 && line.length <= 28 && !hardIgnored.test(line) && !genericCategory.test(line) && !mapBackground.test(line) && !/[가-힣0-9]+(?:로|길)\s*\d+/.test(line));
  const frequency = new Map<string, number>();
  lines.forEach((line) => frequency.set(line, (frequency.get(line) ?? 0) + 1));
  return lines
    .map((line, index) => {
      const hangul = (line.match(/[가-힣]/g) ?? []).length;
      const latin = (line.match(/[A-Za-z]/g) ?? []).length;
      const foodBonus = foodWords.test(line) ? 100 : 0;
      const repeatBonus = ((frequency.get(line) ?? 1) - 1) * 30;
      const titleBonus = index < 7 ? 28 : 0;
      const backgroundPenalty = mapBackground.test(line) ? 100 : 0;
      const longLinePenalty = Math.max(0, line.length - 16) * 3;
      return {
        line,
        score: Math.min(hangul, 12) * 3 - latin * 2 + foodBonus + repeatBonus + titleBonus - backgroundPenalty - longLinePenalty,
      };
    })
    .filter((item) => (item.line.match(/[가-힣]/g) ?? []).length >= 2)
    .sort((a, b) => b.score - a.score || a.line.length - b.line.length)[0]?.line ?? "";
}

function RestaurantMapView({
  searchRegion,setSearchRegion,
  restaurants,
  setRestaurants,
  sharedFiles,
  sharedPlace,
  clearSharedFiles,
  clearSharedPlace,
}: {
  restaurants: Restaurant[];
  searchRegion:string;
  setSearchRegion:(region:string)=>void;
  setRestaurants: React.Dispatch<React.SetStateAction<Restaurant[]>>;
  sharedFiles: File[];
  sharedPlace: SharedRestaurantPlace | null;
  clearSharedFiles: () => void;
  clearSharedPlace: () => void;
}) {
  const mapElement = useRef<HTMLDivElement | null>(null);
  const selectedCard = useRef<HTMLElement | null>(null);
  const mapRef = useRef<RestaurantMapController | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const handledSharedFiles = useRef<File[] | null>(null);
  const mapPickHandlerRef = useRef<((event: { latlng: { lat: number; lng: number } }) => void) | null>(null);
  const restaurantOverlayHistoryRef = useRef(false);
  const [placeType,setPlaceType]=useState("맛집");
  const [filter, setFilter] = useState<RestaurantCategory>("전체");
  const [mapBounds, setMapBounds] = useState<MapBounds | null>(null);
  const [savedSearch, setSavedSearch] = useState("");
  const searchWords = savedSearch.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const [listScope, setListScope] = useState<"area" | "all">("area");
  const [locationMessage, setLocationMessage] = useState("위치 권한을 허용하면 내 주변으로 이동해요.");
  const locating = useRef(false);
  const [currentPosition, setCurrentPosition] = useState<[number, number] | null>(null);
  const [selected, setSelected] = useState<Restaurant | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PlaceSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchMessage, setSearchMessage] = useState("");
  const [mapPicking, setMapPicking] = useState(false);
  const [mapSearchQuery, setMapSearchQuery] = useState("");
  const [mapSearchResults, setMapSearchResults] = useState<PlaceSearchResult[]>([]);
  const [mapSearching, setMapSearching] = useState(false);
  const [mapSearchMessage, setMapSearchMessage] = useState("");
  const [ocrStatus, setOcrStatus] = useState("");
  const [bulkItems, setBulkItems] = useState<RestaurantImportItem[]>([]);
  const [screenshotPreview, setScreenshotPreview] = useState<{ url: string; fileName: string } | null>(null);
  const [previewZoom, setPreviewZoom] = useState(1);
  const previewUrlRef = useRef<string | null>(null);
  const previewTriggerRef = useRef<HTMLButtonElement | null>(null);
  const previewClosingRef = useRef(false);
  const openScreenshotPreview = (item: RestaurantImportItem, trigger: HTMLButtonElement) => {
    if (!item.imageFile || previewUrlRef.current) return;
    const url = URL.createObjectURL(item.imageFile);
    previewUrlRef.current = url;
    previewTriggerRef.current = trigger;
    previewClosingRef.current = false;
    setPreviewZoom(1);
    setScreenshotPreview({ url, fileName: item.fileName });
    window.history.pushState(assistantHistoryState({ personalAssistantOverlay: "restaurant-preview" }), "");
  };
  const closeScreenshotPreview = useCallback(() => {
    if (!previewUrlRef.current || previewClosingRef.current) return;
    // Back is asynchronous: repeated taps must not also consume the editor entry.
    previewClosingRef.current = true;
    if (window.history.state?.personalAssistantOverlay === "restaurant-preview") {
      window.history.back();
    } else {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
      previewClosingRef.current = false;
      setScreenshotPreview(null);
      setEditorOpen(true);
      window.requestAnimationFrame(() => previewTriggerRef.current?.focus());
    }
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && previewUrlRef.current) { event.preventDefault(); closeScreenshotPreview(); }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    };
  }, [closeScreenshotPreview]);
  const readingScreenshots = useRef(false);
  const registeringBatch = useRef(false);
  const [identifying, setIdentifying] = useState(false);
  const [activeBulkId, setActiveBulkId] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [latitude, setLatitude] = useState<number | null>(null);
  const [longitude, setLongitude] = useState<number | null>(null);
  const [category, setCategory] = useState<Exclude<RestaurantCategory, "전체">>("한식");
  const [tags, setTags] = useState("");
  const [memo, setMemo] = useState("");
  const [mapUrl, setMapUrl] = useState("");
  const [rating, setRating] = useState(0);
  const [visited, setVisited] = useState(false);
  const [revisit,setRevisit]=useState(false);
  const [visitFilter,setVisitFilter]=useState("전체");
  const [fullMap,setFullMap]=useState(false);
  const [showPanel,setShowPanel]=useState(false);
  const openPanel=()=>{
    if(!showPanel) window.history.pushState(assistantHistoryState({personalAssistantOverlay:"map-list"}),"");
    setShowPanel(true);
    requestAnimationFrame(()=>document.querySelector(".places-panel")?.scrollTo(0,0));
  };
  const hidePanel=()=>{
    if(window.history.state?.personalAssistantOverlay==="map-list") window.history.back();
    setShowPanel(false);
  };
  const switchFullMap=()=>{
    if(showPanel){hidePanel();return;}
    if(fullMap){
      if(window.history.state?.personalAssistantOverlay==="full-map") window.history.back();
      else {setFullMap(false);setShowPanel(false);}
      return;
    }
    window.history.pushState(assistantHistoryState({personalAssistantOverlay:"full-map"}),"");
    setShowPanel(false);setFullMap(true);
  };
  useEffect(()=>{
    const frame=requestAnimationFrame(()=>mapRef.current?.invalidateSize());
    const key=(event:KeyboardEvent)=>{
      if(event.key==="Escape" && fullMap && ["full-map","map-list"].includes(window.history.state?.personalAssistantOverlay)){
        window.history.back();
      }
    };
    window.addEventListener("keydown",key);
    return ()=>{cancelAnimationFrame(frame);window.removeEventListener("keydown",key);};
  },[fullMap,showPanel]);
  const visitControls=<div className="visit-switch" aria-label="방문 상태">
    {["전체","가볼 곳","가본 곳","재방문 희망"].map(v=><button key={v} aria-pressed={visitFilter===v} onClick={()=>{setVisitFilter(v);setSelected(null);}}>{v}</button>)}
  </div>;
  const filteredRestaurants = useMemo(() => (filter === "전체"
    ? restaurants
    : restaurants.filter((restaurant) => restaurant.category === filter || restaurant.tags.includes(filter)))
    .filter(validMapPoint)
    .filter(r=>placeType==="모든 장소" || (placeType==="카페"?r.category==="카페·디저트":placeGroup(r.category)===placeType))
    .filter(r=>visitFilter==="전체" || (visitFilter==="재방문 희망"?r.revisit:visitFilter==="가본 곳"?r.visited:!r.visited)), [restaurants, filter,visitFilter,placeType]);
  const visibleRestaurants = filteredRestaurants
    .filter(item => !searchWords.length || searchWords.every(word =>
      [item.name,item.address,item.category,item.memo,...item.tags].join(" ").toLocaleLowerCase().includes(word)))
    .filter((item) => listScope === "all" || !mapBounds || (
      item.latitude >= mapBounds.getSouth() && item.latitude <= mapBounds.getNorth() &&
      item.longitude >= mapBounds.getWest() && item.longitude <= mapBounds.getEast()
    ))
    .sort((a, b) => currentPosition
      ? distanceKm(currentPosition, [a.latitude, a.longitude]) - distanceKm(currentPosition, [b.latitude, b.longitude])
      : 0);
  const formatDistance = (restaurant: Restaurant) => {
    if (!currentPosition) return "";
    const km = distanceKm(currentPosition, [restaurant.latitude, restaurant.longitude]);
    return km < 1 ? `${Math.round(km * 1000)}m` : `${km.toFixed(1)}km`;
  };
  const locateMe = useCallback(() => {
    if (locating.current) return;
    if (!navigator.geolocation) {
      setLocationMessage("현재 위치를 지원하지 않아요. 지도를 움직여 주변 맛집을 확인하세요.");
      return;
    }
    locating.current = true;
    setLocationMessage("현재 위치를 확인하고 있어요…");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        locating.current = false;
        const position: [number, number] = [coords.latitude, coords.longitude];
        setCurrentPosition(position);
        setListScope("area");
        mapRef.current?.setView(position, 14);
        setLocationMessage(`파란 점이 내 위치예요 · 위치 오차 약 ${Math.round(coords.accuracy)}m`);
      },
      (error) => {
        locating.current = false;
        setLocationMessage(error.code === 1
          ? "위치 권한이 꺼져 있어요. 지도를 움직여 장소를 찾거나 브라우저 설정에서 허용해 주세요."
          : "현재 위치를 확인하지 못했어요. 지도를 움직여 장소를 확인할 수 있어요.");
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
    );
  }, []);
  const handleMapReady = useCallback((controller: RestaurantMapController | null) => {
    mapRef.current = controller;
    if (controller) locateMe();
  }, [locateMe]);
  const selectMapRestaurant = (id: number) => {
    const item = restaurants.find((restaurant) => restaurant.id === id);
    if (item) {setSelected(item);if(showPanel) hidePanel();}
  };
  const searchPlace = async (value = query, fallbackAddress = "") => {
    if (!value.trim()) return;
    setSearching(true);
    setSearchMessage("장소를 검색하고 있어요…");
    try {
      const requestPlaces = async (keyword: string) => {
        const response = await fetch(
          `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/api/place-search?q=${encodeURIComponent(keyword.trim())}&limit=8`,
        );
        if (!response.ok) throw new Error("search failed");
        return (await response.json()) as PlaceSearchResult[];
      };
      const searchValues = [value, fallbackAddress]
        .flatMap((keyword) => {
          const cleaned = keyword
            .replace(/^\s*(도로명|지번|주소)\s*/i, "")
            .replace(/\s+/g, " ")
            .trim();
          const addressOnly = likelyRestaurantLocationQuery(cleaned);
          return [cleaned, addressOnly];
        })
        .filter((keyword, index, all) => keyword && all.indexOf(keyword) === index);
      let places: PlaceSearchResult[] = [];
      let matchedSearchValue = "";
      for (const searchValue of searchValues) {
        places = await requestPlaces(searchValue);
        if (places.length) {
          matchedSearchValue = searchValue;
          break;
        }
      }
      setResults(places);
      if (places.length) setSearchMessage(matchedSearchValue !== value.trim()
        ? `주소에서 상호명을 빼고 '${matchedSearchValue}'로 다시 찾아 ${places.length}개의 결과가 나왔어요.`
        : `${places.length}개의 검색 결과가 있어요. 정확한 장소를 선택하세요.`);
      else {
        setSearchMessage("검색 결과가 없어요. 주소를 입력하거나 지도에서 직접 찾아보세요.");
        setOcrStatus("검색 결과가 없어요. 상호명 뒤에 동네나 주소를 함께 적어 다시 검색해 주세요.");
      }
    } catch {
      setSearchMessage("검색 연결에 실패했어요. 잠시 후 다시 검색하거나 지도에서 직접 찾아보세요.");
    } finally {
      setSearching(false);
    }
  };
  const chooseResult = (result: PlaceSearchResult) => {
    const resultName = result.display_name.split(",")[0].trim();
    const searchedByAddress = Boolean(likelyRestaurantLocationQuery(query));
    const chosenName = name.trim() || (!searchedByAddress ? resultName || query.trim() : "");
    setName(chosenName);
    setAddress(result.display_name);
    setLatitude(Number(result.lat));
    setLongitude(Number(result.lon));
    setResults([]);
    setSearchMessage("장소를 선택했어요.");
    mapRef.current?.setView([Number(result.lat), Number(result.lon)], 16);
  };
  const detachMapPickHandler = () => {
    const map = mapRef.current;
    if (map && mapPickHandlerRef.current) map.off("click", mapPickHandlerRef.current);
    mapPickHandlerRef.current = null;
  };
  const openRestaurantOverlay = () => {
    if (!restaurantOverlayHistoryRef.current) {
      window.history.pushState(assistantHistoryState({ personalAssistantOverlay: "restaurant" }), "");
      restaurantOverlayHistoryRef.current = true;
    }
    setEditorOpen(true);
  };
  const closeRestaurantOverlay = () => {
    if (restaurantOverlayHistoryRef.current) {
      window.history.back();
      return;
    }
    detachMapPickHandler();
    setMapPicking(false);
    setEditorOpen(false);
  };
  useEffect(() => {
    const closeOnBack = (event: PopStateEvent) => {
      // Returning from a nested preview belongs to the editor, not the map.
      if (event.state?.personalAssistantOverlay === "restaurant-preview") return;
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
        previewClosingRef.current = false;
        setScreenshotPreview(null);
        setEditorOpen(true);
        window.requestAnimationFrame(() => previewTriggerRef.current?.focus());
        return;
      }
      if (event.state?.personalAssistantOverlay === "restaurant") {
        restaurantOverlayHistoryRef.current = true;
        setEditorOpen(true);
        return;
      }
      const panel=event.state?.personalAssistantOverlay==="map-list";
      setFullMap(panel || event.state?.personalAssistantOverlay==="full-map");
      setShowPanel(panel);
      if (!restaurantOverlayHistoryRef.current) return;
      restaurantOverlayHistoryRef.current = false;
      detachMapPickHandler();
      setMapPicking(false);
      setEditorOpen(false);
    };
    window.addEventListener("popstate", closeOnBack);
    return () => window.removeEventListener("popstate", closeOnBack);
  }, []);
  const finishMapPick = (pickedLatitude: number, pickedLongitude: number, pickedAddress = "지도에서 직접 지정한 위치") => {
    detachMapPickHandler();
    setLatitude(pickedLatitude);
    setLongitude(pickedLongitude);
    setName((current) => current.trim() || query.trim());
    setAddress(pickedAddress);
    setResults([]);
    setMapPicking(false);
    setEditorOpen(true);
    setOcrStatus("지도에서 위치를 지정했어요. 상호명과 장소 종류를 확인한 뒤 저장하세요.");
    if (pickedAddress !== "지도에서 직접 지정한 위치") return;
    void fetch(
      `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/api/place-search?lat=${pickedLatitude}&lon=${pickedLongitude}`,
    )
      .then((response) => response.ok ? response.json() : null)
      .then((place: { display_name?: string } | null) => {
        if (place?.display_name) setAddress(place.display_name);
      })
      .catch(() => undefined);
  };
  const pickPlaceOnMap = () => {
    const map = mapRef.current;
    if (!map) {
      window.alert("지도를 불러오는 중이에요. 잠시 후 다시 눌러 주세요.");
      return;
    }
    detachMapPickHandler();
    setMapSearchQuery(query.trim());
    setMapSearchResults([]);
    setMapSearchMessage("상호명이나 주소로 검색하거나 지도를 움직여 위치를 누르세요.");
    setEditorOpen(false);
    setMapPicking(true);
    const handler = ({ latlng }: { latlng: { lat: number; lng: number } }) => finishMapPick(latlng.lat, latlng.lng);
    mapPickHandlerRef.current = handler;
    map.on("click", handler);
    window.setTimeout(() => map.invalidateSize(), 50);
  };
  const searchInsideMap = async () => {
    const keyword = mapSearchQuery.trim();
    if (!keyword) return;
    setMapSearching(true);
    setMapSearchMessage("지도에서 검색하고 있어요…");
    try {
      const bounds = mapRef.current?.getBounds();
      const viewbox = bounds
        ? `${bounds.getWest()},${bounds.getNorth()},${bounds.getEast()},${bounds.getSouth()}`
        : "";
      const response = await fetch(
        `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/api/place-search?q=${encodeURIComponent(keyword)}&limit=20&bounded=1&viewbox=${encodeURIComponent(viewbox)}`,
      );
      if (!response.ok) throw new Error("map search failed");
      const places = (await response.json()) as PlaceSearchResult[];
      setMapSearchResults(places);
      setMapSearchMessage(places.length
        ? `현재 지도 화면 안에서 ${places.length}개의 결과를 찾았어요.`
        : "현재 지도 화면 안에는 결과가 없어요. 지도를 해당 지역으로 옮긴 뒤 다시 검색하거나 도로명 주소를 입력하세요.");
      if (places[0]) mapRef.current?.setView([Number(places[0].lat), Number(places[0].lon)], 16);
    } catch {
      setMapSearchMessage("검색 연결에 실패했어요. 잠시 후 다시 시도해 주세요.");
    } finally {
      setMapSearching(false);
    }
  };
  const resetFields = () => {
    setEditingId(null); setQuery(""); setResults([]); setSearchMessage(""); setName(""); setAddress("");
    setLatitude(null); setLongitude(null); setCategory("한식"); setTags(""); setMemo(""); setMapUrl(""); setRating(0); setVisited(false); setRevisit(false); setOcrStatus("");
  };
  const openNew = () => {
    resetFields();
    setCategory(extraPlaces.find(x=>x.id===placeType)?.id ?? (placeType==="카페"?"카페·디저트":placeType==="맛집"?(filter==="전체"?"한식":filter):"기타 장소"));
    setActiveBulkId(null);openRestaurantOverlay();
  };
  const openEdit = (restaurant: Restaurant) => {
    const oldLinkMemo = restaurant.memo.match(/^지도 공유 링크:\s*(https:\/\/\S+)\s*$/);
    setEditingId(restaurant.id); setQuery(restaurant.name); setName(restaurant.name);
    setAddress(restaurant.address); setLatitude(restaurant.latitude); setLongitude(restaurant.longitude);
    setCategory(restaurant.category); setTags(restaurant.tags.join(", "));
    setMemo(oldLinkMemo ? "" : restaurant.memo); setMapUrl(restaurant.mapUrl || oldLinkMemo?.[1] || "");
    setRating(Math.min(5, Math.max(0, Math.round((restaurant.rating ?? 0) * 2) / 2))); setVisited(restaurant.visited);setRevisit(!!restaurant.revisit); setResults([]); setOcrStatus(""); openRestaurantOverlay();
  };
  const saveRestaurant = () => {
    if (!name.trim() || !address.trim() || latitude === null || longitude === null || !Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
      window.alert("장소 이름을 입력하고 검색 또는 지도에서 위치를 선택해 주세요.");
      return;
    }
    const value = {
      name: name.trim(), address, latitude, longitude, category,
      tags: tags.split(/[,#]/).map((tag) => tag.trim()).filter(Boolean),
      sourceUrl: editingId !== null ? restaurants.find((item) => item.id === editingId)?.sourceUrl : activeBulkId !== null ? bulkItems.find((item) => item.id === activeBulkId)?.confirmed?.sourceUrl : undefined,
      sourceAttribution: editingId !== null ? restaurants.find((item) => item.id === editingId)?.sourceAttribution : activeBulkId !== null ? bulkItems.find((item) => item.id === activeBulkId)?.confirmed?.sourceAttribution : undefined,
      memo: memo.trim(), mapUrl: mapUrl || undefined, rating: rating || undefined, visited:visited||revisit, revisit,
    };
    if (activeBulkId !== null) {
      setBulkItems((current) => current.map((item) => item.id === activeBulkId
        ? { ...item, name: value.name, address: value.address, status: "confirmed", confirmed: value }
        : item));
      setActiveBulkId(null);
      resetFields();
      setOcrStatus("이 장소를 확인했어요. ‘확인한 맛집 모두 등록’을 누르면 한 번에 저장돼요.");
      return;
    }
    const added={id:Date.now(),...value,createdAt:new Date().toISOString()};
    setRestaurants((current) => editingId === null
      ? [added, ...current]
      : current.map((item) => item.id === editingId ? { ...item, ...value } : item));
    if (editingId !== null)
      setSelected((current) => current?.id === editingId ? { ...current, ...value } : current);
    if(placeType!=="모든 장소" && !(placeType==="카페"&&value.category==="카페·디저트"))setPlaceType(placeGroup(value.category));
    setSavedSearch("");
    if(editingId===null) {setSelected(added);mapRef.current?.setView([latitude,longitude],16);}
    if (visitFilter!=="전체" || filter!=="전체") {
      if ((visitFilter==="가볼 곳" && value.visited) || (visitFilter==="가본 곳" && !value.visited) || (visitFilter==="재방문 희망" && !value.revisit)) setVisitFilter("전체");
      if(filter!=="전체" && value.category!==filter && !value.tags.includes(filter)) setFilter("전체");
    }
    closeRestaurantOverlay();
  };
  const registerConfirmedBatch = () => {
    if (registeringBatch.current) return;
    const confirmed = bulkItems.filter((item) => item.status === "confirmed" && item.confirmed);
    if (!confirmed.length) return;
    registeringBatch.current = true;
    const normalized = (value: string) => value.replace(/[\s,·-]/g, "").toLowerCase();
    const seen = new Set(restaurants.map((item) => `${normalized(item.name)}|${normalized(item.address)}`));
    const additions: Restaurant[] = [];
    let nextId = Math.max(Date.now(), ...restaurants.map((item) => item.id + 1));
    for (const item of confirmed) {
      const value = item.confirmed!;
      const key = `${normalized(value.name)}|${normalized(value.address)}`;
      const samePlace = [...restaurants, ...additions].some((saved) =>
        (value.sourceUrl && saved.sourceUrl === value.sourceUrl) ||
        (restaurantNameMatches(saved.name, value.name) && Boolean(roadIdentity(value.address)) &&
          roadIdentity(saved.address) === roadIdentity(value.address) &&
          distanceKm([saved.latitude, saved.longitude], [value.latitude, value.longitude]) < .05));
      if (seen.has(key) || samePlace) continue;
      seen.add(key);
      additions.push({ ...value, id: nextId++, createdAt: new Date().toISOString() });
    }
    setRestaurants((current) => [...additions, ...current]);
    const finished = new Set(confirmed.map((item) => item.id));
    setBulkItems((current) => current.filter((item) => !finished.has(item.id)));
    if (activeBulkId !== null && finished.has(activeBulkId)) { setActiveBulkId(null); resetFields(); }
    setOcrStatus(`${additions.length}곳 등록 · 중복 ${confirmed.length - additions.length}곳 제외. 확인 전인 캡처는 목록에 남겨 두었어요.`);
    window.setTimeout(() => { registeringBatch.current = false; }, 0);
  };
  const inferPlaceCategory = (place: RestaurantCandidate): Exclude<RestaurantCategory, "전체"> =>
    /국밥|해장국/.test(place.name) ? "국밥" : /김밥/.test(place.name) ? "치킨·분식" : /버거/.test(place.name) ? "양식" :
    /중식|중국/.test(place.category) ? "중식" : /일식/.test(place.category) ? "일식" : /커피|카페/.test(place.category) ? "카페·디저트" : /분식/.test(place.category) ? "치킨·분식" : "기타";
  const candidateValue = (place: RestaurantCandidate): Omit<Restaurant, "id" | "createdAt"> => ({
    name: place.name, address: place.address, latitude: place.latitude, longitude: place.longitude,
    category: inferPlaceCategory(place),
    tags: [], memo: "", visited: false, sourceUrl: place.sourceUrl, sourceAttribution: place.sourceAttribution,
  });
  const identifyScreenshot = useCallback(async (item: RestaurantImportItem, nameOnly = false) => {
    if (!item.name.trim()) return { ...item, status: "needs-review" as const, message: "상호명을 읽지 못했어요. 이름을 입력해 다시 확인하세요." };
    try {
      const response = await fetch(`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/api/restaurant-identify`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: item.name.trim(), address: nameOnly ? item.address ?? "" : item.lookupAddress ?? item.address ?? "", nameOnly }),
      });
      if (!response.ok) throw new Error("provider unavailable");
      const data = await response.json() as { verified: RestaurantCandidate | null; candidates: RestaurantCandidate[]; addressSearched?: boolean; addressSearchFailed?: boolean; noRegionalCandidates?: boolean };
      if(searchRegion.trim()) {
        const matches=(candidate:RestaurantCandidate)=>regionMatches(searchRegion.trim(),candidate.address);
        if(data.verified && !matches(data.verified)) data.verified=null;
        data.candidates=data.candidates.filter(matches);
        if(!data.candidates.length && !data.verified) data.noRegionalCandidates=true;
      }
      if (data.verified) {
        const place = data.verified;
        const registrationName = /^\s*(?:\(주\)|㈜|주식회사)/.test(place.name) ? item.name.trim() : place.name;
        return { ...item, name: registrationName, address: place.address, status: "confirmed" as const,
          confirmed: { name: registrationName, address: place.address, latitude: place.latitude, longitude: place.longitude,
            category: (/국밥|해장국/.test(place.name) ? "국밥" : /김밥/.test(place.name) ? "치킨·분식" : /버거/.test(place.name) ? "양식" : /중식|중국/.test(place.category) ? "중식" : /일식/.test(place.category) ? "일식" : /커피|카페/.test(place.category) ? "카페·디저트" : /분식/.test(place.category) ? "치킨·분식" : "기타") as Exclude<RestaurantCategory, "전체">,
            tags: [], memo: "", visited: false, sourceUrl: place.sourceUrl, sourceAttribution: place.sourceAttribution },
          candidates: [], message: data.addressSearched ? "주소로 지점을 추가 검색해 상호명·건물번호까지 확인했어요." : "상호명·주소 대조 완료" };
      }
      return { ...item, status: "needs-review" as const, confirmed: undefined,
        candidates: data.candidates.filter((place) => place.open).slice(0, 10), message: data.noRegionalCandidates ? "입력한 지역에서 후보를 찾지 못했어요. 다른 지역은 표시하지 않아요. 상호명·주소를 수정해 다시 검색하세요." : nameOnly ? "입력한 지역 안에서 상호명으로 다시 검색했어요. 올바른 장소를 선택하세요." : data.addressSearchFailed ? "주소 추가 검색을 완료하지 못했어요. 같은 지역의 후보를 확인하거나 다시 검색하세요." : "주소에 가까운 동일 상호 후보를 표시했어요. 건물번호까지 일치하지 않으면 직접 확인해 주세요." };
    } catch {
      return { ...item, status: "needs-review" as const, confirmed: undefined, candidates: [], message: "검색 서비스에 연결하지 못했어요. 다시 확인할 수 있어요." };
    }
  }, [searchRegion]);
  const retryScreenshot = async (item: RestaurantImportItem, withAddress = false) => {
    if (identifying || readingScreenshots.current || !item.name.trim()) return;
    setIdentifying(true);
    setBulkItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, candidates: [], message: withAddress ? "주소로 동일 상호의 지점을 좁히는 중…" : "수정한 상호명으로 검색 중…" } : entry));
    try {
      const result = await identifyScreenshot(withAddress ? { ...item, lookupAddress: undefined } : item, !withAddress);
      setBulkItems((current) => current.map((entry) => entry.id === item.id ? result : entry));
    } finally { setIdentifying(false); }
  };
  const identifyPending = async () => {
    if (identifying || readingScreenshots.current) return;
    setIdentifying(true);
    try {
      const pending = bulkItems.filter((item) => item.status !== "confirmed");
      for (let index = 0; index < pending.length; index++) {
        setOcrStatus(`${index + 1}/${pending.length}곳 이름·주소 확인 중…`);
        const result = await identifyScreenshot(pending[index]);
        setBulkItems((current) => current.map((entry) => entry.id === result.id ? result : entry));
        if (index < pending.length - 1) await new Promise((resolve) => window.setTimeout(resolve, 1100));
      }
      setOcrStatus("자동 확인이 끝났어요. 확인한 맛집을 한 번에 등록할 수 있어요.");
    } finally { setIdentifying(false); }
  };
  const readScreenshots = useCallback(async (files: File[]) => {
    if (!files.length || readingScreenshots.current) return;
    readingScreenshots.current = true;
    setIdentifying(true);
    const startedAt = Date.now();
    const queued = files.map((file, index) => ({
      id: startedAt + index,
      fileName: file.name,
      imageFile: file,
      name: "",
      status: "processing" as const,
    }));
    setBulkItems((current) => [...current, ...queued]);
    setOcrStatus(`${files.length}장의 상호명을 차례로 읽고 있어요. 화면을 닫지 마세요.`);
    try {
      await loadTesseract();
      let processingIndex = 0;
      const worker = window.Tesseract?.createWorker
        ? await window.Tesseract.createWorker("kor", 1, {
            logger: (message) => {
              if (message.status === "recognizing text")
                setOcrStatus(`${processingIndex + 1}/${files.length}장 인식 중 · ${Math.round((message.progress ?? 0) * 100)}%`);
            },
          })
        : null;
      await worker?.setParameters?.({ tessedit_pageseg_mode: "6" });
      for (let index = 0; index < files.length; index += 1) {
        processingIndex = index;
        const file = files[index];
        const item = queued[index];
        try {
          let recognizedText = "";
          let titleText = "";
          const image = worker ? await createImageBitmap(file) : null;
          try {
            if (worker && image && image.height > image.width * 1.6) {
              const readRegion = async (left: number, top: number, width: number, height: number, mode: string) => {
                const canvas = document.createElement("canvas");
                canvas.width = Math.round(image.width * width * 3); canvas.height = Math.round(image.height * height * 3);
                const context = canvas.getContext("2d");
                if (!context) throw new Error("image unavailable");
                context.drawImage(image, image.width * left, image.height * top, image.width * width, image.height * height, 0, 0, canvas.width, canvas.height);
                const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
                for (let p = 0; p < pixels.data.length; p += 4) {
                  const gray = pixels.data[p] * .299 + pixels.data[p + 1] * .587 + pixels.data[p + 2] * .114;
                  const corrected = Math.min(255, Math.max(0, (gray - 220) * 1.5 + 220));
                  pixels.data[p] = pixels.data[p + 1] = pixels.data[p + 2] = corrected;
                }
                context.putImageData(pixels, 0, 0);
                const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error("image unavailable")), "image/png"));
                await worker.setParameters?.({ tessedit_pageseg_mode: mode });
                return (await worker.recognize(new File([blob], "ocr-region.png", { type: "image/png" }))).data.text;
              };
              titleText = await readRegion(.04, .526, .73, .048, "7");
              const detailText = await readRegion(.02, .60, .96, .165, "11");
              if (!likelyRestaurantName(titleText) || titleText.trim().length < 3)
                titleText += `\n${await readRegion(.16, .059, .37, .041, "7")}`;
              recognizedText = `${titleText}\n${detailText}`;
              if (!likelyRestaurantName(titleText)) {
                await worker.setParameters?.({ tessedit_pageseg_mode: "11" });
                recognizedText += `\n${(await worker.recognize(file)).data.text}`;
              }
            } else {
              recognizedText = (worker ? await worker.recognize(file) : await window.Tesseract?.recognize(file, "kor"))?.data.text ?? "";
            }
          } finally { image?.close(); }
          const candidate = likelyRestaurantName(titleText) || likelyRestaurantName(recognizedText);
          const addressCandidate = likelyRestaurantAddress(recognizedText);
          const lot = recognizedText.match(/[가-힣]+(?:동|읍|면|리)\s*\d+(?:-\d+)?/)?.[0] ?? "";
          const region = recognizedText.match(/(서울|부산|대구|인천|광주|대전|울산|세종|제주)(?:광역시|특별시)?\s*([가-힣]{1,6}(?:구|군))/)?.[0] ?? "";
          setOcrStatus(`${index + 1}/${files.length}장 · 검색으로 상호명·주소 대조 중…`);
          const identified = await identifyScreenshot({ ...item, name: candidate, address: addressCandidate || `${region} ${lot}`.trim(), lookupAddress: `${region} ${addressCandidate} ${lot}`.trim(), status: "needs-review" });
          setBulkItems((current) => current.map((entry) => entry.id === item.id ? identified : entry));
          if (index < files.length - 1) await new Promise((resolve) => window.setTimeout(resolve, 1100));
        } catch {
          setBulkItems((current) => current.map((entry) => entry.id === item.id
            ? { ...entry, status: "needs-review" }
            : entry));
        }
      }
      await worker?.terminate();
      setOcrStatus("인식·검색 확인이 끝났어요. 확인된 맛집은 한 번에 등록하고, 확인 필요 항목만 살펴보세요.");
    } catch {
      setBulkItems((current) => current.map((entry) => queued.some((item) => item.id === entry.id)
        ? { ...entry, status: "needs-review" }
        : entry));
      setOcrStatus("자동 인식을 불러오지 못했어요. 각 칸에 상호명을 직접 입력할 수 있어요.");
    } finally {
      readingScreenshots.current = false;
      setIdentifying(false);
    }
  }, [identifyScreenshot]);
  const checkBulkItem = (item: RestaurantImportItem) => {
    if (!item.name.trim()) return;
    resetFields();
    setActiveBulkId(item.id);
    setQuery(item.name.trim());
    setName(item.name.trim());
    setAddress(item.address ?? "");
    if (item.confirmed) {
      const value = item.confirmed;
      setLatitude(value.latitude); setLongitude(value.longitude); setCategory(value.category);
      setTags(value.tags.join(", ")); setMemo(value.memo); setMapUrl(value.mapUrl ?? "");
      setRating(value.rating ?? 0); setVisited(value.visited);setRevisit(!!value.revisit);
      return;
    }
    setCategory("기타");
    setOcrStatus("검색 결과에서 정확한 장소를 선택한 뒤 저장하세요.");
    void searchPlace(item.name.trim(), item.address ?? "");
  };

  useEffect(() => {
    if (!sharedFiles.length || handledSharedFiles.current === sharedFiles) return;
    handledSharedFiles.current = sharedFiles;
    resetFields();
    setActiveBulkId(null);
    openRestaurantOverlay();
    void readScreenshots(sharedFiles).finally(clearSharedFiles);
  }, [sharedFiles, clearSharedFiles, readScreenshots]);

  useEffect(() => {
    if (!sharedPlace) return;
    const parsed = parseSharedRestaurantPlace(sharedPlace);
    let cancelled = false;
    // 공유 대상이 바뀔 때 편집기를 새 장소 상태로 초기화한다.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    resetFields();
    setActiveBulkId(null);
    openRestaurantOverlay();
    setName(parsed.name);
    setQuery(parsed.name || parsed.address);
    setAddress(parsed.address);
    setMapUrl(parsed.url);
    setOcrStatus("지도 공유 링크에서 상호명과 정확한 위치를 확인하고 있어요…");
    void resolveSharedMapPlace(parsed.url).then((resolved) => {
      if (cancelled) return;
      const resolvedName = resolved?.name || parsed.name;
      const resolvedAddress = resolved?.address || parsed.address;
      setName(resolvedName);
      setQuery(resolvedAddress || resolvedName);
      setAddress(resolvedAddress);
      if (resolved?.latitude !== null && resolved?.latitude !== undefined &&
          resolved.longitude !== null && resolved.longitude !== undefined) {
        setLatitude(resolved.latitude);
        setLongitude(resolved.longitude);
        mapRef.current?.setView([resolved.latitude, resolved.longitude], 17);
        setSearchMessage("네이버지도에서 정확한 장소를 가져왔어요.");
        setOcrStatus("상호명·주소·정확한 위치를 가져왔어요. 장소 종류를 확인하고 저장하세요.");
      } else {
        setOcrStatus(resolvedName
          ? "지도에서 공유한 장소예요. 검색 결과에서 위치를 선택해 주세요."
          : "공유된 장소 이름을 확인하고 위치를 선택해 주세요.");
        if (resolvedAddress) void searchPlace(resolvedAddress);
        else if (resolvedName) void searchPlace(resolvedName);
      }
      clearSharedPlace();
    });
    return () => { cancelled = true; };
    // searchPlace는 편집기 상태를 닫아 캡처한 현재 공유 장소만 처리한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharedPlace, clearSharedPlace]);

  return (
    <>
      <PageHeader title="내 장소" action="＋" onAction={openNew} />
      <div className="place-type">
        <select aria-label="장소 분류" value={placeType} onChange={e=>{
          setPlaceType(e.target.value);setFilter("전체");setSavedSearch("");setSelected(null);setVisitFilter("전체");
        }}>
          {["맛집","카페",...extraPlaces.map(x=>x.id),"모든 장소"].map(g=><option key={g}>{g}</option>)}
        </select>
        <span>{filteredRestaurants.length}곳</span>
        <button onClick={()=>document.querySelector(".restaurant-list")?.scrollIntoView({block:"start"})}>목록 보기 ↓</button>
      </div>
      <section className="restaurant-toolbar" hidden={placeType!=="맛집"}>
        <div className="restaurant-filter" aria-label="음식 종류 필터">
          {restaurantCategories.map((item) => (
            <button className={filter === item.id ? "selected" : ""} onClick={() => {setFilter(item.id);setSelected(null);}} key={item.id}>
              <span>{item.icon}</span><small>{item.id}</small>
            </button>
          ))}
        </div>
      </section>
      {!fullMap && <div className="map-mode">{visitControls}<button onClick={switchFullMap} aria-label="지도 전체화면">⛶ 확대</button></div>}
      <section className={`restaurant-map-card ${mapPicking ? "map-picking" : fullMap?"expanded-map":""}`}>
        {fullMap && !mapPicking && <div className="map-mode">
          {visitControls}<button aria-label="전체화면 닫기" onClick={switchFullMap}>× 닫기</button>
        </div>}
        <div ref={mapElement}><RestaurantVectorMap restaurants={filteredRestaurants} position={currentPosition}
          selectedId={selected?.id} picking={mapPicking} onSelect={selectMapRestaurant}
          onBounds={setMapBounds} onReady={handleMapReady} /></div>
        {mapPicking ? (
          <section className="map-pick-panel">
            <header><strong>가게 위치 찾기</strong><button onClick={() => { detachMapPickHandler(); setMapPicking(false); setEditorOpen(true); }}>×</button></header>
            <div className="map-pick-search"><input value={mapSearchQuery} onChange={(event) => setMapSearchQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void searchInsideMap(); }} placeholder="상호명 또는 도로명 주소" autoFocus /><button onClick={() => void searchInsideMap()} disabled={mapSearching}>{mapSearching ? "검색 중" : "검색"}</button></div>
            <p>{mapSearchMessage}</p>
            {mapSearchResults.length > 0 && <div className="map-pick-results">{mapSearchResults.map((result) => <button key={`${result.lat}-${result.lon}`} onClick={() => finishMapPick(Number(result.lat), Number(result.lon), result.display_name)}><strong>{result.display_name.split(",")[0]}</strong><small>{result.display_name}</small></button>)}</div>}
          </section>
        ) : (
          <><button className="locate-me" onClick={locateMe}>◎ 내 위치</button>
            {fullMap?<button className="restaurant-add-map" onClick={openPanel}>목록 {visibleRestaurants.length}곳</button>:<button className="restaurant-add-map" onClick={openNew}>＋ 장소 등록</button>}</>
        )}
        {selected && !mapPicking && <div className="restaurant-map-preview">
          <button onClick={() => {if(fullMap) openPanel();else selectedCard.current?.scrollIntoView({ behavior: "smooth", block: "center" });}}>
            <strong>{selected.name}</strong><small>{currentPosition ? `${formatDistance(selected)} · ` : ""}상세 정보 보기 ›</small>
          </button>
          <button aria-label="선택 해제" onClick={() => setSelected(null)}>×</button>
        </div>}
      </section>
      <div className={fullMap?"places-panel":"places-inline"} hidden={fullMap && !showPanel}>
      {fullMap && <div className="panel-top"><strong>{filter} · {visitFilter} · {visibleRestaurants.length}곳</strong><button onClick={hidePanel}>지도로 돌아가기</button></div>}
      <p className="restaurant-location-status" role="status">{locationMessage}</p>
      {selected && (
        <section className="restaurant-selected-card" ref={selectedCard} aria-label="선택한 장소 정보">
          <button className="restaurant-card-close" aria-label="장소 정보 닫기" onClick={() => setSelected(null)}>×</button>
          <div className="restaurant-selected-icon">{categoryIcon(selected.category)}</div>
          <div className="restaurant-selected-details">
            <strong>{selected.name}</strong>
            <p className="restaurant-selected-rating">{selected.rating ? `★ ${selected.rating.toFixed(1)} / 5점` : "☆ 별점 없음"}</p>
            <p>{selected.category}{selected.tags.length ? ` · ${selected.tags.join(" · ")}` : ""}</p>
            <small>{selected.address}</small>
            {currentPosition && <p className="restaurant-distance">내 위치에서 {formatDistance(selected)}</p>}
            {selected.sourceUrl && <a className="restaurant-source" href={selected.sourceUrl} target="_blank" rel="noopener noreferrer">{selected.sourceAttribution || "장소 정보 출처"}</a>}
            {selected.memo && <p className="restaurant-selected-memo">📝 {selected.memo}</p>}
            <span className="restaurant-selected-visit">{selected.revisit?"★ 재방문 희망":selected.visited ? "✓ 이미 가본 곳" : "○ 가볼 곳"}</span>
          </div>
          <div className="restaurant-selected-actions">
            <button onClick={() => openRestaurantMap(selected)}>지도 열기</button>
            <button className="plain" onClick={() => openEdit(selected)}>수정</button>
          </div>
        </section>
      )}
      <section className="restaurant-list section-block">
        <div className="section-title"><h2>{listScope === "area" ? "지도 주변 장소" : "저장한 장소 전체"}</h2><span className="count">{visibleRestaurants.length}곳</span></div>
        <div className="restaurant-list-scope" aria-label="장소 목록 범위">
          <button className={listScope === "area" ? "active" : ""} onClick={() => setListScope("area")}>지도 주변</button>
          <button className={listScope === "all" ? "active" : ""} onClick={() => setListScope("all")}>전체 {filteredRestaurants.length}곳</button>
          <input type="search" aria-label="저장한 장소 검색" placeholder="장소 이름, 주소, 태그, 메모 검색" value={savedSearch} onChange={e=>setSavedSearch(e.target.value)} />
          <small>{listScope==="area" ? "현재 지도 범위" : "전체 지역"} · {filter}{currentPosition ? " · 가까운 순" : ""} · {visibleRestaurants.length}곳</small>
        </div>
        {visibleRestaurants.length ? visibleRestaurants.map((restaurant) => (
          <article key={restaurant.id}>
            <button className="restaurant-list-main" onClick={() => { setSelected(restaurant); if(showPanel) hidePanel(); mapRef.current?.setView([restaurant.latitude, restaurant.longitude], 16); if(!fullMap) mapElement.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }}>
              <span>{categoryIcon(restaurant.category)}</span>
              <div><strong>{restaurant.name}</strong><small>{currentPosition ? `${formatDistance(restaurant)} · ` : ""}{restaurant.rating ? `★ ${restaurant.rating} · ` : ""}{restaurant.revisit?"재방문 희망":restaurant.visited ? "가본 곳" : "가볼 곳"} · {restaurant.category}</small></div><b>›</b>
            </button>
            <button className="restaurant-naver" onClick={() => openRestaurantMap(restaurant)}>네이버지도</button>
          </article>
        )) : searchWords.length ? <div className="empty-memos"><strong>일치하는 장소가 없어요</strong><p>{listScope==="area"?"전체로 바꿔 다른 지역도 찾아보세요.":"장소 종류나 검색어를 바꿔보세요."}</p></div> : <div className="empty-memos"><strong>{listScope === "area" ? "이 지도 범위에 저장한 장소이 없어요" : "저장한 장소가 없어요"}</strong><p>{listScope === "area" ? "지도를 축소하거나 이동해 보세요. 전체 목록에서도 찾을 수 있어요." : "장소를 등록하면 지도와 목록에 표시돼요."}</p></div>}
      </section>
      </div>
      {editorOpen && (
        <div className="restaurant-editor-overlay" role="dialog" aria-modal="true" aria-label="장소 등록" inert={screenshotPreview ? true : undefined}>
          <section className="restaurant-editor">
            <header><div><p className="eyebrow">내 장소</p><h2>{editingId === null ? "장소 등록" : "장소 수정"}</h2></div><button onClick={closeRestaurantOverlay}>×</button></header>
            <label>검색 지역 · 캡처 후보 필터
              <select value={searchRegion} disabled={identifying} onChange={e=>{
                setSearchRegion(e.target.value);
                setBulkItems(rows=>rows.map(x=>x.status==="confirmed"?x:{...x,candidates:[],message:"지역 변경 · 다시 검색하세요."}));
              }}>
                <option value="">전체 지역</option>
                {["울산","부산","제주","서울","대구","인천","광주","대전","세종","경기","강원","충북","충남","전북","전남","경북","경남"].map(region=><option key={region}>{region}</option>)}
              </select>
              <small>선택한 시·도의 검색 결과만 표시합니다. 확정한 장소는 유지됩니다.</small>
            </label>
            <div className="restaurant-import-actions">
              <button disabled={identifying} onClick={() => fileInput.current?.click()}>▣ 지도 캡처 여러 장 가져오기</button>
              <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={(event) => { const files = Array.from(event.target.files ?? []); if (files.length) void readScreenshots(files); event.target.value = ""; }} />
            </div>
            <p className="share-target-guide">
              네이버지도·카카오맵에서 장소를 연 뒤 <strong>공유 → 나의 비서</strong>를
              누르면 상호명·주소·링크를 가져와요. 갤러리 사진 여러 장도 같은 방법으로 가져올 수 있어요.
            </p>
            {ocrStatus && <p className="ocr-status">{ocrStatus}</p>}
            {bulkItems.length > 0 && (
              <section className="restaurant-import-queue">
                <div><strong>캡처 일괄 등록</strong><span>확인 {bulkItems.filter((item) => item.status === "confirmed").length} / {bulkItems.length}장</span></div>
                {bulkItems.map((item, index) => (
                  <article className={activeBulkId === item.id ? "active" : ""} key={item.id}>
                    <span>{index + 1}</span>
                    <div>
                      {item.imageFile && <button className="restaurant-candidate" onClick={(event) => openScreenshotPreview(item, event.currentTarget)}>📷 원본 보기</button>}
                      <input
                        value={item.name}
                        onChange={(event) => setBulkItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, name: event.target.value, status: "needs-review", confirmed: undefined, candidates: [], message: "수정한 상호명으로 재검색하세요." } : entry))}
                        placeholder={item.status === "processing" ? "상호명 인식 중…" : "상호명을 직접 입력"}
                        disabled={identifying || item.status === "processing" || activeBulkId === item.id}
                        aria-label={`${index + 1}번 캡처 상호명`}
                      />
                      <input value={item.address ?? ""} placeholder="주소 인식 결과 · 틀리면 수정" aria-label={`${index + 1}번 캡처 주소`} disabled={identifying || item.status === "processing" || activeBulkId === item.id} onChange={(event) => setBulkItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, address: event.target.value, lookupAddress: undefined, status: "needs-review", confirmed: undefined, candidates: [], message: "수정한 내용으로 다시 검색하세요." } : entry))} />
                      {item.message && <small>{item.message}</small>}
                      <button className="restaurant-candidate" onClick={() => void retryScreenshot(item, true)} disabled={identifying || item.status === "processing" || !item.name.trim() || !item.address?.trim() || activeBulkId !== null}>주소로 지점 좁히기</button>
                      <small>동일 상호가 여러 곳이면 주소에 시·구와 도로명·건물번호를 입력하세요.</small>
                      <a className="restaurant-candidate" href={`https://search.naver.com/search.naver?where=blog&query=${encodeURIComponent(`${item.name} ${item.address ?? ""}`)}`} target="_blank" rel="noopener noreferrer">블로그에서 상호·주소 확인</a>
                      <a className="restaurant-candidate" href={`https://search.naver.com/search.naver?query=${encodeURIComponent(`${item.name} ${item.address ?? ""}`)}`} target="_blank" rel="noopener noreferrer">인터넷에서 상호·주소 확인</a>
                      {!identifying && item.candidates?.map((place) => <button className="restaurant-candidate" key={place.sourceUrl} onClick={() => {
                        setBulkItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, name: place.name, address: place.address, confirmed: candidateValue(place), status: "confirmed", candidates: [], message: place.originalCoordinates ? "선택한 장소 확인 완료" : "선택한 주소로 위치를 추정했어요. 등록 후 지도에서 확인하세요." } : entry));
                      }} disabled={activeBulkId !== null}><strong>{place.name}</strong><small>{place.address}</small>{!place.originalCoordinates && <small>주소 기준 추정 위치 · 지도에서 확인 필요</small>}<small>{place.sourceAttribution}</small></button>)}
                      <small>{item.fileName}{item.address ? ` · ${item.address}` : ""}{item.status === "needs-review" ? " · 장소 확인 필요" : item.status === "confirmed" ? " · 확인 완료 (등록 전)" : ""}</small>
                      <button className="restaurant-candidate" onClick={() => checkBulkItem(item)} disabled={identifying || item.status === "processing" || !item.name.trim() || activeBulkId !== null}>직접 위치 선택·상세 수정</button>
                    </div>
                    <button onClick={() => void retryScreenshot(item)} disabled={identifying || item.status === "processing" || !item.name.trim() || activeBulkId !== null}>이 이름으로 재검색</button>
                    <button className="queue-remove" aria-label="목록에서 제거" disabled={identifying || activeBulkId === item.id} onClick={() => setBulkItems((current) => current.filter((entry) => entry.id !== item.id))}>×</button>
                  </article>
                ))}
              </section>
            )}
            {bulkItems.length > 0 && editingId === null && <div className="restaurant-batch-actions">
              <p>확인된 항목만 먼저 등록할 수 있어요. 확인 필요 항목은 남겨 두며 다른 맛집의 등록을 막지 않아요.</p>
              {activeBulkId !== null && <button className="cancel" onClick={() => { setActiveBulkId(null); resetFields(); }}>캡처 목록으로 돌아가기</button>}
              <button onClick={() => void identifyPending()} disabled={identifying || bulkItems.every((item) => item.status === "confirmed")}>{identifying ? "인식·검색 확인 중…" : "확인 필요 항목 다시 검색"}</button>
              <small>검색 자료: 클라리오 플레이스 · 지방행정 인허가 공공데이터</small>
              <button onClick={registerConfirmedBatch} disabled={identifying || !bulkItems.some((item) => item.status === "confirmed") || bulkItems.some((item) => item.status === "processing")}>
                확인한 맛집 모두 등록 ({bulkItems.filter((item) => item.status === "confirmed").length}곳)
              </button>
              <button className="cancel" onClick={closeRestaurantOverlay}>닫기</button>
            </div>}
            {(bulkItems.length === 0 || activeBulkId !== null || editingId !== null) && <>
            <label>{activeBulkId !== null ? "이 캡처의 상호명" : "저장할 장소 이름"}<input value={name} onChange={(event) => setName(event.target.value)} placeholder="예: 모도리식탁" autoFocus /></label>
            <label>주소 또는 위치 검색<div className="restaurant-search-row"><input value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") void searchPlace(); }} placeholder="예: 옥현로46번길 9-12" /><button onClick={() => void searchPlace()} disabled={searching}>{searching ? "검색 중" : "검색"}</button></div></label>
            {searchMessage && <p className="restaurant-search-message">{searchMessage}</p>}
            {results.length > 0 && <div className="restaurant-search-results">{results.map((result) => <button onClick={() => chooseResult(result)} key={`${result.lat}-${result.lon}`}><strong>{result.display_name.split(",")[0]}</strong><small>{result.display_name}</small></button>)}</div>}
            {results.length === 0 && query.trim() && <button className="restaurant-map-pick" onClick={() => openNaverMap(query)}>네이버지도에서 이 이름 검색</button>}
            <button className="restaurant-map-pick" onClick={pickPlaceOnMap}>📍 지도에서 위치 직접 선택</button>
            {latitude !== null && longitude !== null && <div className="chosen-place-label"><strong>선택한 위치</strong><small>{address}</small></div>}
            <label>장소 종류<select value={category} onChange={(event) => setCategory(event.target.value as Exclude<RestaurantCategory, "전체">)}>{allPlaceKinds.filter((item) => item.id !== "전체").map((item) => <option key={item.id} value={item.id}>{item.icon} {item.id}</option>)}</select></label>
            <label>상세 태그<input value={tags} onChange={(event) => setTags(event.target.value)} placeholder="예) 바다 전망, 무료 주차" /></label>
            <label>내 별점<div className="restaurant-rating" role="group" aria-label="내 별점">
              <button type="button" className="rating-adjust" aria-label="별점 0.5점 내리기" onClick={() => setRating((current) => Math.max(0, current - 0.5))}>−</button>
              <div className="restaurant-rating-readout" aria-live="polite">
                <span className="restaurant-rating-stars">{[1, 2, 3, 4, 5].map((score) => <i className={rating >= score ? "full" : rating === score - 0.5 ? "half" : "empty"} key={score}>★</i>)}</span>
                <strong>{rating ? `${rating.toFixed(1)}점` : "미선택"}</strong>
              </div>
              <button type="button" className="rating-adjust" aria-label="별점 0.5점 올리기" onClick={() => setRating((current) => Math.min(5, current + 0.5))}>＋</button>
              {rating > 0 && <button type="button" className="rating-clear" onClick={() => setRating(0)}>지우기</button>}
            </div></label>
            <label>내 메모<textarea value={memo} onChange={(event) => setMemo(event.target.value)} rows={3} placeholder="먹고 싶은 메뉴, 주차 등" /></label>
            <label>방문 상태<select value={revisit?"재방문 희망":visited?"가본 곳":"가볼 곳"} onChange={e=>{setVisited(e.target.value!=="가볼 곳");setRevisit(e.target.value==="재방문 희망");}}>
              <option>가볼 곳</option><option>가본 곳</option><option>재방문 희망</option>
            </select></label>
            <footer>
              {editingId !== null && <button className="danger" onClick={() => { if (window.confirm("이 장소를 삭제할까요?")) { setRestaurants((current) => current.filter((item) => item.id !== editingId)); setSelected(null); closeRestaurantOverlay(); } }}>삭제</button>}
              <button className="cancel" onClick={() => { if (activeBulkId !== null) { setActiveBulkId(null); resetFields(); } else closeRestaurantOverlay(); }}>취소</button><button onClick={saveRestaurant}>{activeBulkId !== null ? "이 장소 확인 완료" : "저장"}</button>
            </footer>
            </>}
          </section>
        </div>
      )}
      {screenshotPreview && <section className="restaurant-capture-preview" role="dialog" aria-modal="true" aria-label="원본 보기">
        <header><strong>원본 보기</strong><button autoFocus onClick={closeScreenshotPreview}>닫고 수정하기</button></header>
        <div className="restaurant-capture-controls"><button aria-label="캡처 축소" disabled={previewZoom <= 1} onClick={() => setPreviewZoom((zoom) => Math.max(1, zoom - .5))}>−</button><span>{Math.round(previewZoom * 100)}%</span><button aria-label="캡처 확대" disabled={previewZoom >= 4} onClick={() => setPreviewZoom((zoom) => Math.min(4, zoom + .5))}>＋</button></div>
        <small>{screenshotPreview.fileName} · 확대 후 화면을 밀어 내용을 확인하세요.</small>
        <div className="restaurant-capture-image">
          {/* Original local files need a blob URL rather than image optimization. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={screenshotPreview.url} alt="인식에 사용한 원본 맛집 캡처" style={{ width: `${previewZoom * 100}%` }} />
        </div>
      </section>}
    </>
  );
}

type CareItem={id:number;title:string;group:string;due:string;months:number;lead:number;memo:string;done?:boolean;anchor?:number;history:{date:string;due:string}[]};
function validCareDate(s:string){
  return typeof s==="string" && /^\d{4}-\d\d-\d\d$/.test(s) && localDateKey(new Date(s+"T12:00:00"))===s;
}
function validCare(rows:CareItem[]){
  return Array.isArray(rows) && rows.every(x=>x && Number.isSafeInteger(x.id) && typeof x.title==="string" && typeof x.memo==="string" && typeof x.group==="string" && validCareDate(x.due) &&
    Number.isInteger(x.months) && x.months>=0 && x.months<=120 && Number.isInteger(x.lead) && x.lead>=0 && x.lead<=365 &&
    (x.done===undefined||typeof x.done==="boolean") && (x.anchor===undefined || (Number.isInteger(x.anchor)&&x.anchor>=1&&x.anchor<=31)) &&
    Array.isArray(x.history) && x.history.every(h=>h&&validCareDate(h.due)&&validCareDate(h.date))) && new Set(rows.map(x=>x.id)).size===rows.length;
}
function careDays(due:string,today:string){return Math.round((Date.parse(due)-Date.parse(today))/86400000);}
function careTime(row:CareItem,today:string){
  const n=careDays(row.due,today);
  return row.done?"완료":n===0?"오늘":n<0?(-n)+"일 지남":"D-"+n;
}
function nextCareDate(row:CareItem){
  const [year,month,day]=row.due.split("-").map(Number);
  const index=month-1+row.months;
  return localDateKey(new Date(year,index,Math.min(row.anchor??day,new Date(year,index+1,0).getDate()),12));
}
function CareView({rows,change,today}:{rows:CareItem[];change:React.Dispatch<React.SetStateAction<CareItem[]>>;today:string}){
  const [draft,setDraft]=useState<CareItem|null>(null);
  const [scope,setScope]=useState("진행 중");
  const [term,setTerm]=useState("");
  const shown=rows.filter(row=>(scope==="완료"?row.done:!row.done && (scope!=="알림" || careDays(row.due,today)<=row.lead)) &&
      [row.title,row.group,row.memo].join(" ").toLowerCase().includes(term.trim().toLowerCase())).sort((a,b)=>a.due.localeCompare(b.due));
  const edit=(item?:CareItem)=>{
    setDraft(item??{id:0,title:"",group:"자동차",due:today,months:0,lead:7,memo:"",history:[]});
    document.querySelector(".view-content")?.scrollTo(0,0);
  };
  const update=(item:CareItem)=>change(all=>all.map(r=>r.id===item.id?item:r));
  const finish=(row:CareItem)=>{
    const next=row.months?nextCareDate(row):"";
    if(next && !validCareDate(next)){window.alert("다음 날짜를 계산할 수 없어요. 예정일을 확인하세요.");return;}
    if(!window.confirm(row.title+" · "+row.due+" 일정을 완료할까요?"+(next?"\n다음 예정일 "+next:"")))return;
    update({...row,due:next||row.due,anchor:row.anchor??Number(row.due.slice(-2)),done:!next,history:[{date:today,due:row.due},...row.history]});
  };
  return <>
    <PageHeader title="생활 관리" action={draft?undefined:"＋"} onAction={()=>edit()}/>
    {draft?<form className="record-form" onSubmit={e=>{
      e.preventDefault();
      if(!draft.title.trim()||!validCareDate(draft.due))return;
      const item={...draft,id:draft.id||Date.now(),title:draft.title.trim()};
      if(draft.id)update(item);else change(all=>[item,...all]);
      setScope(item.done?"완료":"진행 중");setTerm("");setDraft(null);
    }}>
      <label>관리 항목<input required autoFocus placeholder="예) 캐스퍼 에어컨 필터 교체" value={draft.title} onChange={e=>setDraft({...draft,title:e.target.value})}/></label>
      <label>분류<select value={draft.group} onChange={e=>setDraft({...draft,group:e.target.value})}>{["자동차","보험·계약","구독·결제","집·가전","건강","기타"].map(g=><option key={g}>{g}</option>)}</select></label>
      <label>다음 예정일<input type="date" min="1900-01-01" max="9999-12-31" required value={draft.due} onChange={e=>setDraft({...draft,due:e.target.value,anchor:undefined})}/></label>
      <label>반복 주기<select value={draft.months} onChange={e=>setDraft({...draft,months:Number(e.target.value)})}>{[0,1,2,3,4,6,12,24,36,48,60].map(n=><option key={n} value={n}>{n?n+"개월마다":"한 번만"}</option>)}</select></label>
      <label>홈에 표시할 시점<select value={draft.lead} onChange={e=>setDraft({...draft,lead:Number(e.target.value)})}>{[0,1,3,7,14,30,60,90].map(n=><option key={n} value={n}>{n?n+"일 전부터":"당일부터"}</option>)}</select></label>
      <label>메모<textarea placeholder="교체 장소, 비용, 필요한 준비물" value={draft.memo} onChange={e=>setDraft({...draft,memo:e.target.value})}/></label>
      <small>완료하면 기존 예정일을 기준으로 한 주기씩 넘어갑니다. 해당 날짜가 없는 달은 말일에 맞춥니다.</small>
      <div><button type="button" onClick={()=>setDraft(null)}>취소</button><button className="primary" disabled={!draft.title.trim()}>저장</button></div>
    </form>:<>
      <div className="visit-switch">{["진행 중","알림","완료"].map(v=><button key={v} aria-pressed={scope===v} onClick={()=>setScope(v)}>{v}</button>)}</div>
      <div className="record-tools"><input type="search" value={term} onChange={e=>setTerm(e.target.value)} placeholder="항목·분류·메모 검색"/><button onClick={()=>edit()}>＋ 추가</button></div>
      <p className="record-hint">예정일이 가까워지면 앱 홈에 표시됩니다. 휴대폰 푸시 알림은 발송하지 않습니다.</p>
      {!shown.length&&<p className="record-hint">{rows.length?"해당 항목이 없어요.":"차량 점검, 보험 갱신, 계약 만료일을 등록해 보세요."}</p>}
      {shown.map(row=><article key={row.id} className="record-card">
        <header><small>{row.group} · {row.due} {row.months?"· "+row.months+"개월 주기":""}</small><b>{careTime(row,today)}</b></header>
        <strong>{row.title}</strong>{row.memo&&<p>{row.memo}</p>}
        {!!row.history.length&&<details><summary>완료 이력 {row.history.length}건</summary>{row.history.map((h,i)=><p key={i}>{h.date} 완료 · 예정 {h.due}</p>)}
          <button onClick={()=>{if(window.confirm("최근 완료를 취소하고 당시 예정일로 되돌릴까요?"))update({...row,done:false,due:row.history[0].due,history:row.history.slice(1)});}}>최근 완료 취소</button></details>}
        <footer><button className="danger" onClick={()=>{if(window.confirm(row.title+" 항목과 완료 이력을 영구 삭제할까요?"))change(all=>all.filter(r=>r.id!==row.id));}}>삭제</button>
        <button onClick={()=>edit(row)}>수정</button>{!row.done&&<button className="primary" onClick={()=>finish(row)}>완료</button>}</footer>
      </article>)}
    </>}
  </>;
}

function MoreView({
  openCare,
  exportData,
  exportText,
  importData,
  importRestaurantData,
  importIncludedRestaurants,
  memos,
  setMemos,
  events,
  setEvents,
  appSettings,
  setAppSettings,
  hasRestoreSafetyCopy,
  restoreSafetyCopy,
}: {
  openCare:()=>void;
  exportData: () => void;
  exportText: () => void;
  importData: (file: File, inspect?:boolean) => void;
  importRestaurantData: (file: File) => Promise<void>;
  importIncludedRestaurants: () => Promise<void>;
  memos: Memo[];
  setMemos: React.Dispatch<React.SetStateAction<Memo[]>>;
  events: CalendarEvent[];
  setEvents: React.Dispatch<React.SetStateAction<CalendarEvent[]>>;
  appSettings: AppSettings;
  setAppSettings: React.Dispatch<React.SetStateAction<AppSettings>>;
  hasRestoreSafetyCopy: boolean;
  restoreSafetyCopy: () => void;
}) {
  const fileInput = useRef<HTMLInputElement | null>(null);
  const restaurantFileInput = useRef<HTMLInputElement | null>(null);
  const [restaurantsImporting, setRestaurantsImporting] = useState(false);
  const [anniversaryOpen, setAnniversaryOpen] = useState(false);
  const [completedTrashOpen, setCompletedTrashOpen] = useState(false);
  const [anniversaryEditor, setAnniversaryEditor] = useState(false);
  const [editingAnniversaryId, setEditingAnniversaryId] = useState<number | null>(null);
  const [anniversaryTitle, setAnniversaryTitle] = useState("");
  const [anniversaryDate, setAnniversaryDate] = useState(localDateKey());
  const [anniversaryType, setAnniversaryType] = useState<"solar" | "lunar">("solar");
  const [anniversaryContent, setAnniversaryContent] = useState("");
  const [completedNow] = useState(() => Date.now());
  const completedMemos = memos.filter(
    (memo) => memo.completed && !memo.deleted,
  );
  const completedEvents = events.filter(
    (event) => event.completed && !event.deleted && isPastCompletionMonth(event),
  );
  const daysRemaining = (completedAt?: string) => {
    if (!completedAt) return 30;
    return Math.max(
      0,
      Math.ceil(
        (COMPLETED_RETENTION_MS - (completedNow - Date.parse(completedAt))) /
          (24 * 60 * 60 * 1000),
      ),
    );
  };
  const anniversaries = events
    .filter(
      (event) => !event.deleted && !event.completed && event.repeatYearly,
    )
    .sort((a, b) =>
      (nextOccurrence(a) ?? "9999-12-31").localeCompare(
        nextOccurrence(b) ?? "9999-12-31",
      ),
    );
  const openNewAnniversary = () => {
    setEditingAnniversaryId(null);
    setAnniversaryTitle("");
    setAnniversaryDate(localDateKey());
    setAnniversaryType("solar");
    setAnniversaryContent("");
    setAnniversaryEditor(true);
  };
  const openEditAnniversary = (event: CalendarEvent) => {
    setEditingAnniversaryId(event.id);
    setAnniversaryTitle(event.title);
    setAnniversaryDate(event.date);
    setAnniversaryType(event.calendarType ?? "solar");
    setAnniversaryContent(event.content ?? "");
    setAnniversaryEditor(true);
  };
  const saveAnniversary = () => {
    if (!anniversaryTitle.trim()) return;
    const value = {
      title: anniversaryTitle.trim(),
      date: anniversaryDate,
      time: "00:00",
      allDay: true,
      content: anniversaryContent.trim(),
      repeatYearly: true,
      calendarType: anniversaryType,
      reminder3Days: true,
      reminder1Day: true,
    };
    if (editingAnniversaryId !== null)
      setEvents((current) =>
        current.map((event) =>
          event.id === editingAnniversaryId ? { ...event, ...value } : event,
        ),
      );
    else
      setEvents((current) => [
        ...current,
        { id: Date.now(), ...value, deleted: false },
      ]);
    setAnniversaryEditor(false);
    setEditingAnniversaryId(null);
  };
  return (
    <>
      <PageHeader title="더보기" />
      <section className="feature-list compact"><button onClick={openCare}><span>◷</span><div><strong>생활 관리</strong><small>교체·점검·만료일과 완료 이력</small></div><b>›</b></button></section>
      <h2 className="settings-title">데이터 관리</h2>
      <section className="feature-list compact">
        <button onClick={exportData}>
          <span>💾</span>
          <div>
            <strong>암호화 백업·저장</strong>
            <small>암호로 보호된 파일을 원하는 위치에 저장</small>
          </div>
          <b>↓</b>
        </button>
        <button onClick={exportText}>
          <span>📄</span>
          <div><strong>텍스트 파일로 내보내기</strong><small>암호화하지 않은 파일로 메모·업무·일정·내 장소를 저장</small></div>
          <b>↓</b>
        </button>
        <button onClick={()=>document.getElementById("inspect-backup")?.click()}>
          <span>✓</span><div><strong>백업 파일 검사</strong><small>복원 없이 암호·자료 형식과 현재 자료 차이 확인</small></div><b>›</b>
        </button>
        <input id="inspect-backup" className="hidden-file" type="file" accept=".json,application/json" onChange={e=>{
          const file=e.target.files?.[0];e.target.value="";if(file) importData(file,true);
        }}/>
        <button onClick={() => fileInput.current?.click()}>
          <span>↺</span>
          <div>
            <strong>백업 파일 복원</strong>
            <small>이전에 저장한 파일에서 데이터 가져오기</small>
          </div>
          <b>›</b>
        </button>
        {hasRestoreSafetyCopy && (
          <button onClick={restoreSafetyCopy}>
            <span>↶</span>
            <div>
              <strong>직전 복원 되돌리기</strong>
              <small>복원 직전에 자동 보관한 자료로 돌아가기</small>
            </div>
            <b>›</b>
          </button>
        )}
        <input
          ref={fileInput}
          className="hidden-file"
          type="file"
          accept="application/json,.json"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) importData(file);
            event.target.value = "";
          }}
        />
        <button onClick={() => restaurantFileInput.current?.click()} disabled={restaurantsImporting}>
          <span>🍽️</span>
          <div>
            <strong>{restaurantsImporting ? "맛집 위치 확인 중…" : "맛집 일괄 불러오기"}</strong>
            <small>기존 자료는 유지하고 중복을 제외해 추가</small>
          </div>
          <b>＋</b>
        </button>
        <button
          onClick={() => {
            setRestaurantsImporting(true);
            void importIncludedRestaurants().finally(() => setRestaurantsImporting(false));
          }}
          disabled={restaurantsImporting}
        >
          <span>📍</span>
          <div>
            <strong>{restaurantsImporting ? "맛집 위치 확인 중…" : "올린 맛집 44곳 바로 등록"}</strong>
            <small>지금까지 올린 캡처의 맛집을 한 번에 추가</small>
          </div>
          <b>＋</b>
        </button>
        <input
          ref={restaurantFileInput}
          className="hidden-file"
          type="file"
          accept="application/json,.json"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) {
              setRestaurantsImporting(true);
              void importRestaurantData(file).finally(() => setRestaurantsImporting(false));
            }
            event.target.value = "";
          }}
        />
      </section>
      <h2 className="settings-title">설정</h2>
      <section className="feature-list compact">
        <label className="settings-toggle">
          <input
            type="checkbox"
            checked={appSettings.autoDeleteCompletedMemos}
            onChange={(event) =>
              setAppSettings((current) => ({
                ...current,
                autoDeleteCompletedMemos: event.target.checked,
              }))
            }
          />
          <div>
            <strong>완료 메모 30일 후 자동 정리</strong>
            <small>끄면 완료 기록을 계속 보관해요</small>
          </div>
        </label>
        <button onClick={() => setAnniversaryOpen((open) => !open)}>
          <span>✦</span>
          <div>
            <strong>기념일 · 생일 관리</strong>
            <small>등록 · 수정 · 삭제</small>
          </div>
          <b>›</b>
        </button>
        <button onClick={() => setCompletedTrashOpen((open) => !open)}>
          <span>✓</span>
          <div>
            <strong>완료 휴지통</strong>
            <small>{appSettings.autoDeleteCompletedMemos ? "메모는 완료 후 30일 · 일정은 다음 달부터 30일 보관" : "완료 메모는 계속 보관 · 일정은 다음 달부터 30일 보관"}</small>
          </div>
          <b>›</b>
        </button>
      </section>
      {anniversaryOpen && (
        <section className="calendar-editor anniversary-settings">
          <div className="section-title">
            <h2>기념일 · 생일 관리</h2>
            <button className="cancel" onClick={() => setAnniversaryOpen(false)}>
              닫기
            </button>
          </div>
          {!anniversaryEditor ? (
            <>
              <button className="anniversary-add-button" onClick={openNewAnniversary}>
                ＋ 기념일 등록
              </button>
              {anniversaries.length ? (
                <div className="anniversary-cards">
                  {anniversaries.map((event) => (
                    <article className="anniversary-card" key={event.id}>
                      <button onClick={() => openEditAnniversary(event)}>
                        <span className="anniversary-icon">
                          {event.calendarType === "lunar" ? "☾" : "✦"}
                        </span>
                        <div>
                          <strong>{event.title}</strong>
                          <small>
                            {nextOccurrence(event)?.replaceAll("-", ".")} · 매년{" "}
                            {event.calendarType === "lunar" ? "음력" : "양력"}
                          </small>
                        </div>
                      </button>
                      <button
                        className="danger"
                        onClick={() => {
                          if (window.confirm("이 기념일을 삭제할까요? 휴지통에서 복구할 수 있어요."))
                            setEvents((current) =>
                              current.map((item) =>
                                item.id === event.id ? { ...item, deleted: true } : item,
                              ),
                            );
                        }}
                      >
                        삭제
                      </button>
                    </article>
                  ))}
                </div>
              ) : (
                <p>등록한 기념일이나 생일이 없어요.</p>
              )}
            </>
          ) : (
            <>
              <label>
                이름
                <input
                  value={anniversaryTitle}
                  onChange={(event) => setAnniversaryTitle(event.target.value)}
                  placeholder="예: 어머니 생신"
                  autoFocus
                />
              </label>
              <label>
                {anniversaryType === "lunar" ? "음력 날짜" : "날짜"}
                <input
                  type="date"
                  value={anniversaryDate}
                  onChange={(event) => setAnniversaryDate(event.target.value)}
                />
              </label>
              <div className="calendar-type">
                <button
                  className={anniversaryType === "solar" ? "selected" : ""}
                  onClick={() => setAnniversaryType("solar")}
                >
                  양력
                </button>
                <button
                  className={anniversaryType === "lunar" ? "selected" : ""}
                  onClick={() => setAnniversaryType("lunar")}
                >
                  음력
                </button>
              </div>
              <label>
                메모
                <textarea
                  value={anniversaryContent}
                  onChange={(event) => setAnniversaryContent(event.target.value)}
                  placeholder="선물, 장소 등 메모"
                  rows={3}
                />
              </label>
              <footer>
                <button className="cancel" onClick={() => setAnniversaryEditor(false)}>
                  취소
                </button>
                <button onClick={saveAnniversary}>
                  {editingAnniversaryId === null ? "등록" : "수정 저장"}
                </button>
              </footer>
            </>
          )}
        </section>
      )}
      {completedTrashOpen && (
        <section className="section-block completed-trash">
          <div className="section-title">
            <div>
              <h2>완료 기록</h2>
              <small>완료 메모는 설정에 따라 보관하고, 일정은 기존 정책을 유지해요.</small>
            </div>
            <button onClick={() => setCompletedTrashOpen(false)}>닫기</button>
          </div>
          {completedMemos.length === 0 && completedEvents.length === 0 ? (
            <div className="empty-memos">
              <strong>완료한 항목이 없어요</strong>
              <p>완료 메모와 지난달까지 완료한 일정이 이곳에 표시됩니다.</p>
            </div>
          ) : (
            <div className="completed-trash-list">
              {completedMemos.map((memo) => (
                <article key={`memo-${memo.id}`}>
                  <span>메모</span>
                  <div>
                    <strong>{memo.title}</strong>
                    <small>{appSettings.autoDeleteCompletedMemos ? `자동 정리까지 ${daysRemaining(memo.completedAt)}일` : "계속 보관 중"}</small>
                  </div>
                  <button
                    onClick={() =>
                      setMemos((current) =>
                        current.map((item) =>
                          item.id === memo.id
                            ? { ...item, completed: false, completedAt: undefined }
                            : item,
                        ),
                      )
                    }
                  >
                    복구
                  </button>
                </article>
              ))}
              {completedEvents.map((event) => (
                <article key={`event-${event.id}`}>
                  <span>일정</span>
                  <div>
                    <strong>{event.title}</strong>
                    <small>
                      {event.date} · 자동 삭제까지 {daysRemaining(event.archivedAt)}일
                    </small>
                  </div>
                  <button
                    onClick={() =>
                      setEvents((current) =>
                        current.map((item) =>
                          item.id === event.id
                            ? { ...item, completed: false, completedAt: undefined, archivedAt: undefined }
                            : item,
                        ),
                      )
                    }
                  >
                    복구
                  </button>
                </article>
              ))}
            </div>
          )}
        </section>
      )}
      <div className="coming-note">
        <strong>데이터는 현재 이 브라우저에 저장돼요</strong>
        <p>
          브라우저 데이터를 지우거나 컴퓨터를 바꾸기 전에 전체 데이터 백업을
          받아두면 다시 복원할 수 있습니다.
        </p>
        {appSettings.lastBackupAttemptAt && (
          <p>
            마지막 백업 시도: {new Date(appSettings.lastBackupAttemptAt).toLocaleString("ko-KR")}
            {appSettings.lastBackupFileName ? ` · ${appSettings.lastBackupFileName}` : ""}
            {appSettings.lastBackupOutcome === "shared" ? " · 공유창 전달(실제 저장 여부 확인 필요)" : appSettings.lastBackupOutcome === "downloaded" ? " · 다운로드 요청" : appSettings.lastBackupOutcome === "cancelled" ? " · 취소됨" : ""}
          </p>
        )}
      </div>
    </>
  );
}

const noteColors = { red: ["긴급", "#bb3544"], amber: ["중요", "#b66a00"], green: ["진행", "#168260"], blue: ["참고", "#2469bf"], violet: ["보류", "#8353b0"] } as const;
type NoteColor = keyof typeof noteColors;
function noteStripe(color?: NoteColor) {
  return color && noteColors[color] ? { borderLeft: "5px solid " + noteColors[color][1] } : undefined;
}
function ColorPicker({color, title, change}: {color?: NoteColor; title: string; change: (color?: NoteColor) => void}) {
  return <select aria-label={title + " 표시 색상"} value={color ?? ""}
    style={{ ...noteStripe(color), fontSize: 13, minHeight: 36, padding: "4px 6px", borderRadius: 9, background: "white", color: "#263e36", maxWidth: "100%" }}
    onChange={e => change(e.target.value ? e.target.value as NoteColor : undefined)}>
    <option value="">색상 없음</option>
    {Object.entries(noteColors).map(([key,[label,ink]]) => <option key={key} value={key} style={{color: ink}}>● {label}</option>)}
  </select>;
}

function noteActions(text: string) {
  const urls = [...new Set((text.match(/https?:\/\/[^\s<>"']+/gi) ?? []).map((url) => url.replace(/[.,!?;:)\]}>]+$/, "")))];
  const phones = [...new Set([...text.matchAll(/(?:^|[^\dA-Za-z])((?:\+82[-.\s]?)?(?:0?10|0?11|0?16|0?17|0?18|0?19|0?2|0?3[1-3]|0?4[1-4]|0?5[1-5]|0?6[1-4]|0?70|0?80)[-.\s]?\d{3,4}[-.\s]?\d{4})(?!\d|[A-Za-z])/g)].map((match) => match[1]))];
  const addresses = [...new Set(text.split(/[\n;|]/).flatMap((line) => {
    const match = line.match(/(?:(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주)\s+)?(?:[가-힣]+(?:특별자치도|특별자치시|특별시|광역시|도|시|군|구)\s+){0,3}[가-힣0-9·]+(?:로|길)\s*\d+(?:-\d+)?(?:\s+\d+층)?/);
    return match ? [match[0]] : [];
  }))];
  return { phones, urls, addresses };
}


const storageFields = {
  care:"care", memos:"memos", workItems:"work", events:"events", weatherLocation:"weather-location",
  savedWeatherLocations:"saved-weather-locations", chargers:"chargers", restaurants:"restaurants", appSettings:"settings"
} as const;
type StoredField = keyof typeof storageFields;
const fields = Object.keys(storageFields) as StoredField[];
const storageKey = (field: StoredField) => "my-assistant-" + storageFields[field];
const safetyKey = "my-assistant-pre-restore-backup";
const dataKeys = [...fields.map(storageKey), safetyKey];
const readBaseline = () => new Map(dataKeys.map(key => [key, localStorage.getItem(key)] as const));
function locked<T>(fn: () => T): Promise<T> {
  return navigator.locks ? navigator.locks.request("assistant-save-v2", fn) : Promise.resolve().then(fn);
}
function persist(values: BackupPayload, baseline: Map<string,string|null>, safety?: string | null) {
  const writes = new Map<string,string|null>();
  for (const field of fields) {
    if (values[field] !== undefined) writes.set(storageKey(field), JSON.stringify(values[field]));
  }
  if (safety !== undefined) writes.set(safetyKey, safety);
  for (const key of dataKeys) {
    const disk = localStorage.getItem(key);
    if (disk !== baseline.get(key) && disk !== writes.get(key)) throw new Error("conflict");
    if (disk === writes.get(key)) writes.delete(key);
  }
  const prior = new Map<string,string|null>();
  const put = (k:string, v:string|null) => v === null ? localStorage.removeItem(k) : localStorage.setItem(k,v);
  try {
    for (const [key,value] of writes) {
      const previous = localStorage.getItem(key);
      put(key,value);
      prior.set(key,previous);
      if (localStorage.getItem(key) !== value) throw new Error("verify");
    }
  } catch (error) {
    for (const [key,old] of [...prior].reverse()) {
      if (localStorage.getItem(key) === writes.get(key)) put(key,old);
    }
    throw error;
  }
  for (const key of dataKeys) baseline.set(key, localStorage.getItem(key));
}
function usageKiB() {
  let chars = 0;
  for (let i=0; i<localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key) chars += key.length + (localStorage.getItem(key)?.length ?? 0);
  }
  return Math.ceil(chars * 2 / 1024);
}
function validateBackup(b: BackupPayload) {
  const fail = (section:string):never => {throw new Error("invalid:" + section)};
  if (!b || b.app !== "personal-assistant-app" || b.version !== 1) fail("앱 또는 버전");
  if(b.care!==undefined && !validCare(b.care))fail("생활 관리");
  const text = (v:unknown) => typeof v === "string";
  const coords = (p:WeatherLocation | Restaurant) => p && text(p.name) && Number.isFinite(p.latitude) && Math.abs(p.latitude)<=90 && Number.isFinite(p.longitude) && Math.abs(p.longitude)<=180;
  for (const key of ["memos","workItems","events","restaurants","chargers"] as const) {
    const rows = b[key];
    if (rows === undefined && (key === "restaurants" || key === "chargers")) continue;
    if (!Array.isArray(rows)) return fail(key);
    const ids = new Set<number>();
    for (const row of rows) {
      if (!row || !Number.isSafeInteger(row.id) || ids.has(row.id)) fail(key + " 식별번호");
      ids.add(row.id);
    }
  }
  for (const n of [...b.memos,...b.workItems]) {
    if (!text(n.title) || (n.color !== undefined && !Object.hasOwn(noteColors,n.color)) ||
        (n.todayDate !== undefined && !text(n.todayDate)) ||
        [n.completed,n.pinned].some(v=>v !== undefined && typeof v !== "boolean") ||
        (n.revisions !== undefined && (!Array.isArray(n.revisions) || n.revisions.some(r => !r || !text(r.title) || !text(r.savedAt) || !Number.isFinite(Date.parse(r.savedAt)) || ("content" in r && !text(r.content)) || ("category" in r && !text(r.category)))))) fail("메모 색상·이력");
  }
  if (b.memos.some(m=>!text(m.content) || !text(m.category) || typeof m.deleted !== "boolean")) fail("일반 메모");
  if (b.workItems.some(m=>!text(m.project) || !text(m.details) || typeof m.completed !== "boolean" || (m.archived !== undefined && typeof m.archived !== "boolean"))) fail("업무·생활 메모");
  if (b.events.some(e=>!text(e.title) || !text(e.date) || !/^\d{4}-(0[1-9]|1[012])-(0[1-9]|[12]\d|3[01])$/.test(e.date) || !text(e.time) || (e.content !== undefined && !text(e.content)))) fail("일정");
  if (b.restaurants !== undefined && b.restaurants.some(r=>!coords(r) || (r.revisit!==undefined && typeof r.revisit!=="boolean") || !text(r.address) || !text(r.memo) || !text(r.category) || !Array.isArray(r.tags) || !r.tags.every(text) || (r.rating !== undefined && !Number.isFinite(r.rating)))) fail("맛집");
  if (b.chargers !== undefined && b.chargers.some(c=>!text(c.name) || !text(c.address))) fail("충전소");
  if ((b.weatherLocation !== undefined && !coords(b.weatherLocation)) || (b.savedWeatherLocations !== undefined && (!Array.isArray(b.savedWeatherLocations) || !b.savedWeatherLocations.every(coords)))) fail("날씨 위치");
  if (b.appSettings !== undefined && (!b.appSettings || typeof b.appSettings.autoDeleteCompletedMemos !== "boolean" || (b.appSettings.restaurantSearchRegion !== undefined && !text(b.appSettings.restaurantSearchRegion)) || (b.appSettings.lastBackupFileName !== undefined && !text(b.appSettings.lastBackupFileName)))) fail("설정");
}
function comparison(before: BackupPayload, after: BackupPayload) {
  function diff<T extends {id:number}>(label:string, old:T[], next:T[]) {
    const map = new Map(old.map(x=>[x.id,JSON.stringify(x)]));
    const added = next.filter(x=>!map.has(x.id)).length;
    const changed = next.filter(x=>map.has(x.id) && map.get(x.id)!==JSON.stringify(x)).length;
    return label + " " + old.length + " → " + next.length + "  (+" + added + " / 수정 " + changed + " / 제외 " + (old.length-next.length+added) + ")";
  }
  return [diff("생활 관리",before.care??[],after.care??before.care??[]),diff("일반",before.memos,after.memos),diff("업무·생활",before.workItems,after.workItems),diff("일정",before.events,after.events),diff("내 장소",before.restaurants??[],after.restaurants??[]),diff("충전소",before.chargers??[],after.chargers??[]),
    "날씨 위치 " + (before.savedWeatherLocations?.length??0) + " → " + (after.savedWeatherLocations?.length??0),
    ...(["weatherLocation","appSettings"] as const).flatMap(k=>JSON.stringify(before[k])!==JSON.stringify(after[k])?[k==="appSettings"?"설정 변경":"기본 위치 변경"]:[])].join("\n");
}

// Keep a tab-local copy when another editor has changed the shared draft.
const draftVersions = new Map<string,string|null>();
function readDraft(key:string) {
  const shared=localStorage.getItem(key);
  const pending=sessionStorage.getItem(key);
  if(pending!==null) {
    if(!draftVersions.has(key)) draftVersions.set(key,shared);
    return pending;
  }
  draftVersions.set(key,shared);
  return shared;
}
function saveDraft(key:string,value:string|null) {
  try {
    if(value===null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key,value);
  } catch { /* shared draft can still be saved */ }
  try {
    const shared=localStorage.getItem(key);
    if (shared!==draftVersions.get(key) && shared!==value) {
      if(value!==null) window.dispatchEvent(new Event("assistant-draft-conflict"));
      return;
    }
    if(value===null) localStorage.removeItem(key);
    else localStorage.setItem(key,value);
    draftVersions.set(key,value);
    sessionStorage.removeItem(key);
  } catch {window.dispatchEvent(new Event("assistant-draft-failed"));}
}

export default function Home() {
  const [tab, setTab] = useState<Tab>(() => {
    if (typeof window === "undefined") return "home";
    const saved = window.sessionStorage.getItem("my-assistant-active-tab") as Tab | null;
    return saved && validTabs.includes(saved) ? saved : "home";
  });
  const tabRef = useRef<Tab>(tab);
  const shellRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  // Android keyboards can shrink the visual viewport without changing 100dvh.
  useEffect(() => {
    const viewport = window.visualViewport;
    const shell = shellRef.current;
    if (!viewport || !shell) return;
    let frame = 0;
    const fit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (viewport.scale !== 1) return;
        shell.style.setProperty("--visible-height", viewport.height + "px");
        const active = document.activeElement;
        if (active instanceof HTMLElement && active.matches("input, textarea, select") && shell.contains(active)) {
          active.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
      });
    };
    fit();
    viewport.addEventListener("resize", fit);
    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener("resize", fit);
    };
  }, []);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const voiceOpenRef = useRef(false);
  const [memos, setMemos] = useState<Memo[]>(sampleMemos);
  const [workItems, setWorkItems] = useState<WorkItem[]>(sampleWorkItems);
  const [events, setEvents] = useState<CalendarEvent[]>(sampleEvents);
  const google = useAssistantCalendar();
  const [voiceCalendarDraft, setVoiceCalendarDraft] = useState<CalendarDraft | null>(null);
  const [calendarEditorVersion, setCalendarEditorVersion] = useState(0);
  const shownEvents = useMemo(() => {
    const remoteIds = new Set(google.remote.flatMap(item => [item.googleEventId, item.remote?.recurringEventId]).filter(Boolean));
    return [...events.filter(item => !item.assistantCalendarId || item.assistantCalendarId !== google.connection?.id || !remoteIds.has(item.googleEventId)), ...google.remote];
  }, [events, google.remote, google.connection?.id]);
  const [weatherLocation, setWeatherLocation] = useState<WeatherLocation>(
    defaultWeatherLocation,
  );
  const [savedWeatherLocations, setSavedWeatherLocations] = useState<
    WeatherLocation[]
  >([defaultWeatherLocation]);
  const [chargers, setChargers] = useState<ChargerFavorite[]>(defaultChargers);
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [appSettings, setAppSettings] = useState<AppSettings>(defaultAppSettings);
  const [hasRestoreSafetyCopy, setHasRestoreSafetyCopy] = useState(false);
  const [sharedRestaurantFiles, setSharedRestaurantFiles] = useState<File[]>([]);
  const [sharedRestaurantPlace, setSharedRestaurantPlace] = useState<SharedRestaurantPlace | null>(null);
  const [care,setCare]=useState<CareItem[]>([]);
  const [careToday,setCareToday]=useState(()=>localDateKey());
  useEffect(()=>{
    const refresh=()=>setCareToday(localDateKey());
    const timer=window.setInterval(refresh,60000);
    document.addEventListener("visibilitychange",refresh);
    return ()=>{window.clearInterval(timer);document.removeEventListener("visibilitychange",refresh);};
  },[]);
  const alerts=care.filter(x=>!x.done && careDays(x.due,careToday)<=x.lead).sort((a,b)=>a.due.localeCompare(b.due));
  const [storageReady, setStorageReady] = useState(false);
  useEffect(() => {
    tabRef.current = tab;
    window.sessionStorage.setItem("my-assistant-active-tab", tab);
  }, [tab]);
  useEffect(() => {
    voiceOpenRef.current = voiceOpen;
  }, [voiceOpen]);
  useEffect(() => {
    window.history.replaceState(assistantHistoryState({ personalAssistantRoot: true }), "");
    if (tabRef.current !== "home")
      window.history.pushState(assistantHistoryState({ personalAssistantTab: tabRef.current }), "");
    const handleBack = (event: PopStateEvent) => {
      if (voiceOpenRef.current) {
        voiceOpenRef.current = false;
        setVoiceOpen(false);
        return;
      }
      if (!event.state?.personalAssistantRoot) return;
      setVoiceOpen(false);
      setTab("home");
      tabRef.current = "home";
      window.sessionStorage.setItem("my-assistant-active-tab", "home");
    };
    window.addEventListener("popstate", handleBack);
    return () => window.removeEventListener("popstate", handleBack);
  }, []);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const shareTarget = params.get("share-target");
    if (!shareTarget) return;
    const cleanUrl = `${window.location.pathname}${window.location.hash}`;
    window.history.replaceState(assistantHistoryState({ personalAssistantRoot: true }), "", cleanUrl);
    if (shareTarget === "error") {
      window.alert("공유한 사진이나 장소 정보를 가져오지 못했어요. 다시 공유해 주세요.");
      return;
    }
    takeSharedRestaurantContent()
      .then(({ files, place }) => {
        if (!files.length && !place) {
          window.alert("공유된 내용이 없어요. 지도 앱의 장소나 갤러리 사진을 다시 공유해 주세요.");
          return;
        }
        tabRef.current = "restaurants";
        setTab("restaurants");
        if (files.length) setSharedRestaurantFiles(files);
        if (place) setSharedRestaurantPlace(place);
        window.sessionStorage.setItem("my-assistant-active-tab", "restaurants");
        window.history.pushState(assistantHistoryState({ personalAssistantTab: "restaurants" }), "", cleanUrl);
        window.requestAnimationFrame(() => window.scrollTo(0, 0));
      })
      .catch(() => window.alert("공유한 사진이나 장소 정보를 읽지 못했어요. 다시 시도해 주세요."));
  }, []);
  const navigateTab = (nextTab: Tab) => {
    const currentTab = tabRef.current;
    if (nextTab === currentTab) {
      contentRef.current?.scrollTo({ top: 0, behavior: "instant" });
      return;
    }
    if (nextTab === "home" && currentTab !== "home") {
      window.history.back();
      return;
    }
    if (currentTab === "home")
      window.history.pushState(assistantHistoryState({ personalAssistantTab: nextTab }), "");
    else window.history.replaceState(assistantHistoryState({ personalAssistantTab: nextTab }), "");
    tabRef.current = nextTab;
    setTab(nextTab);
    window.requestAnimationFrame(() => window.scrollTo(0, 0));
  };
  const openVoiceSheet = () => {
    window.history.pushState(assistantHistoryState({ personalAssistantVoice: true }), "");
    voiceOpenRef.current = true;
    setVoiceOpen(true);
  };
  const baseline = useRef(new Map<string,string|null>());
  const [problem,setProblem] = useState("");
  const [external,setExternal] = useState(false);
  const [used,setUsed] = useState(0);
  const [retry,setRetry] = useState(0);
  const [draftNotice,setDraftNotice]=useState("");
  const [dismissed,setDismissed] = useState(false);
  const snapshot = useMemo<BackupPayload>(() => ({
    app:"personal-assistant-app",version:1,exportedAt:"",care,memos,workItems,events,weatherLocation,savedWeatherLocations,chargers,restaurants,appSettings
  }),[care,memos,workItems,events,weatherLocation,savedWeatherLocations,chargers,restaurants,appSettings]);
  const latest = useRef(snapshot);
  const reportFailure = useCallback((error:unknown) => {
    if (error instanceof Error && error.message === "conflict") {
      setExternal(true);
      setProblem("다른 창의 변경을 보호하려고 저장을 멈췄어요. 이 창의 내용을 먼저 백업하세요.");
    } else {
      setProblem("저장 실패 · 공간 부족 또는 저장 권한을 확인하세요. 창을 닫지 말고 백업한 뒤 다시 시도하세요.");
    }
  },[]);
  useEffect(() => {
    const changed = (e:StorageEvent) => {
      if (e.storageArea === localStorage && (!e.key || dataKeys.includes(e.key)) && dataKeys.some(key=>localStorage.getItem(key)!==baseline.current.get(key))) setExternal(true);
    };
    const draftConflict=()=>setDraftNotice("다른 창의 초안이 있어 이 창에서만 편집합니다. 닫기 전에 내용을 저장하세요.");
    window.addEventListener("assistant-draft-conflict",draftConflict);
    const draftFailed = () => setDraftNotice("임시 저장 실패 · 작성 내용을 복사해 두고 저장공간을 확인하세요.");
    window.addEventListener("storage",changed);
    window.addEventListener("assistant-draft-failed",draftFailed);
    return () => {window.removeEventListener("storage",changed);window.removeEventListener("assistant-draft-failed",draftFailed);window.removeEventListener("assistant-draft-conflict",draftConflict);};
  },[]);
  useEffect(() => {
    if (!problem && !draftNotice) return;
    const warn = (e:BeforeUnloadEvent) => {e.preventDefault();e.returnValue=true;};
    window.addEventListener("beforeunload",warn);
    return ()=>window.removeEventListener("beforeunload",warn);
  },[problem,draftNotice]);
  useEffect(() => {
    latest.current = snapshot;
    if (!storageReady) return;
    let live = true;
    void locked(()=>{
      if (!live) return;
      persist(snapshot,baseline.current);
      setUsed(usageKiB());
      setProblem("");
      setExternal(false);
    }).catch(error=>{if(live) reportFailure(error);});
    return ()=>{live=false;};
  },[snapshot,storageReady,retry,reportFailure]);
  useEffect(() => {
    const loadSavedData = window.setTimeout(() => {
      try {
      baseline.current=readBaseline();
      for(const field of fields) {
        const raw=baseline.current.get(storageKey(field));
        if(raw==null) continue;
        const value=JSON.parse(raw);
        if (!value || (field==="weatherLocation" || field==="appSettings" ? typeof value!=="object" || Array.isArray(value) : !Array.isArray(value) || value.some(row=>!row || typeof row!=="object"))) throw new Error("shape");
      }
      const careRaw=baseline.current.get(storageKey("care"));
      if(careRaw){
        const saved=JSON.parse(careRaw);
        if(!validCare(saved))throw new Error("care");
        setCare(saved);
      }
      const savedMemos = window.localStorage.getItem("my-assistant-memos");
      const savedWork = window.localStorage.getItem("my-assistant-work");
      const savedEvents = window.localStorage.getItem("my-assistant-events");
      const savedWeatherLocation = window.localStorage.getItem(
        "my-assistant-weather-location",
      );
      const savedWeatherLocationsValue = window.localStorage.getItem(
        "my-assistant-saved-weather-locations",
      );
      const savedChargers = window.localStorage.getItem("my-assistant-chargers");
      const savedRestaurants = window.localStorage.getItem("my-assistant-restaurants");
      const savedSettings = window.localStorage.getItem("my-assistant-settings");
      let loadedSettings = defaultAppSettings;
      try {
        if (savedSettings) {
          loadedSettings = { ...defaultAppSettings, ...JSON.parse(savedSettings) };
          setAppSettings(loadedSettings);
        }
      } catch {
        /* 기본 설정 유지 */
      }
      setHasRestoreSafetyCopy(Boolean(window.localStorage.getItem("my-assistant-pre-restore-backup")));
      try {
        if (savedMemos)
          setMemos(
            retainRecentCompleted(
              JSON.parse(savedMemos) as Memo[],
              loadedSettings.autoDeleteCompletedMemos,
            ),
          );
      } catch {
        /* 기본 메모 유지 */
      }
      try {
        if (savedWork) setWorkItems(JSON.parse(savedWork));
      } catch {
        /* 기본 업무 유지 */
      }
      try {
        if (savedEvents)
          setEvents(
            retainCompletedEvents(
              (
                JSON.parse(savedEvents) as Array<
                  CalendarEvent & { duration?: string; category?: string }
                >
              ).map(normalizeCalendarEvent),
            ),
          );
      } catch {
        /* 기본 일정 유지 */
      }
      try {
        if (savedWeatherLocation)
          setWeatherLocation(JSON.parse(savedWeatherLocation));
      } catch {
        /* 서울 유지 */
      }
      try {
        if (savedWeatherLocationsValue)
          setSavedWeatherLocations(JSON.parse(savedWeatherLocationsValue));
      } catch {
        /* 기본 위치 유지 */
      }
      try {
        if (savedChargers) {
          const saved = JSON.parse(savedChargers) as ChargerFavorite[];
          setChargers([...defaultChargers.map((base) => ({ ...base, ...(saved.find((item) => item.id === base.id) ?? {}) })), ...saved.filter(item=>!defaultChargers.some(base=>base.id===item.id))]);
        }
      } catch {
        /* 기본 충전소 유지 */
      }
      try {
        if (savedRestaurants)
          setRestaurants((JSON.parse(savedRestaurants) as LegacyRestaurant[]).map(normalizeRestaurant));
      } catch {
        /* 빈 맛집 목록 유지 */
      }
      setStorageReady(true);
      } catch {setProblem("저장 자료를 읽지 못해 자동 저장을 중단했어요. 기존 자료는 덮어쓰지 않습니다.");}
    },0);
    return ()=>window.clearTimeout(loadSavedData);
  },[]);
  useEffect(() => {
    if (!storageReady) return;
    const purgeExpiredCompleted = () => {
      setMemos((current) => {
        const next = retainRecentCompleted(current, appSettings.autoDeleteCompletedMemos);
        return next;
      });
      setEvents((current) => {
        const next = retainCompletedEvents(current);
        return next;
      });
    };
    const timer = window.setInterval(purgeExpiredCompleted, 60 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [appSettings.autoDeleteCompletedMemos, storageReady]);
  useEffect(() => {
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator)
      navigator.serviceWorker
        .register(`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/sw.js`, { updateViaCache: "none" })
        .then((registration) => registration.update())
        .catch(() => undefined);
  }, []);
  const saveVoiceEntry = (
    kind: VoiceKind,
    text: string,
    date: string,
    time: string,
  ) => {
    const title = voiceTitle(text);
    if (kind === "memo") {
      const now = new Date().toISOString();
      setMemos((current) => [
        {
          id: Date.now(),
          title,
          content: text,
          category: "개인",
          pinned: false,
          deleted: false,
          createdAt: now,
          updatedAt: now,
        },
        ...current,
      ]);
      navigateTab("memo");
    }
    if (kind === "work") {
      const now = new Date().toISOString();
      setWorkItems((current) => [
        {
          id: Date.now(),
          title,
          details: text,
          project: "음성 입력",
          completed: false,
          createdAt: now,
          updatedAt: now,
        },
        ...current,
      ]);
      navigateTab("work");
    }
    if (kind === "calendar") {
      if (google.preferred) {
        setVoiceCalendarDraft({ title, date, time, content: text });
        setCalendarEditorVersion(value => value + 1);
      }
      else setEvents((current) => [
        ...current,
        {
          id: Date.now(),
          title,
          date,
          time,
          allDay: false,
          content: text,
          repeatYearly: false,
          calendarType: "solar",
          reminder3Days: true,
          reminder1Day: true,
          deleted: false,
        },
      ]);
      navigateTab("calendar");
    }
    voiceOpenRef.current = false;
    setVoiceOpen(false);
  };
  const createBackupPayload = (): BackupPayload => ({
      app: "personal-assistant-app",
      version: 1,
      exportedAt: new Date().toISOString(),
      memos,
      workItems,
      events,
      weatherLocation,
      savedWeatherLocations,
      chargers,
      restaurants,
      appSettings,care,
  });
  const exportData = async () => {
    let backup;
    try {
      const password = await requestBackupPassword("create");
      if (password === null) return;
      const original=createBackupPayload();
      validateBackup(original);
      backup = await encryptBackup(original, password);
      const checked=await decryptBackup(backup,password);
      if(JSON.stringify(original)!==JSON.stringify(checked)) throw new Error("verification");
    } catch {
      window.alert("백업 자료 검사 또는 암호화 검증에 실패해 파일을 저장하지 않았어요. 최신 브라우저의 HTTPS 화면에서 다시 시도해 주세요.");
      return;
    }
    const fileName = `나의비서-암호화백업-${localDateKey()}.json`;
    setAppSettings((current) => ({
      ...current,
      lastBackupAttemptAt: new Date().toISOString(),
      lastBackupFileName: fileName,
      lastBackupOutcome: undefined,
    }));
    const file = new File(
      [JSON.stringify(backup, null, 2)],
      fileName,
      { type: "application/json" },
    );
    if (navigator.share && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({
          files: [file],
          title: "나의 비서 전체 데이터 백업",
        });
        setAppSettings((current) => ({ ...current, lastBackupOutcome: "shared" }));
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          setAppSettings((current) => ({ ...current, lastBackupOutcome: "cancelled" }));
          return;
        }
      }
    }
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
    setAppSettings((current) => ({ ...current, lastBackupOutcome: "downloaded" }));
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    window.alert(`백업 파일을 휴대폰의 다운로드 폴더에 저장했어요.\n파일명: ${fileName}`);
  };
  const exportText = () => {
    if (!window.confirm("텍스트 파일에는 암호가 적용되지 않아요. 그래도 내보낼까요?")) return;
    const activeWorkItems = workItems.filter(item => !item.archived && item.project !== "생활");
    const activeLifeItems = workItems.filter(item => !item.archived && item.project === "생활");
    const text = ["나의 비서 기록", "", "[메모]", ...memos.filter(item => !item.deleted).map(item => `- ${item.title}${item.content ? `: ${item.content}` : ""}`), "", "[업무 메모]", ...activeWorkItems.map(item => `- ${item.completed ? "[완료] " : ""}${item.title}`), "", "[생활 메모]", ...activeLifeItems.map(item => `- ${item.completed ? "[완료] " : ""}${item.title}`), "", "[일정]", ...events.filter(item => !item.deleted).map(item => `- ${item.date} ${item.allDay ? "종일" : item.time} | ${item.title}${item.repeatYearly ? " (매년)" : ""}`), "", "[내 장소]", ...restaurants.map(item => `- ${item.name} | ${item.category} | ${item.address}`)].join("\n");
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = `나의비서-기록-${localDateKey()}.txt`; link.click(); URL.revokeObjectURL(url);
  };
    const applyRestore = async (before: BackupPayload, next: BackupPayload, mode:string, undo=false) => {
    validateBackup(next);
    if (!storageReady || problem || external || latest.current !== snapshot) {
      window.alert("자료가 변경됐거나 저장이 보류 중입니다. 저장 상태를 확인한 뒤 다시 시도하세요.");return;
    }
    if (!window.confirm(mode + " 전 비교 · 휴지통 포함\n" + comparison(before,next) + "\n\n" +
      (undo ? "현재 변경을 버리고 직전 사본으로 돌아갈까요?" : "현재 자료를 기기에 복구용으로 한 번 보관합니다. 계속할까요?"))) return;
    try {
      await locked(()=>{
        if (latest.current !== snapshot) throw new Error("conflict");
        persist(next,baseline.current,undo ? null : JSON.stringify(before));
      });
    } catch(error) {
      reportFailure(error);
      window.alert("복원을 중단했습니다. 다른 창의 변경 또는 저장공간을 확인하세요.");return;
    }
    setHasRestoreSafetyCopy(!undo);
    setMemos(next.memos);setWorkItems(next.workItems);setEvents(next.events);
    if(next.weatherLocation) setWeatherLocation(next.weatherLocation);
    if(next.savedWeatherLocations) setSavedWeatherLocations(next.savedWeatherLocations);
    if(next.chargers) setChargers(next.chargers);
    if(next.restaurants) setRestaurants(next.restaurants);
    if(next.care)setCare(next.care);
    if(next.appSettings) setAppSettings(next.appSettings);
    window.alert(mode + " 완료 · 기기 저장을 확인했어요.");
  };
  const importData = async (file: File, inspect=false) => {
    try {
      if (file.size > 64 * 1024 * 1024) {
        window.alert("백업 파일은 64MB 이하만 복원할 수 있어요.");
        return;
      }
      let payload: unknown = JSON.parse(await file.text());
      if (isEncryptedBackup(payload)) {
        const password = await requestBackupPassword("restore");
        if (password === null) return;
        try {
          payload = await decryptBackup(payload, password);
        } catch {
          window.alert("백업을 열지 못했어요. 암호가 맞는지, 파일이 손상되지 않았는지 확인해 주세요.");
          return;
        }
      }
      const backup = payload as BackupPayload;
      validateBackup(backup);
      const counts = [
        backup.care?`생활 관리 ${backup.care.length}개`:"생활 관리 미포함 · 기존 유지",
        `일반 메모 ${backup.memos.length}개`,
        `업무·생활 메모 ${backup.workItems.length}개`,
        `일정·기념일 ${backup.events.length}개`,
        `내 장소 ${backup.restaurants?.length ?? 0}곳`,
        `날씨 위치 ${backup.savedWeatherLocations?.length ?? (backup.weatherLocation ? 1 : 0)}곳`,
      ].join(" · ");
      if(inspect) {
        window.alert("백업 검사 통과 · 자료를 변경하지 않았습니다.\n"+counts+"\n\n현재 → 파일\n"+comparison(createBackupPayload(),backup));
        return;
      }
      const selectedMode = window.prompt(
        `${file.name}\n${counts}\n\n복원 방식을 입력하세요.\n- 합치기: 기존 자료를 유지하고 중복을 제외\n- 교체: 현재 자료를 파일 내용으로 교체\n\n'합치기' 또는 '교체'`,
        "합치기",
      );
      if (selectedMode === null) return;
      const mode = selectedMode.trim();
      if (mode !== "합치기" && mode !== "교체") {
        window.alert("복원 방식은 '합치기' 또는 '교체'로 입력해 주세요.");
        return;
      }

      const mergeRecords = <T extends { id: number }>(
        current: T[],
        incoming: T[],
        signature: (item: T) => string,
      ) => {
        const seen = new Set(current.map(signature));
        const usedIds = new Set(current.map((item) => item.id));
        let nextId = Date.now();
        const additions = incoming.flatMap((item) => {
          const key = signature(item);
          if (seen.has(key)) return [];
          seen.add(key);
          while (usedIds.has(nextId)) nextId += 1;
          const safeItem = usedIds.has(item.id) ? { ...item, id: nextId++ } : item;
          usedIds.add(safeItem.id);
          return [safeItem];
        });
        return [...current, ...additions];
      };
      const restoredMemos = retainRecentCompleted(
        backup.memos,
        mode==="교체" ? backup.appSettings?.autoDeleteCompletedMemos ?? appSettings.autoDeleteCompletedMemos : appSettings.autoDeleteCompletedMemos,
      );
      const restoredEvents = retainCompletedEvents(backup.events.map(normalizeCalendarEvent));
      const restoredRestaurants = (backup.restaurants ?? []).map(normalizeRestaurant);
      const before = createBackupPayload();
      const next = {...before};
      if (mode === "교체") {
        next.memos=restoredMemos;next.workItems=backup.workItems;next.events=restoredEvents;
        if(backup.weatherLocation) next.weatherLocation=backup.weatherLocation;
        if(backup.savedWeatherLocations) next.savedWeatherLocations=backup.savedWeatherLocations;
        if(backup.care) next.care=backup.care;
        if(backup.chargers) next.chargers=backup.chargers;
        if(backup.restaurants) next.restaurants=restoredRestaurants;
        next.appSettings={...appSettings,...backup.appSettings};
      } else {
        next.memos=mergeRecords(memos,restoredMemos,x=>JSON.stringify([x.title,x.content,x.category,x.completed,x.deleted]));
        next.workItems=mergeRecords(workItems,backup.workItems,x=>JSON.stringify([x.title,x.details,x.project,x.completed,x.archived]));
        next.events=mergeRecords(events,restoredEvents,x=>JSON.stringify([x.title,x.date,x.time,x.content,x.repeatYearly,x.deleted]));
        next.restaurants=mergeRecords(restaurants,restoredRestaurants,x=>JSON.stringify([x.name,x.address]));
        const placeKey = (x:WeatherLocation)=>JSON.stringify([x.name,x.latitude,x.longitude]);
        const known=new Set(savedWeatherLocations.map(placeKey));
        next.savedWeatherLocations=[...savedWeatherLocations,...(backup.savedWeatherLocations??[]).filter(x=>{
          if(known.has(placeKey(x))) return false;
          known.add(placeKey(x));return true;
        })];
        next.care=mergeRecords(care,backup.care??[],x=>JSON.stringify([x.title,x.group,x.due,x.months,x.lead,x.memo,x.done,x.history]));
        next.chargers=mergeRecords(chargers,backup.chargers??[],x=>JSON.stringify([x.name,x.address]));
      }
      await applyRestore(before,next,mode);
    } catch(error) {
      window.alert(error instanceof Error && error.message.startsWith("invalid:") ? "백업 검사 실패 · " + error.message.slice(8) : "파일을 읽을 수 없어요. 백업 형식을 확인해 주세요.");
    }
  };
  const restoreSafetyCopy = async () => {
    try {
      const raw=localStorage.getItem(safetyKey);
      if(!raw || raw!==baseline.current.get(safetyKey)) throw new Error();
      const backup=JSON.parse(raw) as BackupPayload;
      validateBackup(backup);
      const before=createBackupPayload();
      await applyRestore(before,{...before,...backup,events:backup.events.map(normalizeCalendarEvent),restaurants:backup.restaurants?.map(normalizeRestaurant)??restaurants},"되돌리기",true);
    } catch {window.alert("복구용 사본을 확인할 수 없어요.");}
  };
  const importRestaurantData = async (file: File) => {
    const restaurantCategoryValues = new Set(
      restaurantCategories.filter((item) => item.id !== "전체").map((item) => item.id),
    );
    const identity = (value: string) => value.replace(/[^0-9a-z가-힣]/gi, "").toLowerCase();
    const pause = (milliseconds: number) => new Promise((resolve) => window.setTimeout(resolve, milliseconds));
    try {
      const payload = JSON.parse(await file.text()) as RestaurantImportPayload;
      if (
        payload.app !== "personal-assistant-app" ||
        payload.type !== "restaurants" ||
        payload.version !== 1 ||
        !Array.isArray(payload.restaurants)
      ) throw new Error("invalid restaurant import");
      const validRecords = payload.restaurants.filter((record) =>
        typeof record?.name === "string" &&
        record.name.trim().length >= 2 &&
        typeof record.address === "string" &&
        record.address.trim().length >= 4 &&
        restaurantCategoryValues.has(record.category),
      );
      if (!validRecords.length) throw new Error("empty restaurant import");
      if (!window.confirm(`${validRecords.length}곳을 기존 맛집에 추가할까요?\n같은 상호명은 자동으로 건너뜁니다.`)) return;

      const existingNames = new Set(restaurants.map((item) => identity(item.name)));
      const importNames = new Set<string>();
      const pending = validRecords.filter((record) => {
        const key = identity(record.name);
        if (existingNames.has(key) || importNames.has(key)) return false;
        importNames.add(key);
        return true;
      });
      const skipped = validRecords.length - pending.length;
      const imported: Restaurant[] = [];
      const failed: string[] = [];
      for (let index = 0; index < pending.length; index += 1) {
        const record = pending[index];
        let latitude = Number(record.latitude);
        let longitude = Number(record.longitude);
        let lookedUpLocation = false;
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
          lookedUpLocation = true;
          const addressQueries = [
            record.address.trim(),
            record.address.replace(/\s+(?:지상|지하)?\d+층.*$/i, "").trim(),
            record.address.replace(/\s+\d+(?:-\d+)?(?:\s.*)?$/, "").trim(),
            likelyRestaurantLocationQuery(record.address),
          ].filter((value, valueIndex, all) => value && all.indexOf(value) === valueIndex);
          let place: PlaceSearchResult | undefined;
          for (const query of addressQueries) {
            try {
              const response = await fetch(
                `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/api/place-search?q=${encodeURIComponent(query)}&limit=8`,
              );
              if (response.ok) {
                const places = (await response.json()) as PlaceSearchResult[];
                place = places[0];
                if (place) break;
              }
            } catch {
              /* 다음 주소 표현으로 다시 시도 */
            }
          }
          if (place) {
            latitude = Number(place.lat);
            longitude = Number(place.lon);
          }
        }
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
          failed.push(record.name);
        } else {
          imported.push({
            id: Date.now() + index,
            name: record.name.trim(),
            address: record.address.trim(),
            latitude,
            longitude,
            category: record.category,
            tags: Array.isArray(record.tags) ? record.tags.filter((tag) => typeof tag === "string") : [],
            memo: typeof record.memo === "string" ? record.memo : "",
            mapUrl: typeof record.mapUrl === "string" ? record.mapUrl : undefined,
            rating: typeof record.rating === "number" && record.rating > 0 ? Math.min(5, Math.round(record.rating * 2) / 2) : undefined,
            visited: record.visited === true || record.revisit===true, revisit:record.revisit===true,
            createdAt: new Date().toISOString(),
          });
        }
        if (lookedUpLocation && index < pending.length - 1) await pause(850);
      }
      if (imported.length) setRestaurants((current) => [...imported, ...current]);
      const resultLines = [`맛집 ${imported.length}곳을 추가했어요.`];
      if (skipped) resultLines.push(`이미 있던 ${skipped}곳은 건너뛰었어요.`);
      if (failed.length) resultLines.push(`위치를 찾지 못한 ${failed.length}곳: ${failed.join(", ")}`);
      window.alert(resultLines.join("\n"));
    } catch {
      window.alert("올바른 맛집 일괄 등록 파일이 아닙니다.");
    }
  };
  const importIncludedRestaurants = async () => {
    try {
      const response = await fetch(
        `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/restaurant-import-44.json`,
        { cache: "no-store" },
      );
      if (!response.ok) throw new Error("included restaurants unavailable");
      const file = new File(
        [await response.blob()],
        "나의비서-맛집-일괄등록-44곳.json",
        { type: "application/json" },
      );
      await importRestaurantData(file);
    } catch {
      window.alert("포함된 맛집 목록을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.");
    }
  };
  const views = {
    care:<CareView rows={care} change={setCare} today={careToday}/>,
    home: (
      <HomeView workItems={workItems} setMemos={setMemos} setWorkItems={setWorkItems}
        go={navigateTab}
        memos={memos}
        events={shownEvents}
        weatherLocation={weatherLocation}
        openVoice={openVoiceSheet}
      />
    ),
    memo: <MemoView memos={memos} setMemos={setMemos} />,
    work: <WorkView items={workItems} setItems={setWorkItems} />,
    calendar: (
      <CalendarView
        key={calendarEditorVersion}
        voiceDraft={voiceCalendarDraft}
        clearVoiceDraft={() => setVoiceCalendarDraft(null)}
        google={google}
        events={shownEvents}
        setEvents={setEvents}
        openVoice={openVoiceSheet}
      />
    ),
    charge: <ChargerView chargers={chargers} setChargers={setChargers} />,
    restaurants: (
      <RestaurantMapView
        searchRegion={appSettings.restaurantSearchRegion??""}
        setSearchRegion={region=>setAppSettings(current=>({...current,restaurantSearchRegion:region}))}
        restaurants={restaurants}
        setRestaurants={setRestaurants}
        sharedFiles={sharedRestaurantFiles}
        sharedPlace={sharedRestaurantPlace}
        clearSharedFiles={() => setSharedRestaurantFiles([])}
        clearSharedPlace={() => setSharedRestaurantPlace(null)}
      />
    ),
    more: (
      <MoreView openCare={()=>navigateTab("care")}
        exportData={exportData}
        exportText={exportText}
        importData={importData}
        importRestaurantData={importRestaurantData}
        importIncludedRestaurants={importIncludedRestaurants}
        memos={memos}
        setMemos={setMemos}
        events={events}
        setEvents={setEvents}
        appSettings={appSettings}
        setAppSettings={setAppSettings}
        hasRestoreSafetyCopy={hasRestoreSafetyCopy}
        restoreSafetyCopy={restoreSafetyCopy}
      />
    ),
    weather: (
      <WeatherView
        back={() => navigateTab("more")}
        location={weatherLocation}
        setLocation={setWeatherLocation}
        savedLocations={savedWeatherLocations}
        setSavedLocations={setSavedWeatherLocations}
      />
    ),
  };
  return (
    <main className="app-shell" ref={shellRef}>
      <style>{`
        .app-shell {
          min-height: 0; height: 100vh; height: var(--visible-height, 100dvh);
          padding: 0; grid-template: minmax(0,1fr) / minmax(0,1fr);
        }
        .app-shell .phone-screen {
          min-height: 0; height: 100%; padding: 0;
          display: grid; grid-template: minmax(0,1fr) auto / minmax(0,1fr);
        }
        .phone-screen .view-content {
          min-height: 0; overflow: hidden auto; overscroll-behavior-y: contain;
          padding: max(18px,env(safe-area-inset-top)) 16px 24px;
          scroll-padding-block: 12px; animation: none;
        }
        .phone-screen .bottom-nav {
          position: static; height: auto; min-height: 62px;
          padding: 4px 4px max(4px,env(safe-area-inset-bottom));
          background: var(--nav-background); backdrop-filter: none;
        }
        .phone-screen .bottom-nav button {
          min-height: 54px; font-size: 12px; font-weight: 600;
          color: #506459; gap: 2px; border-radius: 14px;
        }
        .phone-screen .bottom-nav button.active { background: #f3f8f4; color: #16593c; font-weight: 800; }
        .phone-screen .bottom-nav button span { font-size: 18px; line-height: 22px; }
        .view-content:has(.restaurant-editor-overlay,.map-picking,.restaurant-capture-preview) { overflow: hidden; }
        .restaurant-editor-overlay,.voice-overlay,.restaurant-capture-preview { max-height: var(--visible-height,100dvh); overflow-y: auto; overscroll-behavior: contain; }
        .voice-overlay { z-index: 4000; }
        .view-content .restaurant-map-card { margin-inline: 0; }
        .restaurant-map-card:not(.map-picking) .restaurant-map { height: clamp(235px, min(55dvh, 100dvh - 285px), 540px); }
        .restaurant-toolbar .restaurant-filter { padding-inline: 0; }
        .restaurant-toolbar .restaurant-filter button small { font-size: 11px; }
        .restaurant-list-scope input { flex-basis:100%; min-width:0; width:100%; border:1px solid #c5d4c9; border-radius:12px; padding:10px; font-size:14px; background:white; }
        .restaurant-list .restaurant-list-main,.restaurant-list .restaurant-naver { min-height: 42px; }
        .work-row-menu > button { width:40px; height:40px; }
        .work-toolbar input,.work-quick-entry input { font-size: 14px; }
        .work-quick-entry button,.work-toolbar button { font-size: 12px; }
        .work-line .work-line-title { font-size: 14px !important; }
        .work-line-title small { font-size: 11px; }
        .work-menu-popover { overscroll-behavior:contain; }
        .tool-strip,.batch-bar>div,.map-mode,.visit-switch,.panel-top {display:flex;align-items:center;gap:6px}
        .tool-strip,.map-mode {margin-bottom:10px}
        .tool-strip span {flex:1;font-size:12px;color:#44594e}
        .tool-strip button,.tool-strip select,.batch-bar button,.map-mode button,.panel-top button {
          background:#f7fbf8;color:#254f3d;border:1px solid #c4d6ca;border-radius:11px;
          padding:8px 10px;min-height:39px;font-size:12px;font-weight:700;white-space:nowrap
        }
        .tool-strip button:disabled,.batch-bar button:disabled {opacity:.5}
        .batch-bar {position:sticky;top:0;z-index:40;display:grid;gap:6px;padding:8px;background:#dce7e0;border:1px solid #b1c7b9;border-radius:14px;margin-bottom:10px;box-shadow:0 4px 10px #14382915}
        .batch-bar strong {font-size:12px;flex:1}
        .batch-bar div:last-child button {flex:1;background:#22684b;color:white;padding-inline:5px}
        .batch-bar div:last-child .to-bin {color:#903c32;background:#fff6f1}
        .batch-item {display:flex;gap:12px;align-items:center;min-height:55px;background:#f6faf7;border:1px solid #cedbd1;border-radius:12px;padding:12px;font-size:14px;overflow-wrap:anywhere}
        .batch-item:has(:checked) {border-color:#257958;background:#dcf7e6}
        .batch-item input {width:21px;height:21px;flex:none;accent-color:#216b4a}
        .visit-switch {flex:1;gap:2px;background:#cddbd2;padding:3px;border-radius:12px}
        .visit-switch button {flex:1;padding:6px 3px;background:transparent;border:0;min-height:34px;color:#485e52}
        .visit-switch button[aria-pressed=true] {background:#216b4a;color:white}
        .map-mode>button {padding-inline:8px}
        @media(max-width:359px){.map-mode button,.batch-bar button {font-size:11px;padding-inline:3px}}
        .view-content:has(.expanded-map) {overflow:hidden}
        .view-content:has(.expanded-map)+nav {visibility:hidden}
        .view-content .restaurant-map-card.expanded-map {position:fixed;inset:0;z-index:1200;height:var(--visible-height,100dvh);border:0;border-radius:0;margin:0;display:grid;grid-template-rows:auto minmax(0,1fr);grid-template-columns:minmax(0,1fr)}
        .expanded-map .map-mode {margin:0;padding:max(7px,env(safe-area-inset-top)) 10px 7px}
        .view-content .restaurant-map-card.expanded-map .restaurant-map {height:100%}
        .expanded-map .locate-me,.expanded-map .restaurant-add-map {bottom:max(15px,env(safe-area-inset-bottom));font-size:13px}
        .restaurant-map-card .restaurant-map-preview {bottom:calc(62px + env(safe-area-inset-bottom));z-index:510}
        .places-panel {position:fixed;inset:auto 0 0;z-index:1300;background:#eaf0eb;border-radius:20px 20px 0 0;max-height:65dvh;max-height:calc(var(--visible-height,100dvh) * .65);padding:0 12px max(16px,env(safe-area-inset-bottom));overflow:auto;overscroll-behavior:contain;box-shadow:0 -6px 25px #142c2230}
        .places-panel[hidden]{display:none}
        .panel-top {position:sticky;top:0;z-index:2;padding:10px 0;background:#eaf0eb;justify-content:space-between;font-size:13px;margin-bottom:9px}
        .places-panel .restaurant-selected-card {margin-inline:0}
        .places-panel .restaurant-list {margin:0}
        .places-panel .restaurant-location-status {display:none}
        @media (max-height: 500px) {
          .phone-screen .bottom-nav { min-height: 44px; padding-top: 0; }
          .phone-screen .bottom-nav button { min-height: 42px; }
          .phone-screen .bottom-nav button span { display:none; }
        }
        @media (orientation: landscape) and (max-height: 540px) {
          .app-shell .phone-screen { width: 100%; }
          .phone-screen .view-content { padding-inline: max(20px,env(safe-area-inset-left)) max(20px,env(safe-area-inset-right)); }
        }
        .work-line-list {position:relative;overflow-anchor:none}
        .work-line-list.sorting::before {content:"";position:absolute;inset:0 0 auto;height:var(--slot-height);transform:translateY(var(--slot-y));transition:transform 150ms ease-out;background:#c6dbcf;border:2px dashed #79a58b;border-radius:14px;pointer-events:none}
        .work-line-list.sorting .work-line:not(.dragging){transition:transform 165ms cubic-bezier(.2,.7,.2,1)}
        .work-line-list.sorting .work-line.dragging {z-index:32;box-shadow:0 9px 25px #163d2b40;background:#f8fff9;cursor:grabbing}
        .work-line-list .drag-handle {display:grid;place-items:center;align-self:stretch;min-height:40px;margin:-4px -6px;color:#617c6e;font-size:21px;-webkit-touch-callout:none}
        @media(prefers-reduced-motion:reduce){.work-line-list.sorting::before,.work-line-list.sorting .work-line:not(.dragging){transition:none}}
        .record-card,.record-form,.care-alert {display:grid;gap:12px;padding:15px;background:#f7faf7;border:1px solid #c3d3ca;border-radius:16px;margin-bottom:12px;overflow-wrap:anywhere;grid-template-columns:minmax(0,1fr)}
        .record-form label,.record-card details {display:grid;gap:6px;font-size:13px;color:#365745;font-weight:600;min-width:0}
        .record-tools,.record-card footer,.record-card header,.record-form>div,.place-type {display:flex;align-items:center;gap:7px;justify-content:space-between}
        .record-card header b {color:#226849;font-size:13px;white-space:nowrap}
        .record-tools,.place-type {margin:12px 0}
        .place-type span {font-size:12px;white-space:nowrap}
        .record-card p,.record-hint,.record-form small {white-space:pre-wrap;font-size:13px;color:#53665a;line-height:1.5;margin:0 0 8px}
        .record-tools input,.place-type select,.record-form :is(input,select,textarea){width:100%;min-width:0;max-width:100%;font-size:15px;padding:10px;border-radius:10px;background:white;border:1px solid #bdcec4;color:#183a2c}
        .record-form textarea {min-height:78px}
        :is(.record-tools,.record-card,.record-form,.place-type) button {background:#e3eee6;border-radius:10px;min-height:42px;padding:8px 13px;font-size:13px;font-weight:700;color:#234e38;white-space:nowrap}
        .record-card button.danger {background:transparent;color:#924038;margin-right:auto}
        :is(.record-form,.record-card) button.primary,.record-tools button,.place-type button {background:#22684b;color:white}
        .care-alert {width:100%;background:#fff0d0;color:#734517;font-size:13px;text-align:left;gap:4px}
        .note-tools,.today-notes article,.note-phone{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:8px 0}
        .note-tools button,.today-notes button,.note-links button,.note-links a{border:0;border-radius:10px;padding:9px;background:#edf5f0;color:#24533e;font-size:13px;overflow-wrap:anywhere}
        .today-notes article button:first-child{min-width:0;flex:1;display:grid;text-align:left;gap:4px}
        .today-note-hint,.today-notes p,.note-links{font-size:12px;line-height:1.5;color:#52685e}
        .work-links{grid-column:2/-1;min-width:0}.work-links:empty{display:none}
        .note-links summary{padding:7px 0;cursor:pointer;color:#24644f}
        .note-links>div{display:grid;gap:6px;min-width:0;overflow-wrap:anywhere}
        .note-links a,.note-links button{white-space:normal;text-align:left;min-width:0}
        .work-menu-popover button{font-size:13px;min-height:38px}
        .view-content aside button{padding:7px;border-radius:8px;background:#fff;margin-top:6px;color:#65320e}
      `}</style>
      <section className="phone-screen">
        <div className="view-content" key={tab} ref={contentRef}>
          {draftNotice && <aside role="status" style={{background:"#fff1d8",color:"#713610",fontSize:13,padding:10}}>{draftNotice} <button onClick={()=>setDraftNotice("")}>확인</button></aside>}
          {(problem || external || (!dismissed && used >= 4096)) && (
            <aside role="alert" style={{position:"sticky",top:0,zIndex:65,padding:12,fontSize:13,lineHeight:1.5,borderRadius:14,background:"#fff1d8",color:"#713610",border:"1px solid #daa760"}}>
              <strong>{problem || (external ? "다른 창의 자료가 변경됐어요. 새로고침 후 편집하세요." : "저장공간 부족 주의 · 지금 백업을 권장합니다.")}</strong>
              <div>브라우저 저장량 약 {(used/1024).toFixed(1)} MiB · 기기별 한도 다름</div>
              <div style={{display:"flex",flexWrap:"wrap",gap:12}}>
                {storageReady && <button onClick={exportData}>이 창 백업</button>}
                {problem && storageReady && !external && <button onClick={()=>setRetry(n=>n+1)}>다시 저장</button>}
                {(external || !storageReady) && <button onClick={()=>{if(window.confirm("이 창에만 있는 변경은 사라집니다. 백업 후 새로고침할까요?")) window.location.reload();}}>새로고침</button>}
                {!external && !problem && <button onClick={()=>setDismissed(true)}>닫기</button>}
              </div>
            </aside>
          )}
          {tab==="more" && storageReady && <small>로컬 저장량 약 {used} KiB · 4 MiB부터 사전 알림</small>}
          {storageReady && tab==="home" && alerts.length>0 && <button className="care-alert" onClick={()=>navigateTab("care")}>
            <b>생활 관리 · {alerts.length}건 ›</b><span>{careTime(alerts[0],careToday)} · {alerts[0].title}</span>
          </button>}
          {storageReady && views[tab]}
        </div>
        <nav className="bottom-nav" aria-label="주요 메뉴">
          {menuItems.map((item) => (
            <button
              aria-current={(tab==="care"?"more":tab) === item.id ? "page" : undefined}
              className={(tab==="care"?"more":tab) === item.id ? "active" : ""}
              onClick={() => navigateTab(item.id)}
              key={item.id}
            >
              <span>{item.icon}</span>
              {item.label}
            </button>
          ))}
        </nav>
        {voiceOpen && (
          <VoiceCapture
            close={() => window.history.back()}
            save={saveVoiceEntry}
          />
        )}
      </section>
    </main>
  );
}
