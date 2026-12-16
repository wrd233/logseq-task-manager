import { execFile } from "node:child_process";
import process from "node:process";
import {
  classifyClockToSlot,
  validClockTime,
  validDate,
  type CalendarDiagnostics,
  type CalendarHardEvent,
  type CalendarShieldInfo,
} from "@task-copilot/stage-runtime";

export const MACOS_CALENDAR_TCC_GUIDANCE =
  "请在 macOS「系统设置 -> 隐私与安全性 -> 日历」及「自动化」中，允许当前终端或宿主应用访问「日历」；暂不连接也能继续安排。";

export type OsascriptRunner = (script: string, args: string[], signal?: AbortSignal) => Promise<string>;

type ReadWindow = {
  startDate: string;
  endDate: string;
  dayKey?: string;
  footprintCalendarName: string;
  footprintCalendarEnabled: boolean;
  now?: number;
  forceRefresh?: boolean;
};
type CalendarRead = { events: CalendarHardEvent[]; diagnostics: CalendarDiagnostics };

export interface AppleCalendarBridgeOptions {
  platform?: NodeJS.Platform;
  disabled?: boolean;
  cacheTtlMs?: number;
  errorBackoffMs?: number;
  /** Optional compatibility budget. Zero means background-only, never unlimited. */
  coldBudgetMs?: number;
  readTimeoutMs?: number;
  runOsascript?: OsascriptRunner;
}

const DEFAULT_CACHE_TTL_MS = 5 * 60_000;
const ERROR_BACKOFF_TTL_MS = 3 * 60_000;
const OSASCRIPT_TIMEOUT_MS = 6_000;
const MAX_RETRY_MS = 30 * 60_000;

function defaultRunOsascript(script: string, args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolveDone, rejectDone) => {
    execFile(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", script, ...args],
      { timeout: OSASCRIPT_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, ...(signal ? { signal } : {}) },
      (error, stdout, stderr) => {
        if (error) {
          const stderrText = (stderr || "").trim();
          const killed = Boolean((error as { killed?: boolean }).killed);
          if (stderrText) {
            rejectDone(Object.assign(new Error(stderrText), { code: (error as NodeJS.ErrnoException).code }));
            return;
          }
          if (killed) {
            rejectDone(Object.assign(new Error("OSASCRIPT_TIMEOUT"), { code: "ETIMEDOUT" }));
            return;
          }
          const rawMsg = (error.message || "").trim();
          const cleaned = rawMsg.startsWith("Command failed:") ? "OSASCRIPT_EXEC_FAILED" : rawMsg;
          rejectDone(Object.assign(new Error(cleaned || "OSASCRIPT_FAILED"), { code: (error as NodeJS.ErrnoException).code }));
          return;
        }
        resolveDone(stdout);
      },
    );
  });
}

function isCalendarPermissionError(message: string, code?: string): boolean {
  if (code === "EPERM" || code === "EACCES") return true;
  return /(?:-1743|not authorized|permission|denied|not permitted|不允许|未经授权)/iu.test(message);
}

const READ_HARD_EVENTS_JXA = `
function run(argv) {
  var startParts = String(argv[0]).split("-").map(Number);
  var endParts = String(argv[1]).split("-").map(Number);
  var excludeName = String(argv[2] || "");
  var rangeStart = new Date(startParts[0], startParts[1] - 1, startParts[2], 0, 0, 0, 0);
  var rangeEnd = new Date(endParts[0], endParts[1] - 1, endParts[2], 23, 59, 59, 999);
  var app = Application("Calendar");
  var cals = app.calendars();
  var pad = function(n) { return n < 10 ? "0" + n : String(n); };
  var fmtDate = function(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
  var fmtTime = function(d) { return pad(d.getHours()) + ":" + pad(d.getMinutes()); };
  var out = [];
  var calendarsRead = 0;
  for (var i = 0; i < cals.length; i++) {
    var cal = cals[i];
    var calName = String(cal.name());
    if (excludeName && calName === excludeName) continue;
    var events = cal.events.whose({
        _and: [
          { startDate: { _greaterThanEquals: rangeStart } },
          { startDate: { _lessThanEquals: rangeEnd } }
        ]
    })();
    calendarsRead++;
    for (var j = 0; j < events.length; j++) {
      var ev = events[j];
      if (ev.alldayEvent()) continue;
      var s = ev.startDate();
      var eDate = ev.endDate();
      if (!s || !eDate || eDate.getTime() <= s.getTime()) continue;
      var dur = Math.round((eDate.getTime() - s.getTime()) / 60000);
      if (dur <= 0 || dur >= 1440) continue;
      var uid = "";
      try { uid = String(ev.uid()); } catch (e2) { uid = calName + "-" + s.getTime() + "-" + j; }
      var title = String(ev.summary() || "").trim() || "已有安排";
      out.push({
        id: uid,
        title: title.trim().slice(0, 160),
        calendarName: calName.slice(0, 80),
        date: fmtDate(s),
        startTime: fmtTime(s),
        endTime: fmtTime(eDate),
        durationMinutes: dur
      });
    }
  }
  return calendarsRead ? JSON.stringify(out) : "TC_CALENDAR_NONE";
}
`;

