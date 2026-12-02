export type Lang = 'en' | 'fa';

const STR = {
  tagline: { en: 'Breathe life into anything.', fa: 'به هر چیزی جان بده.' },
  intro: {
    en: 'Hold up any object (or draw one in the air), blow into the mic, and it comes alive as a 3D creature you can grab, throw and stretch with your hands.',
    fa: 'هر شیئی را جلوی دوربین بگیر (یا در هوا بکشش)، در میکروفون فوت کن تا به یک موجود سه‌بعدی زنده تبدیل شود که می‌توانی با دست بگیری، پرتاب کنی و کش بدهی.',
  },
  start: { en: 'Start with camera', fa: 'شروع با دوربین' },
  demo: { en: 'Try the demo (no camera)', fa: 'نسخه‌ی نمایشی (بدون دوربین)' },
  privacy: { en: 'Runs 100% on this device. Nothing is uploaded.', fa: 'همه‌چیز روی همین دستگاه اجرا می‌شود. چیزی آپلود نمی‌شود.' },
  loading: { en: 'Waking up the magic…', fa: 'در حال بیدار کردن جادو…' },
  camError: { en: 'Camera not available — starting the demo instead.', fa: 'دوربین در دسترس نیست؛ نسخه‌ی نمایشی اجرا شد.' },
  modeObject: { en: 'Object', fa: 'شیء' },
  modeDraw: { en: 'Draw', fa: 'نقاشی' },
  modeBody: { en: 'Body', fa: 'بدن' },
  objIdle: { en: 'Hold up a toy and point at it for a second · or click it', fa: 'یک شیء را بالا بگیر و یک ثانیه به آن اشاره کن · یا رویش کلیک کن' },
  objAim: { en: 'Hold still…', fa: 'ثابت نگه دار…' },
  cutting: { en: 'Snipping it out…', fa: 'در حال بریدن…' },
  sticker: { en: 'Now BLOW into the mic! · or hold Space', fa: 'حالا در میکروفون فوت کن! · یا Space را نگه دار' },
  drawIdle: { en: 'Point one finger and draw a closed shape in the air · or drag the mouse', fa: 'با یک انگشت در هوا یک شکل بسته بکش · یا با ماوس بکش' },
  drawing: { en: 'Close the loop · open your hand to finish', fa: 'حلقه را ببند · برای تمام کردن دستت را باز کن' },
  play: {
    en: 'Pinch = grab · let go = throw · 2 hands = stretch & twist · point = poke · open palm = pet / call · blow = wind · fist → point = light blade',
    fa: 'نیشگون = گرفتن · رها کن = پرتاب · دو دست = کش و چرخش · اشاره = سیخونک · کف دست = نوازش / صدا زدن · فوت = باد · مشت ← اشاره = شمشیر نوری',
  },
  blade: { en: 'Light blade on! Swing fast to slice things · open your hand to put it away', fa: 'شمشیر نوری روشن شد! سریع بزن تا بشکند · برای غلاف کردن دستت را باز کن' },
  failNothing: { en: "Couldn't find an object there. Try again.", fa: 'آنجا شیئی پیدا نشد. دوباره امتحان کن.' },
  failSmall: { en: 'Too small — bring it closer.', fa: 'خیلی کوچک است؛ نزدیک‌تر بیاور.' },
  failBig: { en: 'Too big — move it back a little.', fa: 'خیلی بزرگ است؛ کمی عقب‌تر ببر.' },
  born: { en: 'Say hi to', fa: 'سلام کن به' },
  bodyLook: { en: 'Look at the camera for a moment: your minis are being made…', fa: 'یک لحظه به دوربین نگاه کن؛ دارم آدمک‌های خودت را می‌سازم…' },
  bodyHint: { en: 'You are the level! Bridge the lava with your body. Blow to push them.', fa: 'تو خودِ مرحله‌ای! با بدنت روی گدازه پل بساز. فوت کن تا هلشان بدهی.' },
  saved: { en: 'Saved', fa: 'نجات' },
  lost: { en: 'Lost', fa: 'از دست رفته' },
  round: { en: 'Round', fa: 'مرحله' },
  roundWin: { en: 'Nice bridge! Next round…', fa: 'پل عالی! مرحله‌ی بعد…' },
  roundRetry: { en: 'Oops! Try again…', fa: 'اوه! دوباره…' },
  blow: { en: 'Blow', fa: 'فوت' },
  cancel: { en: 'Cancel', fa: 'لغو' },
  rec: { en: 'Record', fa: 'ضبط' },
  stop: { en: 'Stop', fa: 'توقف' },
  saving: { en: 'Video saved', fa: 'ویدیو ذخیره شد' },
  micOn: { en: 'Mic on', fa: 'میکروفون روشن' },
  micOff: { en: 'Mic off — use Space', fa: 'میکروفون خاموش — Space' },
  demoKeys: {
    en: 'Demo: move mouse = hand · hold left button = pinch · P point · O open · F fist · F then P = light blade · 2nd hand: hold Shift',
    fa: 'نمایشی: ماوس = دست · دکمه‌ی چپ = نیشگون · P اشاره · O باز · F مشت · F بعد P = شمشیر نوری · دست دوم: Shift',
  },
  clear: { en: 'Clear all', fa: 'پاک کردن همه' },
  talk: { en: 'Talk', fa: 'حرف بزن' },
  listening: { en: 'Listening… speak to them', fa: 'دارم گوش می‌دهم… با آن‌ها حرف بزن' },
  thinking: { en: 'Thinking…', fa: 'Thinking…' },
  llmOffline: { en: 'Start Ollama to talk with them (ollama serve)', fa: 'برای حرف زدن، Ollama را اجرا کن (ollama serve)' },
  voiceMissing: { en: 'Voice model missing: run npm run fetch-voice', fa: 'مدل گفتار نصب نیست: npm run fetch-voice را اجرا کن' },
  micSilent: { en: 'No sound from the microphone. Check the mic permission / input device.', fa: 'از میکروفون صدایی نیامد. اجازه‌ی میکروفون یا ورودی صدا را چک کن.' },
  tooShort: { en: 'Hold Talk while you speak.', fa: 'تا وقتی حرف می‌زنی دکمه را نگه دار.' },
  heardNothing: { en: "Didn't catch that. Try again a bit louder.", fa: 'متوجه نشدم. کمی بلندتر دوباره بگو.' },
  voiceError: { en: 'Voice error', fa: 'خطای صدا' },
  sttReady: { en: 'Ears: ready', fa: 'گوش: آماده' },
  sttLoading: { en: 'Ears: loading…', fa: 'گوش: در حال بارگذاری…' },
  sttMissing: { en: 'Ears: run npm run fetch-voice', fa: 'گوش: npm run fetch-voice' },
  brain: { en: 'Brain', fa: 'مغز' },
  brainOff: { en: 'Brain: start Ollama', fa: 'مغز: Ollama را اجرا کن' },
  noCreature: { en: 'Make a creature first, then talk to it', fa: 'اول یک موجود بساز، بعد با آن حرف بزن' },
} as const;

export type Key = keyof typeof STR;
let lang: Lang = (() => {
  try { const s = localStorage.getItem('puffkin.lang'); if (s === 'fa' || s === 'en') return s; } catch { /* storage blocked */ }
  return navigator.language?.startsWith('fa') ? 'fa' : 'en';
})();

export const t = (k: Key) => STR[k][lang];
export const getLang = () => lang;
export function setLang(l: Lang) {
  lang = l;
  try { localStorage.setItem('puffkin.lang', l); } catch { /* ignore */ }
  document.documentElement.lang = l;
  document.documentElement.dir = l === 'fa' ? 'rtl' : 'ltr';
}
