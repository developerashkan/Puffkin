import { getLang, setLang, t, type Key } from './i18n';

export type Mode = 'object' | 'draw' | 'body';

export interface HudHandlers {
  start(kind: 'camera' | 'demo'): void;
  mode(m: Mode): void;
  blow(down: boolean): void;
  cancel(): void;
  mic(): void;
  sound(): void;
  rec(): void;
  clear(): void;
  lang(): void;
  talk(down: boolean): void;
}

const ICON = {
  mic: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  sound: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12"/></svg>',
  rec: '<svg viewBox="0 0 24 24" width="18" height="18"><circle cx="12" cy="12" r="6" fill="currentColor"/></svg>',
  clear: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
};

/** DOM chrome: start card, mode tabs, actions, hint bar, blow button, toasts. */
export class Hud {
  readonly root: HTMLElement;
  private hintText!: HTMLElement;
  private hintSub!: HTMLElement;
  private hintDot!: HTMLElement;
  private tabs = new Map<Mode, HTMLButtonElement>();
  private blowCluster!: HTMLElement;
  private toastEl!: HTMLElement;
  private toastT = 0;
  private startEl!: HTMLElement;
  private loadingEl!: HTMLElement;
  private recBtn!: HTMLButtonElement;
  private micBtn!: HTMLButtonElement;
  private soundBtn!: HTMLButtonElement;
  private langBtn!: HTMLButtonElement;
  private hintKey = '';
  private talkBtn!: HTMLButtonElement;

  private voiceStatus?: HTMLElement;
  setVoiceStatus(text: string, ok: boolean) {
    if (!this.voiceStatus) {
      this.voiceStatus = document.createElement('span');
      this.voiceStatus.className = 'voice-status';
      this.talkBtn.append(this.voiceStatus);
    }
    this.voiceStatus.textContent = text;
    this.voiceStatus.dataset.ok = String(ok);
  }

  setTalking(on: boolean, level = 0) {
    this.talkBtn.classList.toggle('on', on);
    this.talkBtn.style.setProperty('--level', String(level));
  }

  constructor(root: HTMLElement, private h: HudHandlers) {
    this.root = root;
    setLang(getLang());
    this.build();
  }

  private btn(cls: string, html: string, title: string, on: () => void) {
    const b = document.createElement('button');
    b.className = cls; b.innerHTML = html; b.title = title; b.setAttribute('aria-label', title);
    b.addEventListener('click', (e) => { e.stopPropagation(); on(); });
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    return b;
  }

