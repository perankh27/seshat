import { api } from "../api";
import { tx } from "../i18n";
import type { EntityListItem, PredicateDef } from "../types";
import { toLocalDayKey } from "./format";
import { extractOpenJournalTasks, shiftDayKey } from "./journalTasks";

export interface ReminderPrefs {
  enabled: boolean;
  notifyDueTasks: boolean;
  notifyBirthdays: boolean;
  lastNotifiedDay?: string;
}

const PREFS_KEY = "seshat_reminder_prefs_v1";

export function loadReminderPrefs(): ReminderPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ReminderPrefs>;
      return {
        enabled: Boolean(parsed.enabled),
        notifyDueTasks: parsed.notifyDueTasks !== false,
        notifyBirthdays: parsed.notifyBirthdays !== false,
        lastNotifiedDay: typeof parsed.lastNotifiedDay === "string" ? parsed.lastNotifiedDay : undefined,
      };
    }
  } catch {
    // ignore
  }
  return { enabled: false, notifyDueTasks: true, notifyBirthdays: true };
}

export function saveReminderPrefs(prefs: ReminderPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

export function isNotificationSupported(): boolean {
  return typeof window !== "undefined" && "Notification" in window;
}

export async function requestReminderPermission(): Promise<NotificationPermission | "unsupported"> {
  if (!isNotificationSupported()) return "unsupported";
  if (Notification.permission === "granted") return "granted";
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export function sendTestNotification(): boolean {
  if (!isNotificationSupported() || Notification.permission !== "granted") return false;
  new Notification("Seshat", {
    body: tx(
      "Erinnerungen sind aktiv! Du wirst einmal täglich über fällige Aufgaben und Geburtstage informiert.",
      "Reminders are active! You will be notified once daily about due tasks and birthdays.",
    ),
    icon: "/icon-192.png",
  });
  return true;
}

export async function checkAndFireDailyReminders(
  entities: EntityListItem[],
  predicates: PredicateDef[],
): Promise<void> {
  if (!isNotificationSupported() || Notification.permission !== "granted") return;
  const prefs = loadReminderPrefs();
  if (!prefs.enabled) return;

  const today = toLocalDayKey(new Date());
  if (prefs.lastNotifiedDay === today) return;

  const lines: string[] = [];

  if (prefs.notifyDueTasks) {
    try {
      const fromDay = shiftDayKey(today, -7);
      const notes = await api.listJournalNotes(fromDay, today);
      const lookup = new Map(entities.map((e) => [e.id, { title: e.title, icon: e.icon }]));
      const tasks = extractOpenJournalTasks(notes, lookup);
      const todayTasks = tasks.filter((t) => t.dayKey === today);
      const overdueTasks = tasks.filter((t) => t.dayKey < today);
      const prioCount = tasks.filter((t) => t.isPriority).length;
      if (todayTasks.length > 0 || overdueTasks.length > 0) {
        const parts: string[] = [];
        if (todayTasks.length > 0) {
          parts.push(tx(`${todayTasks.length} heute`, `${todayTasks.length} today`));
        }
        if (overdueTasks.length > 0) {
          parts.push(tx(`${overdueTasks.length} überfällig`, `${overdueTasks.length} overdue`));
        }
        if (prioCount > 0) {
          parts.push(tx(`${prioCount} wichtig (!)`, `${prioCount} priority (!)`));
        }
        lines.push(`${tx("Aufgaben:", "Tasks:")} ${parts.join(" · ")}`);
      }
    } catch {
      // ignore reminder fetch error
    }
  }

  if (prefs.notifyBirthdays) {
    try {
      const bdayPred = predicates.find((p) => {
        const s = p.slug.toLowerCase();
        const t = p.title.toLowerCase();
        return (
          s === "geburtsdatum" ||
          s === "geburtstag" ||
          s === "birthday" ||
          t === "geburtsdatum" ||
          t === "birthday"
        );
      });
      if (bdayPred) {
        const mmdd = today.slice(5, 10); // MM-DD
        const entries = await api.listTimelineFiltered({
          predicateId: bdayPred.id,
          limit: 500,
        });
        const names = new Set<string>();
        for (const e of entries) {
          const val = (e.fact.valueText ?? "").trim();
          const m = /(\d{2})-(\d{2})$/.exec(val) ?? /^\d{4}-(\d{2}-\d{2})/.exec(val);
          const candidate = m ? (m.length === 3 ? `${m[1]}-${m[2]}` : m[1]) : "";
          if (candidate === mmdd) {
            names.add(`${e.subject.icon} ${e.subject.title}`);
          }
        }
        if (names.size > 0) {
          lines.push(
            `${tx("🎂 Heute Geburtstag:", "🎂 Birthdays today:")} ${Array.from(names).join(", ")}`,
          );
        }
      }
    } catch {
      // ignore
    }
  }

  saveReminderPrefs({ ...prefs, lastNotifiedDay: today });

  if (lines.length > 0) {
    new Notification(tx("Seshat — Tagesübersicht", "Seshat — Daily Digest"), {
      body: lines.join("\n"),
      icon: "/icon-192.png",
    });
  }
}
