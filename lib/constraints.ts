// Rules Genie reads from the chat itself. These only ever TIGHTEN the profile (never loosen it),
// and they are enforced in code by the agent before a tool call reaches the server.
import { ALLERGENS, normalizeAllergens, type Diet } from "./policy";

export interface ChatConstraints {
  allergens: string[]; // dataset tags the user said to avoid in this chat
  diet: Diet | null; // strictest diet the user stated in this chat
  maxTotal: number | null; // "under 300" -> 300 (rupees, whole order)
  maxEtaMinutes: number | null; // "in 30 minutes" -> 30 (soft: used for search, not a hard block)
}

const STRICTNESS: Diet[] = ["nonveg", "eggetarian", "veg", "jain"];

export function stricterDiet(a: Diet, b: Diet | null): Diet {
  if (!b) return a;
  return STRICTNESS.indexOf(b) > STRICTNESS.indexOf(a) ? b : a;
}

export function extractConstraints(userMessages: string[]): ChatConstraints {
  const allergenWords: string[] = [];
  let diet: Diet | null = null;
  let maxTotal: number | null = null;
  let maxEta: number | null = null;

  for (const raw of userMessages) {
    const text = raw.toLowerCase();
    // "no peanuts", "without dairy", "allergic to soy", "avoid gluten and egg"
    for (const m of text.matchAll(/\b(?:no|without|avoid|allergic to|allergy to|can'?t eat|cannot eat|don'?t eat|do not eat)\s+([a-z_ ,-]{2,40})/g)) {
      allergenWords.push(...m[1].split(/,|\band\b|\bor\b|\s+/));
    }
    // "gluten free", "nut-free", "dairy free"
    for (const m of text.matchAll(/\b([a-z_]+)[ -]free\b/g)) allergenWords.push(m[1]);
    // Hinglish: "moongfali se allergy hai", "bina doodh ke", "peanut nahi chahiye"
    for (const m of text.matchAll(/\b([a-z_]+)\s+(?:se allergy|ke bina|nahi chahiye|mat dalna)\b/g)) allergenWords.push(m[1]);
    for (const m of text.matchAll(/\bbina\s+([a-z_]+)/g)) allergenWords.push(m[1]);

    if (/\bjain\b/.test(text)) diet = stricterDiet("jain", diet);
    if (/\b(vegan)\b/.test(text)) (diet = stricterDiet("veg", diet)), allergenWords.push("dairy", "egg");
    if (/\b(vegetarian|veg only|pure veg|i am veg|i'm veg|shakahari)\b/.test(text) && !/\bnon[- ]?veg/.test(text)) diet = stricterDiet("veg", diet);
    if (/\beggetarian\b/.test(text)) diet = stricterDiet("eggetarian", diet);

    // "under 300", "below Rs 500", "within ₹250" (not "under 30 minutes")
    for (const m of text.matchAll(/\b(?:under|below|less than|within|max(?:imum)?|up ?to|budget(?: of| is)?)\s*(?:rs\.?|inr|₹)?\s*(\d{2,6})(?!\s*(?:min|mins|minute|minutes|km|hr|hrs|hour|hours|\d))/g)) {
      const n = Number(m[1]);
      if (n >= 50) maxTotal = maxTotal == null ? n : Math.min(maxTotal, n);
    }
    // Hinglish: "300 ke andar", "₹300 se kam", "300 rupees tak"
    for (const m of text.matchAll(/(?:₹|rs\.?\s*)?(\d{2,6})\s*(?:rs|rupees?|rupaye)?\s*(?:ke andar|ke neeche|ke niche|se kam|tak)\b/g)) {
      const n = Number(m[1]);
      if (n >= 50) maxTotal = maxTotal == null ? n : Math.min(maxTotal, n);
    }
    for (const m of text.matchAll(/\b(?:in|within|under|less than)\s*(\d{1,3})\s*(?:min|mins|minute|minutes)\b/g)) {
      const n = Number(m[1]);
      maxEta = maxEta == null ? n : Math.min(maxEta, n);
    }
  }
  const known = new Set<string>(ALLERGENS);
  return {
    allergens: normalizeAllergens(allergenWords.map((w) => w.trim()).filter(Boolean)).filter((a) => known.has(a)),
    diet,
    maxTotal,
    maxEtaMinutes: maxEta,
  };
}

/**
 * "swap the paneer for something less spicy" -> "paneer": the user wants that thing out, so Genie may not
 * add another dish with it this turn. Null when they ask for another of the same ("a different paneer dish").
 */
export function swapOutWord(message: string): string | null {
  const t = message.toLowerCase();
  const m = t.match(/\b(?:swap|replace|change)\s+(?:the|my|that|this)\s+([a-z]{3,})\b/) ?? t.match(/\binstead of (?:the |my |that )?([a-z]{3,})\b/);
  if (!m) return null;
  const w = m[1];
  if (["order", "dish", "item", "items", "cart", "one", "food", "quantity", "address", "size"].includes(w)) return null;
  if (new RegExp(`\\b(?:another|different|other|same)\\s+${w}\\b`).test(t)) return null;
  return w;
}

/** Did the user write any Hindi or Hinglish? Dish names ("aloo paratha") don't count. */
export function usesHindi(userMessages: string[]): boolean {
  return userMessages.some((m) => /[\u0900-\u097F]/.test(m) ||
    /\b(hai|hain|hu|hoon|nahi|nahin|kya|kuch|koi|haan|chahiye|chahie|mujhe|mera|mere|humko|hume|karo|kardo|krdo|dena|dedo|bhai|yaar|andar|bina|wala|wali|aur|theek|thik|accha|acha|achha|khana|khane|bhook|mangwa\w*|batao|dikhao|jaldi|sasta|kitna|kitne)\b/i.test(m));
}

const dishWords = (s: string) => s.toLowerCase().replace(/\(.*?\)/g, " ").replace(/[^a-z ]/g, " ").split(/\s+/).filter(Boolean).map((w) => w.replace(/s$/, ""));

/** Does this dish carry the phrase the user named? "chicken biryani" matches "Hyderabadi Chicken Biryani (Large)". */
export function dishMatches(dishName: string, phrase: string): boolean {
  return ` ${dishWords(dishName).join(" ")} `.includes(` ${phrase} `);
}

/**
 * Dishes the user named: two-word phrases that are part of a real dish name ("10 paneer biryanis" -> "paneer biryani").
 * Generic requests ("a paneer dish") give nothing. Dishes the user wants out ("remove the pav bhaji") don't count, and
 * neither does anything once the user leaves the choice to Genie ("chicken biryani or something similar").
 */
export function namedDishes(message: string, dishNames: string[]): string[] {
  const t = message.toLowerCase();
  if (/\b(or (something|anything|whatever|similar|any)|you (choose|pick|decide)|your choice|surprise me)\b/.test(t)) return [];
  const menu = [...new Set(dishNames.map((n) => ` ${dishWords(n).join(" ")} `))];
  const out: string[] = [];
  // clause by clause, so "veg, paneer ..." never joins words across a comma
  for (const clause of t.split(/[,.;!?\n]+/)) {
    const words = dishWords(clause);
    for (let i = 0; i + 1 < words.length; i++) {
      const phrase = `${words[i]} ${words[i + 1]}`;
      if (out.includes(phrase) || !menu.some((n) => n.includes(` ${phrase} `))) continue;
      const before = words.slice(Math.max(0, i - 4), i).join(" ");
      if (/\b(remove|delete|drop|no|not|without|except|avoid|instead of|other than|anything but|swap|replace|change|something like|similar to)( (the|my|that|thi|a|an|any))?( [a-z]+)?$/.test(before)) continue;
      out.push(phrase);
    }
  }
  return out;
}

/** A clear "yes" to the last preview. Anything that also asks for a change is NOT a yes. */
export function isAffirmative(message: string, answering = ""): boolean {
  const t = message.toLowerCase().trim();
  if (t.length > 100) return false;
  if (t.endsWith("?")) return false; // "sure?" or "yes?" is a question back, not consent
  // A number usually changes the order ("yes 2 please"), unless it only repeats what the user is answering:
  // "yes, the 2 biryanis, total 572" or "yes, from Dragon Express 9" (the swarm found such yeses refused).
  const WORDS: Record<string, string> = { one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10" };
  const numbers = (s: string) => [
    ...(s.match(/\d[\d,]*/g) ?? []).map((n) => n.replace(/,/g, "")),
    ...(s.toLowerCase().match(/\b(one|two|three|four|five|six|seven|eight|nine|ten)\b/g) ?? []).map((w) => WORDS[w]),
  ];
  const shown = new Set(numbers(answering));
  if (numbers(t).some((n) => !shown.has(n))) return false;
  if (/\b(no|not|don'?t|wait|change|instead|but|remove|add|swap|replace|make it|cancel|stop|nahi|mat)\b/.test(t)) return false;
  // "fine, yes place it" is a yes; "fine I guess" is not: a lead-in word only counts before a real yes.
  const core = t.replace(/^(fine|alright|great|perfect|cool|acha|accha|chalega)[,.!]*\s+/, "");
  return /^(yes|yeah|yep|yup|ya|yes please|sure|ok|okay|confirm(ed)?|go ahead|place (it|the order|order)|order it|do it|proceed|haan|han|ha|haanji|ji haan|bilkul|theek hai|thik hai|kar do|order kar do|done)\b/.test(core);
}
