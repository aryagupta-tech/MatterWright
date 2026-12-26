import {
  Anek_Bangla, Anek_Devanagari, Anek_Gujarati, Anek_Gurmukhi, Anek_Kannada, Anek_Latin, Anek_Malayalam, Anek_Odia, Anek_Tamil, Anek_Telugu,
  Martian_Mono, Noto_Nastaliq_Urdu, Noto_Sans_Meetei_Mayek, Noto_Sans_Ol_Chiki,
} from "next/font/google";

/**
 * One family, ten scripts. Anek is drawn as a single system, so a Tamil brief
 * and its English translation carry the same voice. Only the Latin file is
 * preloaded; the browser fetches the others when their characters appear.
 */
const latin = Anek_Latin({ subsets: ["latin", "latin-ext"], axes: ["wdth"], variable: "--f-latin", display: "swap", adjustFontFallback: false });
const deva = Anek_Devanagari({ subsets: ["devanagari"], axes: ["wdth"], variable: "--f-deva", display: "swap", preload: false, adjustFontFallback: false });
const beng = Anek_Bangla({ subsets: ["bengali"], axes: ["wdth"], variable: "--f-beng", display: "swap", preload: false, adjustFontFallback: false });
const taml = Anek_Tamil({ subsets: ["tamil"], axes: ["wdth"], variable: "--f-taml", display: "swap", preload: false, adjustFontFallback: false });
const telu = Anek_Telugu({ subsets: ["telugu"], axes: ["wdth"], variable: "--f-telu", display: "swap", preload: false, adjustFontFallback: false });
const knda = Anek_Kannada({ subsets: ["kannada"], axes: ["wdth"], variable: "--f-knda", display: "swap", preload: false, adjustFontFallback: false });
const mlym = Anek_Malayalam({ subsets: ["malayalam"], axes: ["wdth"], variable: "--f-mlym", display: "swap", preload: false, adjustFontFallback: false });
const gujr = Anek_Gujarati({ subsets: ["gujarati"], axes: ["wdth"], variable: "--f-gujr", display: "swap", preload: false, adjustFontFallback: false });
const guru = Anek_Gurmukhi({ subsets: ["gurmukhi"], axes: ["wdth"], variable: "--f-guru", display: "swap", preload: false, adjustFontFallback: false });
const orya = Anek_Odia({ subsets: ["oriya"], axes: ["wdth"], variable: "--f-orya", display: "swap", preload: false, adjustFontFallback: false });
const urdu = Noto_Nastaliq_Urdu({ subsets: ["arabic"], variable: "--f-urdu", display: "swap", preload: false, adjustFontFallback: false });
const olck = Noto_Sans_Ol_Chiki({ subsets: ["ol-chiki"], variable: "--f-olck", display: "swap", preload: false, adjustFontFallback: false });
const mtei = Noto_Sans_Meetei_Mayek({ subsets: ["meetei-mayek"], variable: "--f-mtei", display: "swap", preload: false, adjustFontFallback: false });
const mono = Martian_Mono({ subsets: ["latin"], axes: ["wdth"], variable: "--f-mono", display: "swap", preload: false, adjustFontFallback: false });

export const fontVariables = [latin, deva, beng, taml, telu, knda, mlym, gujr, guru, orya, urdu, olck, mtei, mono].map((f) => f.variable).join(" ");
