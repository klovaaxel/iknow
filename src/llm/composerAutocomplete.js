/**
 * Composer inline completion using the same loaded chat model as the main thread.
 * What: Short continuation with optional recent-turn context (no tools, no agent loop).
 * Why: A separate tiny model was noisy; thread-aware prompts on med/high tiers behave better.
 *
 * Alternatives (not implemented here): server-side completion, embedding retrieval over notes,
 * or masked LM (e.g. BERT fill-mask) for word-level only — each needs different infra.
 */

const MAX_CONTEXT_CHARS = 800;
const MAX_NEW_TOKENS = 32;
const MAX_WORDS = 12;
const MAX_OUTPUT_CHARS = 96;

const COMPLETION_SYSTEM = [
    "Du är inline-textförhandsvisning i en chatt: skriv bara nästa ord eller korta fras som DIREKT följer användarens sista tecken.",
    "Du är INTE assistenten i chatten — skriv inte ett svar, bara fortsätt deras mening.",
    "Upprepa inte deras sista ord som nytt subjekt (t.ex. efter ”…havet” börja inte med ”havet …”).",
    "Håll dig till svenska. Max tolv ord. En mening. Inga nya rader i förslaget.",
    "",
    "Exempel:",
    "Användare: Kan du förklara",
    "Du:  kort hur det funkar",
    "",
    "Användare: varför är gräset",
    "Du:  grönt på sommaren",
].join("\n");

/**
 * @param {string} s
 */
function stripThinkingBlocks(s) {
    if (typeof s !== "string") return "";
    const thinkOpen = "<" + "think" + ">";
    const thinkClose = "<" + "/" + "think" + ">";
    let t = s;
    for (;;) {
        const i = t.indexOf(thinkOpen);
        if (i === -1) break;
        let bodyStart = i + thinkOpen.length;
        if (t[bodyStart] === "\n") bodyStart += 1;
        const j = t.indexOf(thinkClose, bodyStart);
        if (j === -1) {
            t = t.slice(0, i);
            break;
        }
        let end = j + thinkClose.length;
        if (t[end] === "\n") end += 1;
        t = t.slice(0, i) + t.slice(end);
    }
    return t;
}

/**
 * @param {string} s
 */
function stripToolCallBlocks(s) {
    return typeof s === "string" ? s.replace(/<tool_call>\s*[\s\S]*?\s*<\/tool_call>/gi, "") : "";
}

/**
 * @param {string} draft
 */
function completionFocus(draft) {
    const d = typeof draft === "string" ? draft : "";
    const clipped = d.length > MAX_CONTEXT_CHARS ? d.slice(-MAX_CONTEXT_CHARS) : d;
    const lines = clipped.split(/\n/);
    const last = (lines[lines.length - 1] ?? "").trimEnd();
    if (last.length >= 4) return { userPayload: clipped, tailForCheck: last };
    const prev = lines.length >= 2 ? (lines[lines.length - 2] ?? "").trimEnd() : "";
    const joined = prev && last ? `${prev} ${last}`.trimEnd() : clipped.trimEnd();
    return { userPayload: clipped, tailForCheck: joined || clipped.trimEnd() };
}

/**
 * @param {string} s
 */
function looksLikeAssistantReply(s) {
    const t = s.trim();
    if (t.length < 3) return true;
    const badStarts =
        /^(jag\s+(kan\s+inte|vill\s+gärna\s+hjälpa|hjälper\s+dig|rekommenderar|förklarar\s+gärna)|här\s+är|enligt\s+(min|wikipedia)|tyvärr\s+kan\s+jag|som\s+(ai|språkmodell)|absolut,\s*jag|självklart,\s*jag|hej[,!]?\s|hallå[,!]?\s)/i;
    if (badStarts.test(t)) return true;
    if (/\?\s*$/.test(t) && t.length > 40) return true;
    return false;
}

/**
 * @param {string} s
 */