const CREATE_SHIELD_JXA = `
function run(argv) {
  var dateStr = String(argv[0]);
  var startStr = String(argv[1]);
  var endStr = String(argv[2]);
  var title = String(argv[3]);
  var preferredCal = String(argv[4] || "");
  var notes = String(argv[5] || "");
  var dp = dateStr.split("-").map(Number);
  var sp = startStr.split(":").map(Number);
  var ep = endStr.split(":").map(Number);
  var startDate = new Date(dp[0], dp[1] - 1, dp[2], sp[0], sp[1], 0, 0);
  var endDate = new Date(dp[0], dp[1] - 1, dp[2], ep[0], ep[1], 0, 0);
  var app = Application("Calendar");
  var cals = app.calendars();
  var target = null;
  if (preferredCal) {
    for (var i = 0; i < cals.length; i++) {
      try { if (String(cals[i].name()) === preferredCal && cals[i].writable()) { target = cals[i]; break; } } catch (e) {}
    }
  }
  if (!target) {
    for (var j = 0; j < cals.length; j++) {
      try {
        var nm = String(cals[j].name());
        if (cals[j].writable() && nm !== "Birthdays" && nm !== "生日" && nm !== "Siri Suggestions") {
          target = cals[j];
          break;
        }
      } catch (e2) {}
    }
  }
  if (!target) throw new Error("NO_WRITABLE_CALENDAR");
  var ev = app.Event({
    summary: title,
    startDate: startDate,
    endDate: endDate,
    description: notes
  });
  target.events.push(ev);
  return JSON.stringify({ eventId: String(ev.uid()), calendarName: String(target.name()) });
}
`;

const WRITE_FOOTPRINT_JXA = `
function run(argv) {
  var calName = String(argv[0] || "Task Copilot 足迹");
  var title = String(argv[1]);
  var startMs = Number(argv[2]);
  var endMs = Number(argv[3]);
  var notes = String(argv[4] || "");
  var app = Application("Calendar");
  var cals = app.calendars();
  var target = null;
  for (var i = 0; i < cals.length; i++) {
    try { if (String(cals[i].name()) === calName) { target = cals[i]; break; } } catch (e) {}
  }
  if (!target) {
    target = app.Calendar({ name: calName });
    app.calendars.push(target);
  }
  var ev = app.Event({
    summary: title,
    startDate: new Date(startMs),
    endDate: new Date(endMs),
    description: notes
  });
  target.events.push(ev);
  return JSON.stringify({ eventId: String(ev.uid()), calendarName: calName });
}
`;

function calendarWriteId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  return id && id !== "null" && id !== "undefined" ? id : null;
}

