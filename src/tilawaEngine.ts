/// <reference types="vite/client" />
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
import type { MistakeItem, ModelTier, MushafPageData } from "./types";

export interface RecitationCallbacks {
  onProgress: (p: LoadProgress) => void;
  onTrackerState: (state: TrackerState) => void;
  onWordReached: (word: WordRef, observedWord?: WordRef) => void;
  onMistakeConfirmed: (mistake: MistakeItem) => void;
  onMistakeResolved: (id: string) => void;
  onMicLevel: (db: number) => void;
  onError: (message: string) => void;
  onHold?: () => void;
}

export interface StartEngineOptions {
  lockToPage: boolean;
  modelTier: ModelTier;
  vadEnabled: boolean;
  startSurah?: number;
  startAyah?: number;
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

export function formatTilawaError(err: unknown): string {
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
  private loadedTier: ModelTier | null = null;
  private loadingPromise: Promise<Tilawa> | null = null;
  private loadingTier: ModelTier | null = null;
  private loadAbort: AbortController | null = null;
  // من ينضم إلى تحميل جارٍ (تجهيز مسبق) يتلقى تقدّمه أيضاً
  private progressListeners = new Set<(p: LoadProgress) => void>();
  private lastProgress: LoadProgress | null = null;
  private session: TilawaSession | null = null;
  private mic: Microphone | null = null;
  private unsubscribe: (() => void) | null = null;
  private active = false;
  private currentMode: "free" | "memorization" = "free";
  private activeSurahInMemorization: number | null = null;

  get isListening(): boolean {
    return this.active;
  }

  get mode(): "free" | "memorization" {
    return this.currentMode;
  }

  get memorizationSurah(): number | null {
    return this.currentMode === "memorization" ? this.activeSurahInMemorization : null;
  }

  get isModelReady(): boolean {
    return this.tilawa !== null;
  }

  get actualLoadedTier(): "full" | "lite" | null {
    const t = this.tilawa?.model.tier;
    if (t === "full" || t === "lite") return t;
    return null;
  }

  get modelInfoSummary(): string | null {
    if (!this.tilawa) return null;
    const tierAr = this.tilawa.model.tier === "lite" ? "خفيف (Lite)" : "عالي الدقة (Full)";
    return `نموذج ${tierAr} · ${this.tilawa.model.backend}`;
  }

  async resetModel(): Promise<void> {
    await this.stop();
    if (this.loadAbort) {
      this.loadAbort.abort();
      this.loadAbort = null;
    }
    const prev = this.tilawa;
    this.tilawa = null;
    this.loadedTier = null;
    this.loadingPromise = null;
    this.loadingTier = null;
    try {
      await prev?.dispose();
    } catch {
      // ignore dispose errors
    }
  }

  async ensureLoaded(
    onProgress?: (p: LoadProgress) => void,
    tier: ModelTier = "auto"
  ): Promise<Tilawa> {
    if (this.tilawa && this.loadedTier === tier) return this.tilawa;

    if (this.loadingPromise) {
      if (this.loadingTier === tier) {
        if (onProgress) {
          this.progressListeners.add(onProgress);
          if (this.lastProgress) onProgress(this.lastProgress);
        }
        return this.loadingPromise;
      }
      // Abort previous in-flight load for a different tier
      this.loadAbort?.abort();
      try {
        await this.loadingPromise;
      } catch {
        // expected AbortError or load failure
      }
    }

    if (this.tilawa && this.loadedTier !== tier) {
      await this.resetModel();
    }

    const controller = new AbortController();
    this.loadAbort = controller;
    this.loadingTier = tier;
    this.lastProgress = null;
    this.progressListeners = new Set(onProgress ? [onProgress] : []);

    // Force WASM backend to avoid WebGPU JSEP kernel crashes across desktop/mobile GPUs
    const promise = createTilawa({
      tier,
      providers: ["wasm"],
      // ملفات التشغيل من داخل التطبيق (مخزّنة دون إنترنت) بدل tilawa.dev
      wasmPaths: import.meta.env.PROD ? new URL("./ort/1.30.0/", document.baseURI).href : undefined,
      onProgress: (p) => {
        this.lastProgress = p;
        this.progressListeners.forEach((listener) => listener(p));
      },
      signal: controller.signal,
    })
      .then((instance) => {
        if (this.loadAbort === controller) {
          this.tilawa = instance;
          this.loadedTier = tier;
        }
        return instance;
      })
      .finally(() => {
        if (this.loadingPromise === promise) {
          this.loadingPromise = null;
          this.loadingTier = null;
          this.progressListeners.clear();
        }
        if (this.loadAbort === controller) {
          this.loadAbort = null;
        }
      });

    this.loadingPromise = promise;
    return promise;
  }

  async start(
    page: MushafPageData,
    options: StartEngineOptions,
    callbacks: RecitationCallbacks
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
      const tilawa = await this.ensureLoaded(callbacks.onProgress, options.modelTier);

      let session: TilawaSession;
      const useMemorization = options.lockToPage && page.ayahs.length > 0;
      if (useMemorization) {
        const targetSurah = options.startSurah ?? page.ayahs[0].surah;
        const surahAyahs = page.ayahs.filter((a) => a.surah === targetSurah);
        const activeAyahs = surahAyahs.length > 0 ? surahAyahs : page.ayahs;
        const surah = activeAyahs[0].surah;
        const firstPageAyah = activeAyahs[0].ayah;
        const lastPageAyah = activeAyahs[activeAyahs.length - 1].ayah;
        const fromAyah =
          options.startAyah &&
          options.startAyah >= firstPageAyah &&
          options.startAyah <= lastPageAyah
            ? options.startAyah
            : firstPageAyah;
        session = tilawa.startMemorization(
          { surah, fromAyah, toAyah: lastPageAyah },
          { confirm: { after: "next-word" } }
        );
        this.currentMode = "memorization";
        this.activeSurahInMemorization = surah;
      } else {
        session = tilawa.startFreeRecitation({
          confirm: { after: "next-word" },
        });
        this.currentMode = "free";
        this.activeSurahInMemorization = null;
      }

      this.session = session;
      this.unsubscribe = session.subscribe((event: EngineEvent) => {
        if (event.type === "position") {
          callbacks.onTrackerState(event.state);

          // Respect Tilawa's misfit hold: freeze cursor when heard words stop fitting the passage
          if ("hold" in event && event.hold) {
            callbacks.onHold?.();
            return;
          }

          // Per @tilawa/core docs: ONLY advance/move word highlight on locked positions
          // (acquiring, ambiguous, and lost are unconfirmed and cause jumpy/inaccurate tracking)
          if (event.state !== "locked") {
            return;
          }

          const obsWord = event.observed[0]?.word;
          if (session.mode === "memorization") {
            if (event.expected) {
              callbacks.onWordReached(event.expected, obsWord);
            } else if (obsWord) {
              callbacks.onWordReached(obsWord, obsWord);
            }
          } else if (obsWord) {
            callbacks.onWordReached(obsWord, obsWord);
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
        ...(options.vadEnabled ? { vad: { marginDb: 10, hangMs: 3000, preRollMs: 300 } } : {}),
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
    this.activeSurahInMemorization = null;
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