function hasGarbage(s) {
    return (
        /<\/?\s*think/i.test(s) ||
        /<tool_call/i.test(s) ||
        /\[?\s*inst\]?|im_start|im_end|\{\{/i.test(s) ||
        /^(user|assistant|system)\s*:/im.test(s)
    );
}

/**
 * @param {string} s
 */
function normalizeWs(s) {
    return s.trim().replace(/\s+/g, " ");
}

/**
 * @param {string} s
 */
function hasGluedSentenceBreak(s) {
    return /[.!?][A-Za-zÅÄÖåäö]/.test(s);
}

/**
 * @param {string} line
 */
function clampWordsAndChars(line) {
    const words = line.trim().split(/\s+/).filter(Boolean).slice(0, MAX_WORDS);
    let out = words.join(" ");
    if (out.length > MAX_OUTPUT_CHARS) out = `${out.slice(0, MAX_OUTPUT_CHARS - 1).trimEnd()}…`;
    return out.trim();
}

/**
 * @param {string} tail
 */
function lastSignificantToken(tail) {
    const w = normalizeWs(tail).split(/\s+/).filter(Boolean).pop();
    return w && w.length >= 4 ? w.toLowerCase() : "";
}

/**
 * @param {string} tail
 * @param {string} completion
 */
function repeatsLastSubjectToken(tail, completion) {
    const lastTok = lastSignificantToken(tail);
    if (!lastTok) return false;
    const first = completion.trim().split(/\s+/).filter(Boolean)[0]?.toLowerCase() ?? "";
    return first === lastTok;
}

/**
 * @param {string} userPayload
 * @param {string} completion
 */
function stripEmbeddedUserEcho(userPayload, completion) {
    const u = normalizeWs(userPayload).toLowerCase();
    const c = completion;
    const cLow = c.toLowerCase();
    const words = u.split(/\s+/).filter(Boolean);
    let t = c;
    for (let k = Math.min(8, words.length); k >= 2; k--) {
        const phrase = words.slice(-k).join(" ");
        if (phrase.length < 10) continue;
        const idx = cLow.indexOf(phrase);
        if (idx === -1) continue;
        if (idx > 0) {
            t = c.slice(0, idx).trim();
            break;
        }
        if (idx === 0 && c.length > phrase.length) {
            t = c.slice(phrase.length).trim();
            break;
        }
    }
    return t;
}

/**
 * @param {string} userPayload
 * @param {string[]} contextLines
 */
function buildUserMessage(userPayload, contextLines) {
    const ctx = contextLines.filter((s) => typeof s === "string" && s.trim()).slice(-6);
    if (ctx.length === 0) {
        return `Skriv ENDAST nästa korta fragment (max tolv ord). Repetera inte deras sista ord.\n\n${userPayload}`;
    }
    return [
        "Senaste i konversationen (bara för ton och ämne — svara INTE på det här, fortsätt bara deras rad):",
        ...ctx,
        "",
        "Pågående meddelande att fortsätta direkt efter sista tecknet:",
        userPayload,
    ].join("\n");
}

/**
 * @param {string} tail
 * @param {string} userPayload
 * @param {string} raw
 */
function normalizeCompletion(tail, userPayload, raw) {
    let t = stripToolCallBlocks(stripThinkingBlocks(raw)).trim();
    t = t.replace(/^(assistant|user|system|du)\s*:\s*/i, "").trim();
    t = (t.split(/\n/)[0] ?? "").trim();
    t = t.replace(/^["'«»]+|["'«»]+$/g, "").trim();
    if (t.length < 2 || hasGarbage(t)) return "";

    if (hasGluedSentenceBreak(t)) return "";

    const lowT = t.toLowerCase();
    const lowTail = tail.trimEnd().toLowerCase();
    if (lowTail.length >= 6 && lowT.startsWith(lowTail)) {
        t = t.slice(tail.trimEnd().length).trim();
    }

    t = stripEmbeddedUserEcho(userPayload, t);
    if (hasGluedSentenceBreak(t)) return "";

    if (repeatsLastSubjectToken(tail, t)) return "";

    if (looksLikeAssistantReply(t)) return "";

    const stop = t.search(/[.!?]\s/);
    if (stop !== -1) t = t.slice(0, stop + 1).trim();

    t = clampWordsAndChars(t);
    if (t.length < 2) return "";
    if (repeatsLastSubjectToken(tail, t)) return "";
    return t;
}

/**
 * @param {Record<string, unknown>} engine TextGenerationPipeline (Transformers.js).
 * @param {string} draft Current textarea value (may include trailing spaces).
 * @param {string[]} [contextLines] Recent "Användare:/Assistent:" lines for tone.
 * @returns {Promise<string>} Suggested continuation, or empty string.
 */
export async function runComposerAutocomplete(engine, draft, contextLines = []) {
    const d = typeof draft === "string" ? draft : "";
    const trimmed = d.trim();
    if (trimmed.length < 6) return "";

    const { userPayload, tailForCheck } = completionFocus(d);
    const userMessage = buildUserMessage(userPayload, contextLines);

    /** @type {{ role: string, content: string }[]} */
    const messages = [
        { role: "system", content: COMPLETION_SYSTEM },
        { role: "user", content: userMessage },
    ];

    const tokenizer = /** @type {{ apply_chat_template: (m: unknown, o: Record<string, unknown>) => string }} */ (
        engine.tokenizer
    );
    const prompt = tokenizer.apply_chat_template(messages, {
        tokenize: false,
        add_generation_prompt: true,
        enable_thinking: false,
    });

    const run = /** @type {(p: string, o: Record<string, unknown>) => Promise<unknown>} */ (engine);
    /** @type {Record<string, unknown>} */
    const sampled = {
        max_new_tokens: MAX_NEW_TOKENS,
        do_sample: true,
        temperature: 0.25,
        top_p: 0.85,
        return_full_text: false,
    };
    /** @type {Record<string, unknown>} */
    const greedy = {
        max_new_tokens: MAX_NEW_TOKENS,
        do_sample: false,
        return_full_text: false,
    };

    let out;
    try {
        out = await run(prompt, sampled);
    } catch {
        out = await run(prompt, greedy);
    }
    /** @type {{ generated_text?: string } | { generated_text?: string }[]} */
    const single = Array.isArray(out) ? out[0] : out;
    const raw = typeof single?.generated_text === "string" ? single.generated_text : "";

    return normalizeCompletion(tailForCheck, userPayload, raw);
}
