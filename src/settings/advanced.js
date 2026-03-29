/**
 * Resolves effective hardware tier from auto benchmark + manual override.
 * What: Pure policy helpers for model picking.
 * Why: Settings UI and engine bootstrap must agree on one source of truth.
 */

import { loadAutoTier, loadTierOverride } from "../benchmark/hardwareTier.js";
import { TIER_TO_MODEL } from "../llm/models.js";

/**
 * Returns the tier used for model selection.
 * What: override wins when set; otherwise auto; default medium if missing auto.
 * Why: Fresh installs should not crash before benchmark writes auto tier.
 */
export function getResolvedTier() {
    const o = loadTierOverride();
    if (o === "low" || o === "medium" || o === "high") return o;
    const auto = loadAutoTier();
    if (auto === "no-support") return "no-support";
    if (auto === "low" || auto === "medium" || auto === "high") return auto;
    return "medium";
}

/**
 * Maps resolved tier to Hugging Face model id (except no-support).
 * What: Lookup helper.
 * Why: Engine layer should not embed the table twice.
 */
export function getModelIdForTier(tier) {
    if (tier === "no-support") return null;
    return TIER_TO_MODEL[tier] ?? TIER_TO_MODEL.medium;
}
