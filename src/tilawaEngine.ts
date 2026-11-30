import {
  MicrophoneError,
  ModelBudgetError,
  ModelIntegrityError,
  SessionEndedError,
  TilawaLoadError,
  type EngineEvent,
  type LoadProgress,
  type Tilawa,
  type TilawaSession,
  type TrackerState,
  type WordRef,
  type Microphone,
} from "@tilawa/core";
import { createTilawa, prepareMicrophone } from "@tilawa/core/web";
import type { MistakeItem, MushafPageData } from "./types";

export interface RecitationCallbacks {
  onProgress: (p: LoadProgress) => void;
  onTrackerState: (state: TrackerState) => void;
  onWordReached: (word: WordRef) => void;
  onMistakeConfirmed: (mistake: MistakeItem) => void;
  onMistakeResolved: (id: string) => void;
  onMicLevel: (db: number) => void;
  onError: (message: string) => void;
}

const ERROR_CLASS_AR: Record<string, string> = {
  wrong_word: "كلمة مختلفة",
  omitted_word: "كلمة محذوفة",
  added_word: "كلمة زائدة",
  skipped_passage: "تجاوز مقطع",
};

export function translateErrorClass(errorClass: string): string {
  return ERROR_CLASS_AR[errorClass] ?? "ملاحظة حفظ";
}

function formatTilawaError(err: unknown): string {
  if (err instanceof MicrophoneError) {
    if (err.reason === "denied") {
      return "تم رفض إذن الميكروفون. يرجى السماح للمتصفح باستخدام الميكروفون من الإعدادات.";
    }
    if (err.reason === "insecure-context") {
      return "يتطلب الميكروفون فتح التطبيق عبر رابط آمن (HTTPS أو localhost).";
    }
    return "لم يتم العثور على ميكروفون متاح على هذا الجهاز.";
  }
  if (err instanceof ModelIntegrityError) {
    return "تلف ملف النموذج أثناء التحميل. يرجى المحاولة مرة أخرى بإنترنت مستقر.";
  }
  if (err instanceof ModelBudgetError) {
    return "المساحة المخصصة لتخزين النماذج في المتصفح ممتلئة (الحد 200 ميجابايت).";
  }
  if (err instanceof TilawaLoadError) {
    return "تعذّر تحميل محرك التلاوة. تأكد من الاتصال بالإنترنت في أول تشغيل فقط.";
  }
  if (err instanceof SessionEndedError) {
    return "انتهت جلسة التلاوة.";
  }
  if (err instanceof Error && err.name === "AbortError") {
    return "تم إلغاء تحميل النموذج.";
  }
  return "حدث خطأ غير متوقع في محرك التلاوة. حاول مرة أخرى.";
}

export class TilawaController {
  private tilawa: Tilawa | null = null;
  private loadingPromise: Promise<Tilawa> | null = null;
  private session: TilawaSession | null = null;
  private mic: Microphone | null = null;
  private unsubscribe: (() => void) | null = null;
  private active = false;
  private currentMode: "free" | "memorization" = "free";

  get isListening(): boolean {
    return this.active;
  }

  get mode(): "free" | "memorization" {
    return this.currentMode;
  }

  get isModelReady(): boolean {
    return this.tilawa !== null;
  }

  get modelInfoSummary(): string | null {
    if (!this.tilawa) return null;
    const tierAr = this.tilawa.model.tier === "lite" ? "خفيف (Lite)" : "كامل (Full)";
    return `نموذج ${tierAr} · ${this.tilawa.model.backend}`;
  }

  async ensureLoaded(onProgress?: (p: LoadProgress) => void): Promise<Tilawa> {
    if (this.tilawa) return this.tilawa;
    if (this.loadingPromise) return this.loadingPromise;

    // Force WASM backend to avoid WebGPU JSEP kernel crashes across desktop/mobile GPUs
    this.loadingPromise = createTilawa({
      tier: "auto",
      providers: ["wasm"],
      onProgress,
    })
      .then((instance) => {
        this.tilawa = instance;
        return instance;
      })
      .finally(() => {
        this.loadingPromise = null;
      });

    return this.loadingPromise;
  }