export function parseRawHardEvents(rawJson: string): CalendarHardEvent[] {
  const parsed = JSON.parse(rawJson) as unknown;
  if (!Array.isArray(parsed)) throw new Error("日程格式无法辨认");
  const out: CalendarHardEvent[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : null;
    const title = typeof rec.title === "string" && rec.title.trim() ? rec.title.trim().slice(0, 160) : null;
    const calendarName = typeof rec.calendarName === "string" && rec.calendarName.trim() ? rec.calendarName.trim().slice(0, 80) : "日历";
    if (!id || !title || !validDate(rec.date) || !validClockTime(rec.startTime) || !validClockTime(rec.endTime)) continue;
    const durationMinutes =
      typeof rec.durationMinutes === "number" && Number.isFinite(rec.durationMinutes) && rec.durationMinutes > 0
        ? Math.round(rec.durationMinutes)
        : 30;
    out.push({
      id,
      title,
      calendarName,
      date: rec.date,
      startTime: rec.startTime,
      endTime: rec.endTime,
      startAt: `${rec.date}T${rec.startTime}`,
      endAt: `${rec.date}T${rec.endTime}`,
      durationMinutes,
      slotId: classifyClockToSlot(rec.startTime),
      ...(title.startsWith("[主线护盾]") ? { isShield: true } : {}),
    });
  }
  if (out.length !== parsed.length) throw new Error("未能读取完整日程");
  out.sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime) || a.id.localeCompare(b.id));
  return out;
}

export class AppleCalendarBridge {
  private readonly platform: NodeJS.Platform;
  private readonly disabled: boolean;
  private readonly cacheTtlMs: number;
  private readonly errorBackoffMs: number;
  private readonly coldBudgetMs: number;
  private readonly runOsascript: OsascriptRunner;
  private readonly readTimeoutMs: number;
  onBackgroundResult?: () => void;
  private cache: (CalendarRead & { key: string; expiresAt: number; failures: number }) | undefined;
  private refreshInFlight: {
    key: string;
    startedAt: number;
    controller: AbortController;
    pendingShown: boolean;
    promise: Promise<CalendarRead>;
  } | undefined;

  constructor(options: AppleCalendarBridgeOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.disabled = options.disabled ?? process.env.TASK_COPILOT_DISABLE_APPLE_CALENDAR === "1";
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.errorBackoffMs = options.errorBackoffMs ?? ERROR_BACKOFF_TTL_MS;
    this.coldBudgetMs = Math.max(0, options.coldBudgetMs ?? 0);
    this.readTimeoutMs = Math.max(1, options.readTimeoutMs ?? OSASCRIPT_TIMEOUT_MS);
    this.runOsascript = options.runOsascript ?? defaultRunOsascript;
  }

  invalidateCache(): void {
    this.cache = undefined;
    this.refreshInFlight?.controller.abort();
    this.refreshInFlight = undefined;
  }

