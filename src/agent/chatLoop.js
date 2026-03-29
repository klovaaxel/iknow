/**
 * Agent-style chat for Transformers.js: Qwen3 chat template + optional tool rounds.
 * What: apply_chat_template → text-generation pipeline → parse `<tool_call>` JSON.
 * Why: Wikipedia/DDG via same OpenAI-shaped tool defs Qwen3 was trained on.
 */

import { getTransformers } from "../llm/engine.js";
import { CHAT_TOOLS, executeToolCall } from "../tools/registry.js";

/** Enough rounds for one failed attempt plus recovery; small models often need retries. */
const MAX_TOOL_ROUNDS = 10;

/** One search → read → answer; parallel calls waste steps on small checkpoints. */
const MAX_TOOL_CALLS_PER_ASSISTANT_MESSAGE = 1;

const TOOL_FALLBACK_MIN_CHARS = 48;
const TOOL_FALLBACK_MAX_CHARS = 1800;

/**
 * @param {{ role?: string, content?: string }[]} msgs
 */
function lastSubstantiveToolContent(msgs) {
    for (let i = msgs.length - 1; i >= 0; i--) {
        const m = /** @type {{ role?: string, content?: string }} */ (msgs[i]);
        if (m.role !== "tool" || typeof m.content !== "string") continue;
        const s = m.content.trim();
        if (s.length >= TOOL_FALLBACK_MIN_CHARS) return s;
    }
    return "";
}

/**
 * @param {string} toolText
 */
function assistantFallbackWhenModelSilentAfterTool(toolText) {
    const body =
        toolText.length > TOOL_FALLBACK_MAX_CHARS ? `${toolText.slice(0, TOOL_FALLBACK_MAX_CHARS)}…` : toolText;
    return `Jag kunde inte sammanfatta själv den här gången. Här är relevant utdrag från källan:\n\n${body}`;
}

/**
 * Removes Qwen3 reasoning blocks (think … think) when thinking mode is on.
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
 * Strips `<tool_call>...</tool_call>` from assistant text (user-visible / persisted `content`).
 * @param {string} s
 */
function stripToolCallBlocks(s) {
    return typeof s === "string" ? s.replace(/<tool_call>\s*[\s\S]*?\s*<\/tool_call>/gi, "") : "";
}

/**
 * Parses Hermes-style tool JSON blocks from model output.
 * @param {string} text
 * @returns {{ name: string, arguments: Record<string, unknown> | string }[]}
 */
function parseToolCallsFromText(text) {
    if (typeof text !== "string") return [];
    const re = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi;
    /** @type {{ name: string, arguments: Record<string, unknown> | string }[]} */
    const calls = [];
    let m;
    while ((m = re.exec(text)) !== null) {
        try {
            const obj = JSON.parse(m[1].trim());
            if (obj && typeof obj.name === "string") {
                calls.push({ name: obj.name, arguments: obj.arguments ?? {} });
            }
        } catch {
            /* malformed JSON in tool block */
        }
    }
    return calls;
}

/**
 * @param {{ name: string, arguments: Record<string, unknown> | string }[]} parsed
 * @param {number} round
 */
function toOpenAIToolCalls(parsed, round) {
    return parsed.map((p, i) => ({
        id: `call_${round}_${i}`,
        type: "function",
        function: {
            name: p.name,
            arguments: typeof p.arguments === "string" ? p.arguments : JSON.stringify(p.arguments ?? {}),
        },
    }));
}

/**
 * Strips thinking + tool markup for streaming display checks.
 * @param {string} buf
 */
function visibleForStreamCheck(buf) {
    return stripToolCallBlocks(stripThinkingBlocks(buf)).trimStart();
}

/**
 * @param {Record<string, unknown>[]} msgs
 */
function toTemplateConversation(msgs) {
    return msgs.map((m) => {
        const role = /** @type {string} */ (m.role);
        if (role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
            return {
                role: "assistant",
                content: typeof m.content === "string" ? m.content : "",
                tool_calls: m.tool_calls,
            };
        }
        if (role === "tool") {
            return {
                role: "tool",
                content: typeof m.content === "string" ? m.content : String(m.content ?? ""),
            };
        }
        return {
            role,
            content: typeof m.content === "string" ? m.content : String(m.content ?? ""),
        };
    });
}

/**
 * Runs one user turn and returns assistant text plus full message list to persist.
 * @param {Record<string, unknown>} engine TextGenerationPipeline
 * @param {Record<string, unknown>[]} messages
 * @param {{
 *   supportsTools?: boolean,
 *   enableThinking?: boolean,
 *   queryFallback?: string,
 *   onToken?: (t: string) => void,
 *   onToolStart?: (name: string) => void,
 * }} [options]
 */