  /**
   * Starts recitation tracking.
   * By default (lockToPage = false), uses startFreeRecitation() so the reader can
   * start from ANY ayah in the Quran and seamlessly continue across pages without stopping.
   */
  async start(
    page: MushafPageData,
    lockToPage: boolean,
    callbacks: RecitationCallbacks,
    strictSequence = false,
    startSurahOverride?: number
  ): Promise<void> {
    if (this.active) {
      await this.stop();
    }

    // Call synchronously inside tap handler for iOS Safari compatibility
    let prepared: ReturnType<typeof prepareMicrophone> | undefined;
    try {
      prepared = prepareMicrophone();
    } catch (err) {
      callbacks.onError(formatTilawaError(err));
      return;
    }

    try {
      const tilawa = await this.ensureLoaded(callbacks.onProgress);

      let session: TilawaSession;
      const useMemorization = (lockToPage || strictSequence) && page.ayahs.length > 0;
      if (useMemorization) {
        const targetSurah = startSurahOverride ?? page.ayahs[0].surah;
        const surahAyahs = page.ayahs.filter((a) => a.surah === targetSurah);
        const activeAyahs = surahAyahs.length > 0 ? surahAyahs : page.ayahs;
        const surah = activeAyahs[0].surah;
        const fromAyah = activeAyahs[0].ayah;
        const toAyah = activeAyahs[activeAyahs.length - 1].ayah;
        session = tilawa.startMemorization(
          { surah, fromAyah, toAyah },
          { confirm: { after: "next-word" } }
        );
        this.currentMode = "memorization";
      } else {
        session = tilawa.startFreeRecitation({
          confirm: { after: "next-word" },
        });
        this.currentMode = "free";
      }

      this.session = session;
      this.unsubscribe = session.subscribe((event: EngineEvent) => {
        if (event.type === "position") {
          callbacks.onTrackerState(event.state);

          if (session.mode === "memorization") {
            if (event.expected) {
              callbacks.onWordReached(event.expected);
            } else if (event.state === "locked" && event.observed[0]?.word) {
              callbacks.onWordReached(event.observed[0].word);
            }
          } else if (event.state === "locked" && event.observed[0]?.word) {
            callbacks.onWordReached(event.observed[0].word);
          }
        } else if (event.type === "checker") {
          if (event.state === "confirmed") {
            const loc = event.location;
            callbacks.onMistakeConfirmed({
              id: event.id,
              wordKey: `${loc.surah}:${loc.ayah}:${loc.word}`,
              surah: loc.surah,
              ayah: loc.ayah,
              word: loc.word,
              errorClass: event.errorClass,
            });
          } else if (event.state === "resolved") {
            callbacks.onMistakeResolved(event.id);
          }
        }
      });

      this.mic = await tilawa.listen(session, {
        prepared,
        onLevel: (db) => callbacks.onMicLevel(db),
        onError: (err) => {
          callbacks.onError(formatTilawaError(err));
        },
      });
      this.active = true;
    } catch (err) {
      prepared?.release();
      await this.cleanupSession();
      callbacks.onError(formatTilawaError(err));
    }
  }

  async stop(): Promise<void> {
    this.active = false;
    await this.cleanupSession();
  }

  private async cleanupSession(): Promise<void> {
    const mic = this.mic;
    const unsub = this.unsubscribe;
    const session = this.session;
    this.mic = null;
    this.unsubscribe = null;
    this.session = null;

    try {
      if (mic) await mic.stop();
    } catch {
      // ignore
    }
    try {
      unsub?.();
    } catch {
      // ignore
    }
    try {
      session?.dispose();
    } catch {
      // ignore
    }
  }
}
