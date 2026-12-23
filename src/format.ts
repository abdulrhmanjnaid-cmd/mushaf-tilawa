import { toArabicDigits } from "./quranData";
import { translateErrorClass } from "./tilawaEngine";
import { $ } from "./dom";

export function formatErrorClassLabel(errorClass: string): string {
  if (errorClass === "manual_flag") return "موضع محدد للمراجعة";
  if (errorClass === "off_sequence") return "خروج عن الموضع";
  return translateErrorClass(errorClass);
}

export function formatRelativeDaysAr(timestamp: number): string {
  const diffMs = Math.max(0, Date.now() - timestamp);
  const days = Math.floor(diffMs / 86_400_000);
  if (days === 0) return "اليوم";
  if (days === 1) return "أمس";
  if (days === 2) return "منذ يومين";
  if (days <= 10) return `منذ ${toArabicDigits(days)} أيام`;
  return `منذ ${toArabicDigits(days)} يوماً`;
}

export function formatDurationAr(ms: number): string {
  const totalSec = Math.max(1, Math.round(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const mm = (mins < 10 ? "٠" : "") + toArabicDigits(mins);
  const ss = (secs < 10 ? "٠" : "") + toArabicDigits(secs);
  return `${mm}:${ss}`;
}

export function normalizeArabicForSearch(text: string): string {
  return text
    .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/\s+/g, " ")
    .trim();
}
