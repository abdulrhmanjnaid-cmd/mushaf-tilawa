
export const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

export const elMetaSurah = $<HTMLSpanElement>("meta-surah");
export const elMetaSub = $<HTMLSpanElement>("meta-sub");
export const elStatusText = $<HTMLSpanElement>("status-text");
export const elStatusChip = $<HTMLDivElement>("status-chip");
export const elStatusChipIcon = $<HTMLSpanElement>("status-chip-icon");
export const elStatusChipText = $<HTMLSpanElement>("status-chip-text");
export const elStatusChipDots = $<HTMLSpanElement>("status-chip-dots");
export const elStatusChipDotItems = Array.from(elStatusChipDots.querySelectorAll<HTMLSpanElement>(".chip-dot"));
export const elProgressCounter = $<HTMLSpanElement>("progress-counter");
export const elDownloadBanner = $<HTMLDivElement>("download-banner");
export const elDownloadLabel = $<HTMLSpanElement>("download-label");
export const elDownloadPct = $<HTMLSpanElement>("download-pct");
export const elDownloadFill = $<HTMLDivElement>("download-fill");
export const elToast = $<HTMLDivElement>("toast");
export const elMushafStage = $<HTMLElement>("mushaf-stage");
export const elMushafPage = $<HTMLElement>("mushaf-page");
export const elPageFrame = document.querySelector<HTMLDivElement>(".mushaf-page-frame")!;
export const elAyahHighlightLayer = $<HTMLDivElement>("ayah-highlight-layer");
export const elWordCursorPill = $<HTMLDivElement>("word-cursor-pill");
export const elMushafContent = $<HTMLDivElement>("mushaf-content");

export const elAppShell = $<HTMLDivElement>("app");
export const elFocusFloatBar = $<HTMLDivElement>("focus-float-bar");
export const elBtnFocusMic = $<HTMLButtonElement>("btn-focus-mic");
export const elFocusMicRing = $<HTMLSpanElement>("focus-mic-ring");
export const elFocusMicWaveBars = Array.from(document.querySelectorAll<HTMLSpanElement>("#focus-mic-wave .wave-bar"));
export const elFocusMicSvg = elBtnFocusMic.querySelector<SVGElement>(".focus-mic-svg")!;
export const elFocusPlaySvg = elBtnFocusMic.querySelector<SVGElement>(".focus-play-svg")!;
export const elFocusPauseSvg = elBtnFocusMic.querySelector<SVGElement>(".focus-pause-svg")!;

export const elBtnModeSwitch = $<HTMLButtonElement>("btn-mode-switch");
export const elModeSwitchLabel = $<HTMLSpanElement>("mode-switch-label");
export const elModeSwitchMenu = $<HTMLDivElement>("mode-switch-menu");
export const elModeMenuItems = Array.from(elModeSwitchMenu.querySelectorAll<HTMLButtonElement>(".mode-menu-item"));
export const elModeReciterDrawer = $<HTMLDivElement>("mode-reciter-drawer");
export const elModeReciterPills = Array.from(elModeSwitchMenu.querySelectorAll<HTMLButtonElement>(".mode-reciter-pill"));
export const elListenNavGroup = $<HTMLDivElement>("listen-nav-group");
export const elBtnListenPrev = $<HTMLButtonElement>("btn-listen-prev");
export const elBtnListenNext = $<HTMLButtonElement>("btn-listen-next");
export const elBtnListenPlay = $<HTMLButtonElement>("btn-listen-play");
export const elListenPlayIcon = elBtnListenPlay.querySelector<SVGElement>("#listen-play-icon")!;
export const elListenPauseIcon = elBtnListenPlay.querySelector<SVGElement>("#listen-pause-icon")!;