  private startRefresh(key: string, input: ReadWindow) {
    if (this.refreshInFlight?.key === key) return this.refreshInFlight;
    // A result for a switched week, changed exclusion calendar, or pre-write
    // scope cannot populate the new cache (even if the runner ignores abort).
    this.refreshInFlight?.controller.abort();
    const controller = new AbortController();
    const startedAt = Date.now();
    const previous = this.cache?.key === key ? this.cache : undefined;
    const { footprintCalendarName, footprintCalendarEnabled } = input;
    const probe = async (): Promise<CalendarRead> => {
      const checkedAt = input.now ?? startedAt;
      const base = { checkedAt, footprintCalendarName, footprintCalendarEnabled };
      const deadline = setTimeout(() => {
        controller.abort(Object.assign(new Error("OSASCRIPT_TIMEOUT"), { code: "ETIMEDOUT" }));
      }, this.readTimeoutMs);
      const interrupted = new Promise<never>((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
      });
      let result: CalendarRead;
      try {
        controller.signal.throwIfAborted();
        const args = [input.startDate, input.endDate, footprintCalendarName];
        const stdout = await Promise.race([
          this.runOsascript(READ_HARD_EVENTS_JXA, args, controller.signal), interrupted,
        ]);
        if (stdout.trim() === "TC_CALENDAR_NONE") {
          result = { events: [], diagnostics: {
            ...base, status: "unavailable", availability: "unconnected", eventCount: 0,
            message: "还没有可读取的日历。",
          } };
        } else {
          const events = parseRawHardEvents(stdout.trim());
          result = { events, diagnostics: {
            ...base, status: "ok", availability: "ok", throughDate: input.endDate, eventCount: events.length,
          } };
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const code = (error as NodeJS.ErrnoException)?.code;
        const denied = isCalendarPermissionError(message, code);
        const timedOut = code === "ETIMEDOUT" || message === "OSASCRIPT_TIMEOUT";
        const events = denied ? [] : previous?.events ?? [];
        const reason = denied ? "Apple 日历未授权。"
          : timedOut ? "读取日历超时，可能正在等你确认访问权限。"
            : `读取 Apple 日历失败：${message.slice(0, 160)}`;
        result = { events, diagnostics: {
          ...base, status: denied ? "permission-denied" : "error",
          availability: denied ? "denied" : "error", eventCount: events.length,
          ...(code ? { errorCode: code } : {}),
          message: events.length ? reason + "仅显示上次读到的安排，不估算空闲时间。" : reason,
          ...(denied || timedOut ? { guidance: MACOS_CALENDAR_TCC_GUIDANCE } : {}),
        } };
      } finally {
        clearTimeout(deadline);
      }
      if (this.refreshInFlight?.controller !== controller) {
        return { events: [], diagnostics: {
          ...base, status: "unavailable", availability: "unconnected", eventCount: 0,
          message: "日历范围已变化，请刷新后核对。",
        } };
      }
      const failures = result.diagnostics.availability === "ok" ? 0 : (previous?.failures ?? 0) + 1;
      const ttl = failures ? Math.min(MAX_RETRY_MS, this.errorBackoffMs * 2 ** Math.min(failures - 1, 16))
        : this.cacheTtlMs;
      this.cache = { key, ...result, failures, expiresAt: (input.now ?? Date.now()) + ttl };
      if (this.refreshInFlight.pendingShown) this.onBackgroundResult?.();
      return result;
    };
    // Defer the process launch to a microtask so registration precedes any
    // synchronous failure and a cancelled request never starts a second read.
    const promise = Promise.resolve().then(probe).finally(() => {
      if (this.refreshInFlight?.controller === controller) this.refreshInFlight = undefined;
    });
    this.refreshInFlight = { key, startedAt, controller, pendingShown: false, promise };
    return this.refreshInFlight;
  }

  async readHardEvents(input: ReadWindow): Promise<CalendarRead> {
    const now = input.now ?? Date.now();
    const { footprintCalendarName, footprintCalendarEnabled } = input;
    const local = { footprintCalendarName, footprintCalendarEnabled, checkedAt: now, eventCount: 0 };
    if (this.disabled || this.platform !== "darwin") {
      return { events: [], diagnostics: {
        ...local, status: this.disabled ? "disabled" : "unavailable", availability: "unconnected",
        message: this.disabled ? "未连接 Apple 日历。" : "这台设备无法连接 Apple 日历。",
      } };
    }
    const key = JSON.stringify([input.dayKey, input.startDate, input.endDate, footprintCalendarName, footprintCalendarEnabled]);
    if ((this.cache && this.cache.key !== key) || (this.refreshInFlight && this.refreshInFlight.key !== key)) {
      this.invalidateCache();
    }
    const cache = this.cache;
    if (cache && cache.expiresAt > now && (!input.forceRefresh || cache.failures > 0)) {
      return structuredClone({ events: cache.events, diagnostics: cache.diagnostics });
    }
    const refresh = this.startRefresh(key, input);
    if (input.forceRefresh) return structuredClone(await refresh.promise);
    if (cache) {
      refresh.pendingShown = true;
      const { events, diagnostics } = structuredClone({ events: cache.events, diagnostics: cache.diagnostics });
      if (diagnostics.availability === "ok") {
        diagnostics.availability = "unconnected";
        diagnostics.message = "日历更新中，仍显示上次读到的安排。";
        delete diagnostics.throughDate;
      }
      return { events, diagnostics };
    }

    // A pending read must not imply an empty, free calendar. The default
    // only accepts an already-settled adapter in this turn; no JXA wait.
    const pending: CalendarRead = { events: [], diagnostics: {
      ...local, status: "ok", availability: "unconnected",
      message: "正在读取日历，暂不估算空闲时间。",
    } };
    const remaining = this.coldBudgetMs - (Date.now() - refresh.startedAt);
    let cancel = () => {};
    try {
      const budget = new Promise<CalendarRead>((resolve) => {
        if (remaining > 0) {
          const timer = setTimeout(resolve, remaining, pending);
          cancel = () => clearTimeout(timer);
        } else {
          const immediate = setImmediate(resolve, pending);
          cancel = () => clearImmediate(immediate);
        }
      });
      const answer = await Promise.race([refresh.promise, budget]);
      if (answer === pending) refresh.pendingShown = true;
      return structuredClone(answer);
    } finally { cancel(); }
  }

  async createShieldEvent(input: {
    date: string;
    startTime?: string;
    endTime?: string;
    title: string;
    calendarName?: string;
    notes?: string;
    now?: number;
  }): Promise<
    | { ok: true; shield: CalendarShieldInfo }
    | { ok: false; status: "permission-denied" | "unavailable" | "disabled" | "error"; message: string; guidance?: string }
  > {
    const now = input.now ?? Date.now();
    const startTime = input.startTime ?? "09:30";
    const endTime = input.endTime ?? "11:30";
    if (!validDate(input.date) || !validClockTime(startTime) || !validClockTime(endTime) || endTime <= startTime) {
      return { ok: false, status: "error", message: "护盾块日期或起止时间无效。" };
    }
    if (this.disabled) {
      return { ok: false, status: "disabled", message: "Apple 日历桥接已禁用，未写入护盾块。" };
    }
    if (this.platform !== "darwin") {
      return { ok: false, status: "unavailable", message: "当前非 macOS 环境，无法写入 Apple 日历。" };
    }
    const summary = input.title.startsWith("[主线护盾]") ? input.title : `[主线护盾] ${input.title}`;
    try {
      const stdout = await this.runOsascript(CREATE_SHIELD_JXA, [
        input.date,
        startTime,
        endTime,
        summary.slice(0, 160),
        input.calendarName ?? "",
        (input.notes ?? "由 Task Copilot 创建的单个上午主线保护块。").slice(0, 300),
      ]);
      const parsed = JSON.parse(stdout.trim()) as { eventId?: string; calendarName?: string };
      this.invalidateCache();
      const eventId = calendarWriteId(parsed?.eventId);
      if (!eventId) return { ok: false, status: "error", message: "未收到日历确认，请打开日历核对后再试。" };
      return {
        ok: true,
        shield: {
          eventId,
          calendarName: parsed.calendarName || input.calendarName || "日历",
          date: input.date,
          startTime,
          endTime,
          createdAt: now,
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const code = (error as NodeJS.ErrnoException)?.code;
      const denied = isCalendarPermissionError(message, code);
      return {
        ok: false,
        status: denied ? "permission-denied" : "error",
        message: denied ? "写入 Apple 日历护盾块被系统权限拦截。" : `写入日历护盾失败：${message.slice(0, 160)}`,
        ...(denied ? { guidance: MACOS_CALENDAR_TCC_GUIDANCE } : {}),
      };
    }
  }

  async writeFocusFootprint(input: {
    title: string;
    startedAt: number;
    endedAt: number;
    stopNote?: string;
    calendarName: string;
  }): Promise<{ ok: true; eventId: string } | { ok: false; message: string }> {
    if (this.disabled || this.platform !== "darwin") {
      return { ok: false, message: "Apple 日历足迹未启用或不可用。" };
    }
    if (!Number.isFinite(input.startedAt) || !Number.isFinite(input.endedAt) || input.endedAt - input.startedAt < 60_000) {
      return { ok: false, message: "专注时长不足 1 分钟，跳过写入足迹。" };
    }
    try {
      const stdout = await this.runOsascript(WRITE_FOOTPRINT_JXA, [
        input.calendarName,
        input.title.slice(0, 160),
        String(Math.floor(input.startedAt)),
        String(Math.floor(input.endedAt)),
        (input.stopNote ? `停点便条：${input.stopNote}` : "由 Task Copilot 记录的真实专注足迹。").slice(0, 300),
      ]);
      const parsed = JSON.parse(stdout.trim()) as { eventId?: string };
      const eventId = calendarWriteId(parsed?.eventId);
      return eventId ? { ok: true, eventId } : { ok: false, message: "未收到日历确认，请核对专注足迹。" };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message.slice(0, 160) : "写入专注足迹失败。" };
    }
  }
}
