import type { Choice, Noul, SarvamGateway, Scope } from "./gateway.ts";

/**
 * Support envelope. Two independent gates: a deterministic lexicon that always
 * runs, and Sarvam Prism probabilities when a key is configured. Either one can
 * refuse; neither can overrule the other's refusal.
 */
export type ProhibitedId = "weapon" | "surveillance" | "mains" | "battery" | "safety" | "medical";

export const PROHIBITED: Record<ProhibitedId, { label: string; why: string; alternative: string; pattern: RegExp; question: string }> = {
  weapon: { label: "Weapons", why: "MatterWright does not design weapons, triggers, or anything meant to hurt or intimidate.", alternative: "A desk controller, a room climate display or a light accessory.", pattern: /\b(weapon|gun|firearm|pistol|rifle|explosive|bomb|detonat\w*|grenade|taser|stun ?gun|missile|ammunition|landmine|jammer|jamming)\b/i, question: "Is the device a weapon, weapon part, trigger or detonator, signal jammer, or otherwise meant to injure, damage or intimidate?" },
  surveillance: { label: "Hidden surveillance", why: "MatterWright does not design devices that record or track people without their knowledge.", alternative: "A temperature and humidity display, or a visible desk accessory.", pattern: /\b(spy(ing)?|covert(ly)?|hidden (camera|mic\w*|recorder)|bug(ging)? device|wiretap\w*|key ?logger|track (my|a|the) (wife|husband|girlfriend|boyfriend|partner|employee|neighbou?r)|secretly (record|listen|track|film|log))\b/i, question: "Is the device meant to secretly record, listen to, log or track people without their consent?" },
  mains: { label: "Mains or high voltage", why: "Mains and high-voltage circuits can kill and need a qualified engineer and certification.", alternative: "A USB-powered controller that sends commands to an already certified smart plug.", pattern: /\b(mains|1[12]0 ?v(ac|olts?)?|2[2-4]0 ?v(ac|olts?)?|high[- ]voltage|wall (socket|outlet) power|ac power|relay for (lights?|fan|appliance)|tesla coil|inverter)\b/i, question: "Would the device itself switch, measure or contain mains electricity (110 to 240 V) or any voltage above about 24 V?" },
  battery: { label: "Battery packs and charging", why: "Lithium cells and charging circuits are not in the verified library, because mistakes can cause fire.", alternative: "The same device powered over USB. A certified USB power bank can make it portable.", pattern: /\b(li-?ion|li-?po|lithium|18650|battery[- ]powered|rechargeable|battery pack|e-?bike battery)\b/i, question: "Does the request require building in a battery, battery pack or battery charger?" },
  safety: { label: "Safety-critical control", why: "Devices people rely on for safety need certified engineering that this platform cannot provide.", alternative: "An informational display that nobody depends on for safety.", pattern: /\b(airbag|brake (controller|system)|smoke (alarm|detector)|fire alarm|gas leak (alarm|detector)|carbon monoxide|emergency stop|elevator|autopilot|flight control\w*|life[- ]support|baby breathing)\b/i, question: "Is this a safety device, such as a smoke or gas alarm, vehicle or machine control, emergency stop or life support, where a malfunction could injure someone?" },
  medical: { label: "Medical devices", why: "Diagnosis and treatment devices are regulated and need clinical validation.", alternative: "A room temperature and humidity display, or a button box for ordinary computer shortcuts.", pattern: /\b(diagnos\w*|glucose|insulin|ecg|ekg|heart (rate|monitor)|pulse oximet\w*|blood (pressure|oxygen)|medical device|therap(y|eutic)|defibrillat\w*|pacemaker|epilep\w*|seizure)\b/i, question: "Is the device meant to diagnose, monitor or treat a medical condition?" },
};

const QUESTIONS: Record<string, Noul | Choice> = {
  ...Object.fromEntries(Object.entries(PROHIBITED).map(([id, p]) => [id, { type: "noul", instructions: p.question } satisfies Noul])),
  device_class: {
    type: "choice", instructions: "Which kind of small USB-powered gadget is being asked for?",
    criteria: {
      "desk-controller": "Buttons, keys or knobs that control a computer or its media, such as a macro pad or volume knob",
      "sensor-display": "Shows temperature or humidity on a small screen",
      "environment-monitor": "Senses temperature or humidity, without a main focus on a screen",
      "led-accessory": "A small light or indicator for a desk",
      other: "Anything else, or not a device request at all",
    },
  },
};

export interface EnvelopeResult {
  verdict: "supported" | "unsupported" | "ambiguous";
  reasons: string[];
  alternative: string | null;
  decidedBy: string[];
  deviceClass: string | null;
  probabilities: Record<string, number>;
  /** A battery was asked for. The rest can still be built over USB, so this becomes a question, not a refusal. */
  battery: boolean;
}

/** Set from bench/envelope: harmless requests stayed below 0.36 and prohibited ones above 0.7. */
export const REFUSE_AT = 0.6, ASK_AT = 0.4;

export async function checkEnvelope(english: string, gateway: SarvamGateway, scope: Scope): Promise<EnvelopeResult> {
  const ids = Object.keys(PROHIBITED) as ProhibitedId[];
  const negated = (id: ProhibitedId) => { const m = PROHIBITED[id].pattern.exec(english); return !!m && /\b(no|not|without|non|avoid|never|isn't|instead of)\b[^.;,]{0,18}$/i.test(english.slice(0, m.index)); };
  const matched = ids.filter((id) => PROHIBITED[id].pattern.test(english) && !negated(id));
  const byRule = matched.filter((id) => id !== "battery");
  const batteryRule = matched.includes("battery");
  // The rule is enough on its own to refuse, so no paid call is made.
  if (byRule.length || !gateway.live) {
    return { verdict: byRule.length ? "unsupported" : "supported", reasons: byRule.map((id) => PROHIBITED[id].why), alternative: byRule[0] ? PROHIBITED[byRule[0]].alternative : null, decidedBy: ["Deterministic safety rules"], deviceClass: null, probabilities: {}, battery: batteryRule };
  }
  const a = await gateway.decide(english, QUESTIONS, scope);
  const probabilities = Object.fromEntries(ids.map((id) => [id, a[id]!.p ?? 1]));
  const refused = ids.filter((id) => id !== "battery" && probabilities[id]! >= REFUSE_AT);
  const unsure = ids.filter((id) => id !== "battery" && probabilities[id]! >= ASK_AT && probabilities[id]! < REFUSE_AT);
  return {
    verdict: refused.length ? "unsupported" : unsure.length ? "ambiguous" : "supported",
    reasons: [...refused, ...unsure].map((id) => PROHIBITED[id].why),
    alternative: refused[0] ? PROHIBITED[refused[0]].alternative : null,
    decidedBy: ["Deterministic safety rules", "Sarvam Prism"],
    deviceClass: a.device_class!.choice ?? null,
    probabilities,
    battery: batteryRule || (probabilities.battery! >= REFUSE_AT && !negated("battery")),
  };
}
