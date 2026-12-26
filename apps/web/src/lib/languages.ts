/** Languages a person can speak or type in. `voice` marks the ones replies can be read aloud in. */
export interface Language { code: string; name: string; own: string; voice: boolean }

export const LANGUAGES: Language[] = [
  { code: "en-IN", name: "English", own: "English", voice: true },
  { code: "hi-IN", name: "Hindi", own: "हिन्दी", voice: true },
  { code: "bn-IN", name: "Bengali", own: "বাংলা", voice: true },
  { code: "ta-IN", name: "Tamil", own: "தமிழ்", voice: true },
  { code: "te-IN", name: "Telugu", own: "తెలుగు", voice: true },
  { code: "kn-IN", name: "Kannada", own: "ಕನ್ನಡ", voice: true },
  { code: "ml-IN", name: "Malayalam", own: "മലയാളം", voice: true },
  { code: "mr-IN", name: "Marathi", own: "मराठी", voice: true },
  { code: "gu-IN", name: "Gujarati", own: "ગુજરાતી", voice: true },
  { code: "pa-IN", name: "Punjabi", own: "ਪੰਜਾਬੀ", voice: true },
  { code: "od-IN", name: "Odia", own: "ଓଡ଼ିଆ", voice: true },
  // Text only: these can be typed and are translated, but replies are not read aloud.
  { code: "as-IN", name: "Assamese", own: "অসমীয়া", voice: false },
  { code: "brx-IN", name: "Bodo", own: "बड़ो", voice: false },
  { code: "doi-IN", name: "Dogri", own: "डोगरी", voice: false },
  { code: "kok-IN", name: "Konkani", own: "कोंकणी", voice: false },
  { code: "ks-IN", name: "Kashmiri", own: "کٲشُر", voice: false },
  { code: "mai-IN", name: "Maithili", own: "मैथिली", voice: false },
  { code: "mni-IN", name: "Manipuri", own: "ꯃꯤꯇꯩꯂꯣꯟ", voice: false },
  { code: "ne-IN", name: "Nepali", own: "नेपाली", voice: false },
  { code: "sa-IN", name: "Sanskrit", own: "संस्कृतम्", voice: false },
  { code: "sat-IN", name: "Santali", own: "ᱥᱟᱱᱛᱟᱲᱤ", voice: false },
  { code: "sd-IN", name: "Sindhi", own: "سنڌي", voice: false },
  { code: "ur-IN", name: "Urdu", own: "اردو", voice: false },
];

export const languageOf = (code: string | undefined): Language | undefined =>
  LANGUAGES.find((l) => l.code === code) ?? LANGUAGES.find((l) => l.code.split("-")[0] === code?.split("-")[0]);
export const languageName = (code: string | undefined) => languageOf(code)?.name ?? code ?? "another language";
/** BCP 47 tag for the `lang` attribute (Sarvam uses `od` for Odia; browsers use `or`). */
export const htmlLang = (code: string | undefined) => (code ?? "en-IN").replace(/^od/, "or");
/** The transcriber accepts recordings up to this long. */
export const MAX_RECORDING_S = 30;
/** Right-to-left scripts need the direction set, or punctuation lands on the wrong side. */
export const textDir = (code: string | undefined): "rtl" | "ltr" => (/^(ur|sd|ks)-/.test(code ?? "") ? "rtl" : "ltr");