export async function runAgentTurn(engine, messages, options = {}) {
    const { TextStreamer } = await getTransformers();
    const supportsTools = Boolean(options.supportsTools);
    const enableThinking = Boolean(options.enableThinking);
    const maxTokens = supportsTools ? 900 : 600;

    /** @type {Record<string, unknown>[]} */
    let current = messages.map((m) => ({ ...m }));

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        const hasToolMessages = current.some((m) => m.role === "tool");
        const roundMaxTokens = supportsTools ? (hasToolMessages ? 1400 : maxTokens) : maxTokens;
        const temperature = supportsTools && hasToolMessages ? 0.35 : 0.55;

        const conv = toTemplateConversation(current);
        /** @type {Record<string, unknown>} */
        const tplOpts = {
            tokenize: false,
            add_generation_prompt: true,
            enable_thinking: enableThinking,
        };
        if (supportsTools) {
            tplOpts.tools = CHAT_TOOLS;
        }

        const prompt = engine.tokenizer.apply_chat_template(conv, tplOpts);

        let streamAccum = "";
        /** @type {InstanceType<typeof TextStreamer> | undefined} */
        let streamer;
        if (options.onToken) {
            streamer = new TextStreamer(engine.tokenizer, {
                skip_prompt: true,
                skip_special_tokens: true,
                callback_function: (/** @type {string} */ chunk) => {
                    streamAccum += chunk;
                    const check = visibleForStreamCheck(streamAccum);
                    if (/^<\s*tool_call\b/i.test(check)) return;
                    options.onToken?.(stripThinkingBlocks(streamAccum));
                },
            });
        }

        /** @type {Record<string, unknown>} */
        const genOpts = {
            max_new_tokens: roundMaxTokens,
            do_sample: true,
            temperature,
            return_full_text: false,
        };
        if (streamer) {
            genOpts.streamer = streamer;
        }

        const out = /** @type {unknown} */ (
            await /** @type {(p: string, o: Record<string, unknown>) => Promise<unknown>} */ (engine)(prompt, genOpts)
        );
        /** @type {{ generated_text?: string } | { generated_text?: string }[]} */
        const single = Array.isArray(out) ? out[0] : out;
        const raw = typeof single?.generated_text === "string" ? single.generated_text : "";

        const full = stripThinkingBlocks(raw);
        const parsedCalls = supportsTools ? parseToolCallsFromText(full) : [];

        if (supportsTools && parsedCalls.length > 0) {
            const tool_calls = toOpenAIToolCalls(parsedCalls, round);
            const assistantVisible = stripToolCallBlocks(full).trim();
            current.push({
                role: "assistant",
                content: assistantVisible,
                tool_calls,
            });
            const queryFallback = typeof options.queryFallback === "string" ? options.queryFallback : "";
            const skippedHint =
                "Överhoppad: använd bara ett verktyg per svar. Läs resultatet ovan, svara användaren kort, eller gör ett nytt anrop om du behöver mer.";
            for (let i = 0; i < tool_calls.length; i++) {
                const tc = tool_calls[i];
                if (i >= MAX_TOOL_CALLS_PER_ASSISTANT_MESSAGE) {
                    current.push({
                        role: "tool",
                        tool_call_id: tc.id,
                        content: skippedHint,
                    });
                    continue;
                }
                const name = tc.function?.name ?? "";
                const args = tc.function?.arguments ?? "{}";
                options.onToolStart?.(name);
                const toolResult = await executeToolCall(name, args, { queryFallback });
                current.push({
                    role: "tool",
                    tool_call_id: tc.id,
                    content: toolResult,
                });
            }
            continue;
        }

        let text = stripToolCallBlocks(full).trim();
        if (supportsTools && (!text || !text.trim())) {
            const fromTool = lastSubstantiveToolContent(current);
            if (fromTool) {
                text = assistantFallbackWhenModelSilentAfterTool(fromTool);
            }
        }
        if (supportsTools && (!text || !text.trim())) {
            text = "Hur kan jag hjälpa dig vidare?";
        }
        options.onToken?.(text);
        current.push({
            role: "assistant",
            content: text,
        });
        return { text, messages: current };
    }

    const fallback = "Jag nådde max antal verktygssteg. Förenkla gärna frågan.";
    options.onToken?.(fallback);
    current.push({
        role: "assistant",
        content: fallback,
    });
    return {
        text: current[current.length - 1].content,
        messages: current,
    };
}
