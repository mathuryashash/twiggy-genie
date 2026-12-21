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
}

const SYNONYMS: Record<string, Allergen[]> = {
  dairy: ["dairy"], milk: ["dairy"], lactose: ["dairy"], cheese: ["dairy"], paneer: ["dairy"], ghee: ["dairy"],
  gluten: ["gluten"], wheat: ["gluten"],
  soy: ["soy"], soya: ["soy"], soybean: ["soy"],
  peanut: ["peanut"], groundnut: ["peanut"],
  tree_nut: ["tree_nut"], "tree nut": ["tree_nut"], treenut: ["tree_nut"], cashew: ["tree_nut"], almond: ["tree_nut"],
  walnut: ["tree_nut"], pistachio: ["tree_nut"],
  nut: ["peanut", "tree_nut"], // "no nuts" is read the safe way: both kinds
  egg: ["egg"],
  shellfish: ["shellfish"], prawn: ["shellfish"], shrimp: ["shellfish"], crab: ["shellfish"], lobster: ["shellfish"],
};

/** Map free text like "Peanuts" or "tree nuts" to dataset tags. Unknown words are kept as typed
 *  (lower case) so the profile still shows them, even though no dish is tagged with them. */
export function normalizeAllergens(input: string[]): string[] {
  const out = new Set<string>();
  for (const raw of input) {
    let word = raw.toLowerCase().trim().replace(/[-_]/g, " ").replace(/\s+/g, " ");
    if (!word) continue;
    if (word.endsWith("es") && SYNONYMS[word.slice(0, -2)]) word = word.slice(0, -2);
    else if (word.endsWith("s") && SYNONYMS[word.slice(0, -1)]) word = word.slice(0, -1);
    const tags = SYNONYMS[word];
    if (tags) tags.forEach((t) => out.add(t));
    else out.add(word.replace(/ /g, "_"));
  }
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

/** Allergens in the dish that the user must avoid. An egg allergy also rules out egg dishes. */
export function allergenConflicts(userAllergens: string[], dish: DishFacts): string[] {
  const avoid = new Set(userAllergens);
  const hits = new Set(dish.allergens.filter((a) => avoid.has(a)));
  if (avoid.has("egg") && dish.veg_type === "egg") hits.add("egg");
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
