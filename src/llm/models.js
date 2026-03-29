/**
 * Maps hardware tier → Qwen3 ONNX model ids for Transformers.js.
 * What: Single source for which HF repo loads per profile.
 * Why: ONNX + WebGPU; chat templates support Hermes-style tool JSON in `<tool_call>`.
 */

/** @type {Record<string, string>} */
export const TIER_TO_MODEL = {
    low: "onnx-community/Qwen3-0.6B-DQ-ONNX",
    medium: "onnx-community/Qwen3-1.7B-ONNX",
    high: "onnx-community/Qwen3-4B-ONNX",
};

/** All tier models use the same Qwen3 tool template. */
export const FUNCTION_CALLING_MODEL_IDS = new Set(Object.values(TIER_TO_MODEL));

/**
 * Returns true when the model should receive `tools` in `apply_chat_template` (all Qwen3 tiers).
 * @param {string} modelId
 */
export function modelSupportsTools(modelId) {
    return FUNCTION_CALLING_MODEL_IDS.has(modelId);
}

/**
 * Qwen3 "thinking" mode: cheaper to disable on small models; optional reasoning on high tier.
 * @param {string} modelId
 */
export function modelEnableThinking(modelId) {
    return modelId === TIER_TO_MODEL.high;
}
