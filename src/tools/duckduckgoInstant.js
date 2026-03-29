/**
 * DuckDuckGo Instant Answer API via JSONP.
 * What: Fetches structured instant answers without API keys.
 * Why: api.duckduckgo.com blocks fetch() CORS; JSONP still works in browsers.
 */

const JSONP_TIMEOUT_MS = 12000;

/**
 * Injects a script tag and resolves with parsed JSON or rejects on timeout/error.
 * What: Low-level JSONP helper shared by search tools.
 * Why: Centralises cleanup (remove script, delete global callback).
 */
export function jsonp(url, callbackParam = "callback") {
    return new Promise((resolve, reject) => {
        const cbName = `jagvet_jsonp_${Math.random().toString(36).slice(2)}`;
        const script = document.createElement("script");
        const timer = setTimeout(() => {
            cleanup();
            reject(new Error("DuckDuckGo svarade inte i tid."));
        }, JSONP_TIMEOUT_MS);

        function cleanup() {
            clearTimeout(timer);
            delete globalThis[cbName];
            script.remove();
        }

        globalThis[cbName] = (data) => {
            cleanup();
            resolve(data);
        };

        const join = url.includes("?") ? "&" : "?";
        script.src = `${url}${join}${callbackParam}=${encodeURIComponent(cbName)}`;
        script.onerror = () => {
            cleanup();
            reject(new Error("Kunde inte nå DuckDuckGo."));
        };
        document.head.append(script);
    });
}

/**
 * Returns a short text summary from DDG instant answer payload.
 * What: Normalises API shape for the LLM tool result.
 * Why: Models need compact strings, not raw JSON.
 */
export function formatDdgInstantForLlm(data) {
    if (!data || typeof data !== "object") return "Inget snabbsvar från DuckDuckGo.";
    const parts = [];
    if (data.AbstractText) parts.push(String(data.AbstractText));
    if (data.Answer) parts.push(String(data.Answer));
    if (data.Definition) parts.push(String(data.Definition));
    if (Array.isArray(data.RelatedTopics)) {
        const tops = data.RelatedTopics.slice(0, 5)
            .map((t) => (typeof t === "object" && t.Text ? t.Text : String(t)))
            .filter(Boolean);
        if (tops.length) parts.push("Relaterat: " + tops.join(" | "));
    }
    if (!parts.length) return DDG_EMPTY_INSTANT_MESSAGE;
    return parts.join("\n\n");
}

/** Exact string when DDG returns no abstract/answer (used for Wikipedia fallback). */
export const DDG_EMPTY_INSTANT_MESSAGE = "Inget snabbsvar för denna fråga (det är normalt).";

const DDG_EMPTY_LEGACY = "Inget snabbsvar från DuckDuckGo.";

/**
 * @param {string} formatted
 * @returns {boolean}
 */
export function isDdgInstantEffectivelyEmpty(formatted) {
    const t = String(formatted || "").trim();
    return t === DDG_EMPTY_INSTANT_MESSAGE || t === DDG_EMPTY_LEGACY;
}

/**
 * Runs a DDG instant query and returns LLM-ready text.
 * What: Tool implementation entry.
 * Why: Keeps URL encoding and params in one place.
 */
export async function duckduckgoInstantSearch(query) {
    const q = String(query || "").trim();
    if (!q) return "Tom sökfråga.";
    const params = new URLSearchParams({
        q,
        format: "json",
        no_html: "1",
        skip_disambig: "1",
    });
    const url = `https://api.duckduckgo.com/?${params.toString()}`;
    const data = await jsonp(url);
    return formatDdgInstantForLlm(data);
}
