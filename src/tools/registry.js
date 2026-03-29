// @ts-check
/**
 * Dispatches tool calls from the LLM to concrete implementations.
 * What: Maps tool name → async handler.
 * Why: Agent loop stays generic; tools stay testable in isolation.
 */

import { duckduckgoInstantSearch, isDdgInstantEffectivelyEmpty } from "./duckduckgoInstant.js";
import { wikipediaSearchAndSummarize } from "./wikipedia.js";

/**
 * OpenAI `function.name` values we implement. Keep in sync with {@link CHAT_TOOLS}.
 * @typedef {"wikipedia_search" | "duckduckgo_instant"} KnownChatToolName
 */

/**
 * @param {never} x
 * @returns {never}
 */
function assertNever(x) {
    throw new Error(`Ohanterat verktyg (exhaustiveness): ${String(x)}`);
}

/**
 * @param {string} name
 * @returns {name is KnownChatToolName}
 */
function isKnownToolName(name) {
    return name === "wikipedia_search" || name === "duckduckgo_instant";
}

/** Maps common variants to OpenAI `function.name` values. */
const TOOL_NAME_ALIASES = {
    wikipedia_search: "wikipedia_search",
    wikipedia: "wikipedia_search",
    wiki: "wikipedia_search",
    duckduckgo_instant: "duckduckgo_instant",
    duckduckgo: "duckduckgo_instant",
    ddg: "duckduckgo_instant",
};

/**
 * @param {string} raw
 */
function normalizeToolName(raw) {
    const trimmed = String(raw ?? "").trim();
    const underscored = trimmed.toLowerCase().replace(/\s+/g, "_");
    return TOOL_NAME_ALIASES[underscored] ?? trimmed;
}

/**
 * Model sometimes emits the user's question as `function.name` instead of a tool id.
 * @param {string} name
 */
function looksLikeMisusedQuestionAsToolName(name) {
    const n = String(name ?? "").trim();
    if (n.length < 10) return false;
    if (isKnownToolName(normalizeToolName(n))) return false;
    return /[\s?.,;]/.test(n) || n.length > 36;
}

/**
 * @param {Record<string, unknown>} parsed
 */
function extractQueryParam(parsed) {
    const q = parsed?.query ?? parsed?.q ?? "";
    return typeof q === "string" ? q : String(q ?? "");
}

/**
 * @param {KnownChatToolName} name
 * @param {Record<string, unknown>} parsed
 */
async function executeKnownTool(name, parsed, queryFallback) {
    let q = extractQueryParam(parsed).trim();
    if (!q && queryFallback) {
        q = queryFallback;
    }
    switch (name) {
        case "wikipedia_search": {
            const lang = typeof parsed?.lang === "string" ? parsed.lang : "sv";
            return await wikipediaSearchAndSummarize(q, lang);
        }
        case "duckduckgo_instant": {
            const ddg = await duckduckgoInstantSearch(q);
            if (!isDdgInstantEffectivelyEmpty(ddg)) {
                return ddg;
            }
            const wiki = await wikipediaSearchAndSummarize(q, "sv");
            return `DuckDuckGo hade inget snabbsvar. Här är Wikipedia i stället:\n\n${wiki}`;
        }
        default:
            return assertNever(name);
    }
}

/**
 * Executes one tool by OpenAI-style name with JSON arguments string or object.
 * What: Shared by the agent loop after model emits tool_calls.
 * Why: Central error handling returns strings the model can read.
 * @param {string} name
 * @param {string | Record<string, unknown>} args
 * @param {{ queryFallback?: string }} [execOptions]
 */
export async function executeToolCall(name, args, execOptions = {}) {
    const queryFallback =
        typeof execOptions.queryFallback === "string" ? execOptions.queryFallback.trim().slice(0, 240) : "";
    const resolved = normalizeToolName(name);

    if (looksLikeMisusedQuestionAsToolName(name)) {
        const q = String(name).trim().slice(0, 240);
        try {
            return await wikipediaSearchAndSummarize(q, "sv");
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            return `Verktygsfel (wikipedia_search): ${msg}`;
        }
    }

    let parsed = args;
    if (typeof args === "string") {
        try {
            parsed = JSON.parse(args);
        } catch {
            parsed = {};
        }
    }
    const record = typeof parsed === "object" && parsed !== null ? /** @type {Record<string, unknown>} */ (parsed) : {};
    try {
        if (!isKnownToolName(resolved)) {
            return `Ogiltigt verktygsnamn (${name}). Använd exakt wikipedia_search eller duckduckgo_instant med JSON, t.ex. {"query":"socker","lang":"sv"}.`;
        }
        const q = extractQueryParam(record).trim();
        if (!q && !queryFallback) {
            return 'Parameter "query" saknas eller är tom. Exempel: {"query":"socker sockerarter","lang":"sv"}.';
        }
        return await executeKnownTool(resolved, record, queryFallback || undefined);
    } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return `Verktygsfel (${resolved}): ${msg}`;
    }
}

/**
 * OpenAI-compatible tool definitions for Qwen3's `apply_chat_template(..., { tools })`.
 * What: Same schema shape as Chat Completions `tools`; consumed by the tokenizer, not a remote API.
 * Why: Documents parameters the model should fill for Wikipedia/DDG.
 */
export const CHAT_TOOLS = [
    {
        type: "function",
        function: {
            name: "wikipedia_search",
            description:
                'Sök fakta i Wikipedia (sv/en). Resultatet är bara för dig internt — skriv sedan ett kort, naturligt svar till användaren utan att klistra in allt rått. Högst ett verktyg per svar. Korta sökord (t.ex. "socker").',
            parameters: {
                type: "object",
                properties: {
                    query: {
                        type: "string",
                        description: "2–8 sökord centrerade på ämnet; undvik långa meningar",
                    },
                    lang: { type: "string", description: "Språkdomän: sv eller en", enum: ["sv", "en"] },
                },
                required: ["query"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "duckduckgo_instant",
            description:
                "DuckDuckGos snabbsvar (ofta tomt; wikipedia_search är bättre till djup fakta). Resultatet är internt — sammanfatta i ditt svar till användaren. Högst ett verktyg per svar.",
            parameters: {
                type: "object",
                properties: {
                    query: { type: "string", description: "Sökfråga" },
                },
                required: ["query"],
            },
        },
    },
];