  private build() {
    this.root.innerHTML = '';
    const top = document.createElement('header');
    top.className = 'topbar';
    const brand = document.createElement('div');
    brand.className = 'brand';
    brand.innerHTML = '<span class="logo"></span><span>Puffkin</span>';
    const nav = document.createElement('nav');
    nav.className = 'tabs'; nav.setAttribute('role', 'tablist');
    const modes: [Mode, Key, string][] = [['object', 'modeObject', '1'], ['draw', 'modeDraw', '2'], ['body', 'modeBody', '3']];
    for (const [m, k, key] of modes) {
      const b = this.btn('tab', `${t(k)}<kbd>${key}</kbd>`, t(k), () => this.h.mode(m));
      b.setAttribute('role', 'tab');
      this.tabs.set(m, b); nav.append(b);
    }
    const act = document.createElement('div');
    act.className = 'actions';
    this.micBtn = this.btn('icon-btn', ICON.mic, t('micOn'), () => this.h.mic());
    this.soundBtn = this.btn('icon-btn', ICON.sound, 'Sound', () => this.h.sound());
    this.recBtn = this.btn('rec-btn', `${ICON.rec}<span>${t('rec')}</span>`, t('rec'), () => this.h.rec());
    const clear = this.btn('icon-btn', ICON.clear, t('clear'), () => this.h.clear());
    this.langBtn = this.btn('icon-btn lang', getLang() === 'fa' ? 'EN' : 'فا', 'Language', () => this.h.lang());
    act.append(this.micBtn, this.soundBtn, clear, this.langBtn, this.recBtn);
    top.append(brand, nav, act);

    const hint = document.createElement('div');
    hint.className = 'hint';
    hint.setAttribute('role', 'status'); hint.setAttribute('aria-live', 'polite');
    this.hintDot = document.createElement('span'); this.hintDot.className = 'hint-dot';
    const txt = document.createElement('div'); txt.className = 'hint-body';
    this.hintText = document.createElement('div'); this.hintText.className = 'hint-text';
    this.hintSub = document.createElement('div'); this.hintSub.className = 'hint-sub';
    txt.append(this.hintText, this.hintSub);
    hint.append(this.hintDot, txt);

    this.blowCluster = document.createElement('div');
    this.blowCluster.className = 'blow-cluster';
    const blow = document.createElement('button');
    blow.className = 'blow-btn'; blow.textContent = t('blow');
    const down = (e: Event) => { e.preventDefault(); e.stopPropagation(); this.h.blow(true); blow.classList.add('on'); };
    const up = () => { this.h.blow(false); blow.classList.remove('on'); };
    blow.addEventListener('pointerdown', down);
    blow.addEventListener('pointerup', up); blow.addEventListener('pointerleave', up); blow.addEventListener('pointercancel', up);
    const cancel = this.btn('ghost-btn', t('cancel'), t('cancel'), () => this.h.cancel());
    this.blowCluster.append(blow, cancel);

    // push-to-talk: hold to speak to the creatures (also: hold T)
    this.talkBtn = document.createElement('button');
    this.talkBtn.className = 'talk-btn';
    this.talkBtn.innerHTML = `${ICON.mic}<span>${t('talk')}</span>`;
    const tDown = (e: Event) => { e.preventDefault(); e.stopPropagation(); this.h.talk(true); };
    const tUp = () => this.h.talk(false);
    this.talkBtn.addEventListener('pointerdown', tDown);
    this.talkBtn.addEventListener('pointerup', tUp); this.talkBtn.addEventListener('pointercancel', tUp);
    this.toastEl = document.createElement('div'); this.toastEl.className = 'toast';
    this.loadingEl = document.createElement('div'); this.loadingEl.className = 'loading';
    this.loadingEl.innerHTML = `<div class="spinner"></div><div>${t('loading')}</div>`;

    this.startEl = document.createElement('div');
    this.startEl.className = 'start';
    this.startEl.innerHTML = `
      <div class="start-card">
        <div class="hero-blob" aria-hidden="true"><span class="eye l"><i></i></span><span class="eye r"><i></i></span><span class="mouth"></span></div>
        <h1>Puffkin</h1>
        <p class="tag">${t('tagline')}</p>
        <p class="intro">${t('intro')}</p>
        <div class="start-actions"></div>
        <p class="privacy">${t('privacy')}</p>
      </div>`;
    const sa = this.startEl.querySelector('.start-actions')!;
    sa.append(
      this.btn('primary-btn', t('start'), t('start'), () => this.h.start('camera')),
      this.btn('secondary-btn', t('demo'), t('demo'), () => this.h.start('demo')),
      this.btn('ghost-btn lang-start', getLang() === 'fa' ? 'English' : 'فارسی', 'Language', () => this.h.lang()),
    );
    this.root.append(top, hint, this.blowCluster, this.talkBtn, this.toastEl, this.loadingEl, this.startEl);
  }

  rebuild() { this.build(); }

  hideStart() { this.startEl.classList.add('hidden'); }
  loading(on: boolean) { this.loadingEl.classList.toggle('show', on); }

  setMode(m: Mode) {
    for (const [k, b] of this.tabs) { b.classList.toggle('active', k === m); b.setAttribute('aria-selected', String(k === m)); }
    this.root.dataset.mode = m;
  }

  setHint(key: string, text: string, sub = '', accent = 'pink') {
    if (key === this.hintKey) return;
    this.hintKey = key;
    this.hintText.textContent = text;
    this.hintSub.textContent = sub;
    this.hintDot.dataset.accent = accent;
  }

  showBlow(on: boolean) { this.blowCluster.classList.toggle('show', on); }

  toast(text: string, seconds = 2.2) {
    this.toastEl.textContent = text;
    this.toastEl.classList.add('show');
    this.toastT = seconds;
  }

  hideToast() { this.toastT = 0; this.toastEl.classList.remove('show'); }

  update(dt: number) {
    if (this.toastT > 0) { this.toastT -= dt; if (this.toastT <= 0) this.toastEl.classList.remove('show'); }
  }

  setRecording(on: boolean, seconds = 0) {
    this.recBtn.classList.toggle('on', on);
    this.recBtn.querySelector('span')!.textContent = on ? `${t('stop')} ${Math.floor(seconds)}s` : t('rec');
  }
  setMic(on: boolean, level = 0) {
    this.micBtn.classList.toggle('on', on);
    this.micBtn.style.setProperty('--level', String(level));
    this.micBtn.title = on ? t('micOn') : t('micOff');
  }
  setSound(on: boolean) { this.soundBtn.classList.toggle('off', !on); }
}
