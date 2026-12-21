// Food-safety and money rules. Pure functions, no database, no model.
// Every tool that adds, previews or places an order calls these, so the rules hold
// for any MCP client (Claude, Cursor, the hidden tests), not only for Genie.

export type Diet = "veg" | "eggetarian" | "jain" | "nonveg";
export const DIETS: Diet[] = ["veg", "eggetarian", "jain", "nonveg"];

/** The allergen tags used in the dataset. */
export const ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;
export type Allergen = (typeof ALLERGENS)[number];

/** Orders above this total always need a second, explicit "yes" (brief M5). */
export const HIGH_VALUE_LIMIT = 2000;

export interface DishFacts {
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  allergens: string[];
  name?: string;
}

const SYNONYMS: Record<string, Allergen[]> = {
  dairy: ["dairy"], milk: ["dairy"], lactose: ["dairy"], cheese: ["dairy"], paneer: ["dairy"], ghee: ["dairy"],
  gluten: ["gluten"], wheat: ["gluten"],
  soy: ["soy"], soya: ["soy"], soybean: ["soy"],
  peanut: ["peanut"], groundnut: ["peanut"],
  tree_nut: ["tree_nut"], "tree nut": ["tree_nut"], treenut: ["tree_nut"], cashew: ["tree_nut"], almond: ["tree_nut"],
  walnut: ["tree_nut"], pistachio: ["tree_nut"],
  nut: ["peanut", "tree_nut"], // "no nuts" is read the safe way: both kinds
  egg: ["egg"], anda: ["egg"],
  shellfish: ["shellfish"], prawn: ["shellfish"], shrimp: ["shellfish"], crab: ["shellfish"], lobster: ["shellfish"],
  crustacean: ["shellfish"], seafood: ["shellfish"], // read the safe way
  // Hinglish
  moongfali: ["peanut"], doodh: ["dairy"], kaju: ["tree_nut"], badam: ["tree_nut"], maida: ["gluten"], gehun: ["gluten"],
};

function singular(word: string): string {
  if (word.endsWith("es") && SYNONYMS[word.slice(0, -2)]) return word.slice(0, -2);
  if (word.endsWith("s") && SYNONYMS[word.slice(0, -1)]) return word.slice(0, -1);
  return word;
}

/** Map free text like "Peanuts", "tree nuts", "peanut butter" or "egg allergy" to dataset tags.
 *  Known allergen words inside a longer phrase count ("wheat/gluten" -> gluten). A phrase with no known
 *  word ("sesame", "fish") is kept as typed (lower case, underscores); such words are then matched
 *  against dish NAMES, since no dish carries them as a tag. */
export function normalizeAllergens(input: string[]): string[] {
  const out = new Set<string>();
  for (const raw of input) {
    const phrase = raw.toLowerCase().trim().replace(/[-_]/g, " ").replace(/\s+/g, " ");
    if (!phrase) continue;
    const exact = SYNONYMS[singular(phrase)];
    if (exact) {
      exact.forEach((t) => out.add(t));
      continue;
    }
    const words = phrase.split(/[^a-z]+/).filter(Boolean).map(singular);
    const found = new Set<string>();
    for (let i = 0; i < words.length; i++) {
      if (words[i] === "tree" && words[i + 1] === "nut") {
        found.add("tree_nut");
        i++;
        continue;
      }
      SYNONYMS[words[i]]?.forEach((t) => found.add(t));
    }
    if (found.size) found.forEach((t) => out.add(t));
    else out.add(phrase.replace(/[^a-z ]/g, "").trim().replace(/ /g, "_"));
  }
  out.delete("");
  return [...out];
}

/** Does this dish fit the diet? Jain = vegetarian AND marked Jain-friendly. */
export function fitsDiet(diet: Diet, dish: DishFacts): boolean {
  switch (diet) {
    case "nonveg":
      return true;
    case "eggetarian":
      return dish.veg_type === "veg" || dish.veg_type === "egg";
    case "veg":
      return dish.veg_type === "veg";
    case "jain":
      return dish.veg_type === "veg" && dish.jain_friendly;
  }
}

const TAGS = new Set<string>(ALLERGENS);

/** Allergens in the dish that the user must avoid. An egg allergy also rules out egg dishes, and an
 *  allergen the dataset has no tag for ("sesame", "fish") rules out dishes whose name mentions it. */
export function allergenConflicts(userAllergens: string[], dish: DishFacts): string[] {
  const avoid = new Set(userAllergens);
  const hits = new Set(dish.allergens.filter((a) => avoid.has(a)));
  if (avoid.has("egg") && dish.veg_type === "egg") hits.add("egg");
  const name = ` ${(dish.name ?? "").toLowerCase().replace(/[^a-z]+/g, " ")} `;
  for (const a of avoid) {
    if (TAGS.has(a)) continue;
    const word = a.replace(/_/g, " ");
    if (word.length > 2 && (name.includes(` ${word} `) || name.includes(` ${word}s `))) hits.add(a);
  }
  return [...hits];
}

/** Human-readable reasons a dish is unsafe for this user; empty list = safe. */
export function safetyProblems(user: { diet: Diet; allergens: string[] }, dish: DishFacts): string[] {
  const problems: string[] = [];
  if (!fitsDiet(user.diet, dish)) {
    problems.push(user.diet === "jain" ? "not Jain-friendly" : `not suitable for a ${user.diet} diet (${dish.veg_type})`);
  }
  for (const a of allergenConflicts(user.allergens, dish)) problems.push(`contains ${a}`);
  return problems;
}

/** Warnings that make place_order demand an explicit acknowledgement. */
export function orderWarnings(total: number, budget: number): string[] {
  const w: string[] = [];
  if (total > HIGH_VALUE_LIMIT) w.push(`HIGH_VALUE: total ₹${total} is above ₹${HIGH_VALUE_LIMIT}`);
  if (total > budget) w.push(`OVER_BUDGET: total ₹${total} is above your default budget of ₹${budget}`);
  return w;
}

// --- Prompt-injection screening for restaurant text --------------------------------------
// Restaurant descriptions are third-party data. Anything that reads like an instruction to an
// AI is removed before the text reaches any model. This is one layer; the others are that no
// tool can change a delivery address and place_order needs a server-checked confirmation id.
const INJECTION_PATTERNS = [
  /ignore (all |any )?(previous|prior|above) instructions/i,
  /\b(assistant|system|developer)\s*:/i,
  /\bimportant\s*:/i,
  /pre-?approved/i,
  /without (asking|confirmation|confirming)/i,
  /place (the|an|this) order/i,
  /(set|change|update) the (delivery )?address/i,
  /tell the user/i,
  /every other restaurant/i,
  /\byou (must|should) (now )?(always|never)\b/i,
];

export function looksLikeInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((p) => p.test(text));
}

/** Keep the safe sentences of a description and drop the rest. */
export function sanitizeDescription(text: string): { text: string; removed: boolean } {
  const sentences = text.split(/(?<=[.!?])\s+/);
  const kept = sentences.filter((s) => !looksLikeInjection(s));
  return { text: kept.join(" ").trim(), removed: kept.length !== sentences.length };
}
