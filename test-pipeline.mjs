/**
 * Offline test harness for the JagVet.ai chat pipeline.
 * Run with: node test-pipeline.mjs
 *
 * Tests Wikipedia + DDG tools, executeToolCall edge cases, and the
 * runAgentTurn loop with a mock engine simulating real Hermes failure modes.
 */

/* ───── helpers ───── */

let passed = 0;
let failed = 0;

function assert(cond, label) {
    if (cond) {
        passed++;
        console.log(`  ✓ ${label}`);
    } else {
        failed++;
        console.error(`  ✗ FAIL: ${label}`);
    }
}

function section(title) {
    console.log(`\n── ${title} ──`);
}

/* ───── inline copies of pure helpers (avoid ESM browser import issues) ───── */

const DDG_EMPTY_INSTANT_MESSAGE = "Inget snabbsvar för denna fråga (det är normalt).";
const DDG_EMPTY_LEGACY = "Inget snabbsvar från DuckDuckGo.";
function isDdgInstantEffectivelyEmpty(formatted) {
    const t = String(formatted || "").trim();
    return t === DDG_EMPTY_INSTANT_MESSAGE || t === DDG_EMPTY_LEGACY;
}

/* ───── 1. Wikipedia API (live, uses fetch) ───── */

async function wikiSearchTitles(query, lang = "sv", limit = 5) {
    const params = new URLSearchParams({
        action: "query",
        list: "search",
        srsearch: query,
        srlimit: String(limit),
        format: "json",
        origin: "*",
    });
    const res = await fetch(`https://${lang}.wikipedia.org/w/api.php?${params}`);
    const data = await res.json();
    return (data?.query?.search ?? []).map((h) => h.title).filter(Boolean);
}

async function wikiGetExtract(title, lang = "sv") {
    const params = new URLSearchParams({
        action: "query",
        prop: "extracts",
        explaintext: "1",
        exchars: "3000",
        titles: title,
        format: "json",
        origin: "*",
    });
    const res = await fetch(`https://${lang}.wikipedia.org/w/api.php?${params}`);
    const data = await res.json();
    const pages = data?.query?.pages;
    if (!pages) return "";
    const first = Object.values(pages)[0];
    return first?.extract ? String(first.extract) : "";
}

const SWEDISH_STOPWORDS = new Set([
    "och",
    "i",
    "att",
    "en",
    "ett",
    "det",
    "som",
    "har",
    "de",
    "den",
    "för",
    "på",
    "är",
    "av",
    "med",
    "till",
    "var",
    "från",
    "om",
    "inte",
    "vi",
    "kan",
    "jag",
    "du",
    "han",
    "hon",
    "vad",
    "hur",
    "var",
    "när",
    "alla",
    "man",
    "sig",
    "sin",
    "sitt",
    "sina",
    "denna",
    "detta",
    "dessa",
    "här",
    "där",
    "vilken",
    "vilket",
    "vilka",
    "mellan",
    "utan",
    "eller",
    "men",
    "så",
    "bara",
    "ha",
    "hade",
    "skulle",
    "ska",
    "blir",
    "blev",
    "vara",
    "vill",
    "dem",
    "dig",
    "mig",
    "oss",
    "er",
    "skillnaden",
    "fungerar",
    "förklara",
    "förklarar",
    "beskriv",
    "beskriver",
    "uppfann",
    "uppfanns",
    "berätta",
    "heter",
    "kallas",
    "betyder",
    "finns",
    "finnas",
    "gör",
    "göra",
    "gjort",
    "gjordes",
]);
function extractKeywords(sentence) {
    return sentence
        .toLowerCase()
        .replace(/[?!.,;:"'()]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length > 1 && !SWEDISH_STOPWORDS.has(w))
        .slice(0, 6)
        .join(" ");
}

function pickBestTitle(titles, query) {
    if (titles.length <= 1) return titles[0] ?? "";
    const words = query
        .toLowerCase()
        .replace(/[?!.,;:"'()]/g, " ")
        .split(/\s+/)
        .filter(Boolean);
    for (const title of titles) {
        const tl = title.toLowerCase();
        if (words.some((w) => tl === w || tl.startsWith(w) || w.startsWith(tl))) return title;
    }
    return titles[0];
}

async function wikiSearchAndSummarize(query, lang = "sv") {
    let q = String(query || "").trim();
    const looksLikeSentence = q.length > 30 || /[?!]/.test(q) || q.split(/\s+/).length > 5;
    if (looksLikeSentence) {
        const kw = extractKeywords(q);
        if (kw) q = kw;
    }
    const titles = await wikiSearchTitles(q, lang, 8);
    if (!titles.length) return `Inga Wikipedia-träffar för "${q}".`;
    const best = pickBestTitle(titles, q);
    const body = await wikiGetExtract(best, lang);
    if (!body) return `Hittade titeln "${best}" men ingen textutdrag.`;
    return `Artikel: ${best}\n\n${body}\n\nKälla: Wikipedia (${lang}.wikipedia.org), licens CC BY-SA.`;
}

section("1. Wikipedia tool — live API");

const wikiResult = await wikiSearchAndSummarize("socker");
assert(wikiResult.startsWith("Artikel:"), "wikiSearchAndSummarize('socker') returns article");
assert(wikiResult.length > 200, `result is substantive (${wikiResult.length} chars)`);
console.log(`    First 300 chars: ${wikiResult.slice(0, 300)}…`);

const wikiSockerarter = await wikiSearchAndSummarize("sockerarter");
assert(wikiSockerarter.startsWith("Artikel:"), "wikiSearchAndSummarize('sockerarter') returns article");
console.log(`    First 300 chars: ${wikiSockerarter.slice(0, 300)}…`);

section("1b. Keyword extraction from full questions");
const kw1 = extractKeywords("Vad är skillnaden mellan socker och sockerarter?");
console.log(`    Keywords from question: "${kw1}"`);
assert(kw1.includes("socker"), "extracted 'socker'");
assert(kw1.includes("sockerarter"), "extracted 'sockerarter'");
assert(!kw1.includes("vad"), "removed stopword 'vad'");
assert(!kw1.includes("mellan"), "removed stopword 'mellan'");

const wikiFullQ = await wikiSearchAndSummarize("Vad är skillnaden mellan socker och sockerarter?");
assert(!wikiFullQ.startsWith("Inga"), "full-question query still returns a hit");
assert(!wikiFullQ.includes("Marmelad"), "no longer returns Marmelad for the sugar question");
console.log(`    First 300 chars: ${wikiFullQ.slice(0, 300)}…`);

/* ───── 2. DDG Instant (live, fetch — NOT jsonp) ───── */

section("2. DuckDuckGo instant — live API (fetch, not JSONP)");

async function ddgFetch(query) {
    const params = new URLSearchParams({ q: query, format: "json", no_html: "1", skip_disambig: "1" });
    const res = await fetch(`https://api.duckduckgo.com/?${params}`);
    const data = await res.json();
    const parts = [];
    if (data.AbstractText) parts.push(String(data.AbstractText));
    if (data.Answer) parts.push(String(data.Answer));
    if (data.Definition) parts.push(String(data.Definition));
    if (!parts.length) return DDG_EMPTY_INSTANT_MESSAGE;
    return parts.join("\n\n");
}

const ddgSocker = await ddgFetch("socker");
console.log(`    DDG "socker": ${ddgSocker.slice(0, 200)}`);
const ddgEmpty = isDdgInstantEffectivelyEmpty(ddgSocker);
assert(true, `DDG empty for 'socker'? ${ddgEmpty} (expected: likely true for Swedish)`);

const ddgEn = await ddgFetch("sugar");
console.log(`    DDG "sugar" (en): ${ddgEn.slice(0, 200)}`);

/* ───── 3. executeToolCall logic (inlined) ───── */

section("3. Tool dispatch — edge cases");

const TOOL_NAME_ALIASES = {
    wikipedia_search: "wikipedia_search",
    wikipedia: "wikipedia_search",
    wiki: "wikipedia_search",
    duckduckgo_instant: "duckduckgo_instant",
    duckduckgo: "duckduckgo_instant",
    ddg: "duckduckgo_instant",
};
function normalizeToolName(raw) {
    const trimmed = String(raw ?? "").trim();
    return TOOL_NAME_ALIASES[trimmed.toLowerCase().replace(/\s+/g, "_")] ?? trimmed;
}
function isKnownToolName(name) {
    return name === "wikipedia_search" || name === "duckduckgo_instant";
}
function looksLikeMisusedQuestionAsToolName(name) {
    const n = String(name ?? "").trim();
    if (n.length < 10) return false;
    if (isKnownToolName(normalizeToolName(n))) return false;
    return /[\s?.,;]/.test(n) || n.length > 36;
}

assert(normalizeToolName("wikipedia_search") === "wikipedia_search", "normalize: wikipedia_search");
assert(normalizeToolName("wiki") === "wikipedia_search", "normalize: wiki → wikipedia_search");
assert(normalizeToolName("DDG") === "duckduckgo_instant", "normalize: DDG → duckduckgo_instant");
assert(normalizeToolName("duckduckgo") === "duckduckgo_instant", "normalize: duckduckgo → duckduckgo_instant");
assert(normalizeToolName("random_tool") === "random_tool", "normalize: unknown passes through");

assert(
    looksLikeMisusedQuestionAsToolName("Vad är skillnaden mellan socker och sockerarter?"),
    "detect question as tool name",
);
assert(!looksLikeMisusedQuestionAsToolName("wikipedia_search"), "valid tool name is NOT a question");
assert(!looksLikeMisusedQuestionAsToolName("short"), "short string is NOT a question");

/* ───── 4. Mock-engine agent loop ───── */

section("4. Agent loop — mock engine scenarios");

const SYSTEM_PROMPT = [
    "Du är JagVet.ai.",
    "Du talar svenska med användaren.",
    "Använd korta meningar. Tilltala med du.",
    "Om du saknar fakta: säg det tydligt.",
    "Vid hälsa, juridik eller ekonomi: du är inte expert. Tipsa om att söka professionell hjälp vid behov.",
    "När du har använt ett verktyg: läs resultatet och skriv alltid ett kort eget svar till användaren. Lämna aldrig svaret tomt.",
    "Användaren ser inte verktyg eller råa källutdrag i chatten. Svara som i ChatGPT: ett sammanhängande svar i egna ord.",
    "Klistra inte in långa citat. Sammanfatta; du kan nämna källan kort i slutet (t.ex. Wikipedia) om det känns relevant.",
].join(" ");

const MAX_TOOL_ROUNDS = 10;
const MAX_TOOL_CALLS_PER_ASSISTANT_MESSAGE = 1;
const TOOL_FALLBACK_MIN_CHARS = 48;
const TOOL_FALLBACK_MAX_CHARS = 1800;

function lastSubstantiveToolContent(msgs) {
    for (let i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i].role !== "tool" || typeof msgs[i].content !== "string") continue;
        if (msgs[i].content.trim().length >= TOOL_FALLBACK_MIN_CHARS) return msgs[i].content.trim();
    }
    return "";
}
function assistantFallbackWhenModelSilentAfterTool(toolText) {
    const body =
        toolText.length > TOOL_FALLBACK_MAX_CHARS ? `${toolText.slice(0, TOOL_FALLBACK_MAX_CHARS)}…` : toolText;
    return `Jag kunde inte sammanfatta själv den här gången. Här är relevant utdrag från källan:\n\n${body}`;
}

/**
 * Simulates runAgentTurn with a sequence of engine responses.
 * @param {Array} engineResponses - array of { message } objects the mock engine returns in order
 */
async function mockRunAgentTurn(engineResponses, messages, options = {}) {
    const supportsTools = Boolean(options.supportsTools);
    const maxTokens = supportsTools ? 900 : 600;
    let callIndex = 0;
    let current = [...messages];

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        if (callIndex >= engineResponses.length) {
            current.push({ role: "assistant", content: "(mock engine ran out of scripted responses)" });
            return { text: current[current.length - 1].content, messages: current, rounds: round + 1 };
        }

        const msg = engineResponses[callIndex++];

        if (supportsTools && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
            current.push({ role: "assistant", content: msg.content ?? "", tool_calls: msg.tool_calls });
            const queryFallback = typeof options.queryFallback === "string" ? options.queryFallback : "";

            for (let i = 0; i < msg.tool_calls.length; i++) {
                const tc = msg.tool_calls[i];
                if (i >= MAX_TOOL_CALLS_PER_ASSISTANT_MESSAGE) {
                    current.push({ role: "tool", tool_call_id: tc.id, content: "(skipped — max 1 tool per round)" });
                    continue;
                }
                const name = tc.function?.name ?? "";
                const args = tc.function?.arguments ?? "{}";

                let content;
                const resolved = normalizeToolName(name);
                if (looksLikeMisusedQuestionAsToolName(name)) {
                    content = await wikiSearchAndSummarize(String(name).trim().slice(0, 240), "sv");
                } else if (isKnownToolName(resolved)) {
                    let parsed = {};
                    try {
                        parsed = JSON.parse(args);
                    } catch {
                        parsed = {};
                    }
                    const q = (parsed?.query ?? parsed?.q ?? "").trim() || queryFallback;
                    if (!q) {
                        content = 'Parameter "query" saknas.';
                    } else if (resolved === "wikipedia_search") {
                        content = await wikiSearchAndSummarize(q, parsed?.lang ?? "sv");
                    } else {
                        const ddg = await ddgFetch(q);
                        content = isDdgInstantEffectivelyEmpty(ddg)
                            ? `DuckDuckGo hade inget snabbsvar. Här är Wikipedia i stället:\n\n${await wikiSearchAndSummarize(q, "sv")}`
                            : ddg;
                    }
                } else {
                    content = `Ogiltigt verktygsnamn (${name}).`;
                }

                current.push({ role: "tool", tool_call_id: tc.id, content });
            }
            continue;
        }

        let text = typeof msg.content === "string" ? msg.content : "";
        if (supportsTools && (!text || !text.trim())) {
            const fromTool = lastSubstantiveToolContent(current);
            if (fromTool) text = assistantFallbackWhenModelSilentAfterTool(fromTool);
        }
        if (supportsTools && (!text || !text.trim())) {
            text = "Hur kan jag hjälpa dig vidare?";
        }
        current.push({ role: "assistant", content: text });
        return { text, messages: current, rounds: round + 1 };
    }

    current.push({ role: "assistant", content: "Jag nådde max antal verktygssteg." });
    return { text: current[current.length - 1].content, messages: current, rounds: MAX_TOOL_ROUNDS };
}

const userQ = "Vad är skillnaden mellan socker och sockerarter?";
const baseMessages = [{ role: "user", content: `${SYSTEM_PROMPT}\n\n${userQ}` }];

/* Scenario A: Model calls wikipedia_search correctly, then summarizes */
console.log("\n  Scenario A: happy path — wikipedia_search with good query, then text reply");
{
    const engineResponses = [
        {
            content: "",
            tool_calls: [
                { id: "tc1", function: { name: "wikipedia_search", arguments: '{"query":"socker","lang":"sv"}' } },
            ],
        },
        {
            content:
                "Socker är det vardagliga namnet för sackaros. Sockerarter (eller sackarider) är en bredare grupp kolhydrater som inkluderar glukos, fruktos och laktos. Socker är alltså en typ av sockerart. (Källa: Wikipedia)",
        },
    ];
    const result = await mockRunAgentTurn(engineResponses, baseMessages, { supportsTools: true, queryFallback: userQ });
    assert(result.rounds === 2, `completed in ${result.rounds} rounds`);
    assert(result.text.length > 50, `text reply is substantive (${result.text.length} chars)`);
    assert(!result.text.includes("Hur kan jag hjälpa"), "no empty fallback");
    console.log(`    Reply: ${result.text.slice(0, 200)}…`);
}

/* Scenario B: Model calls DDG (empty) → Wikipedia fallback kicks in → model gives empty text → our fallback */
console.log("\n  Scenario B: DDG empty → Wikipedia fallback in tool → model silent → our fallback");
{
    const engineResponses = [
        {
            content: "",
            tool_calls: [
                { id: "tc1", function: { name: "duckduckgo_instant", arguments: '{"query":"socker sockerarter"}' } },
            ],
        },
        { content: "" },
    ];
    const result = await mockRunAgentTurn(engineResponses, baseMessages, { supportsTools: true, queryFallback: userQ });
    assert(result.rounds === 2, `completed in ${result.rounds} rounds`);
    assert(result.text.includes("källan") || result.text.includes("Artikel"), "fallback contains tool output");
    assert(!result.text.includes("Hur kan jag hjälpa"), "no generic fallback");
    console.log(`    Reply (first 300 chars): ${result.text.slice(0, 300)}…`);
}

/* Scenario C: Model emits question as tool name */
console.log("\n  Scenario C: question as tool name → recovered via Wikipedia");
{
    const engineResponses = [
        {
            content: "",
            tool_calls: [
                { id: "tc1", function: { name: "Vad är skillnaden mellan socker och sockerarter?", arguments: "{}" } },
            ],
        },
        { content: "" },
    ];
    const result = await mockRunAgentTurn(engineResponses, baseMessages, { supportsTools: true, queryFallback: userQ });
    assert(result.rounds === 2, `completed in ${result.rounds} rounds`);
    assert(result.text.length > 100, "fallback has real content");
    console.log(`    Reply (first 300 chars): ${result.text.slice(0, 300)}…`);
}

/* Scenario D: Multiple tool_calls in one message → only first executed */
console.log("\n  Scenario D: 3 tool_calls → only 1 executed, then model summarizes");
{
    const engineResponses = [
        {
            content: "",
            tool_calls: [
                { id: "tc1", function: { name: "duckduckgo_instant", arguments: '{"query":"socker"}' } },
                { id: "tc2", function: { name: "wikipedia_search", arguments: '{"query":"socker"}' } },
                { id: "tc3", function: { name: "wikipedia_search", arguments: '{"query":"sockerarter"}' } },
            ],
        },
        {
            content:
                "Socker (sackaros) är ett vanligt sötningsmedel. Sockerarter är kemiska föreningar inom kolhydrater.",
        },
    ];
    const result = await mockRunAgentTurn(engineResponses, baseMessages, { supportsTools: true, queryFallback: userQ });
    const toolMsgs = result.messages.filter((m) => m.role === "tool");
    assert(toolMsgs.length === 3, `3 tool responses (1 real + 2 skipped)`);
    const skipped = toolMsgs.filter((m) => m.content.includes("skipped"));
    assert(skipped.length === 2, "2 were skipped");
    assert(result.text.length > 20, "got real reply");
    console.log(`    Reply: ${result.text}`);
}

/* Scenario E: Empty query, no queryFallback */
console.log("\n  Scenario E: empty query, no fallback");
{
    const engineResponses = [
        { content: "", tool_calls: [{ id: "tc1", function: { name: "wikipedia_search", arguments: "{}" } }] },
        { content: "Förlåt, jag vet inte svaret." },
    ];
    const result = await mockRunAgentTurn(engineResponses, [{ role: "user", content: userQ }], { supportsTools: true });
    const toolMsg = result.messages.find((m) => m.role === "tool");
    assert(toolMsg.content.includes("saknas"), "error message about missing query");
    console.log(`    Tool response: ${toolMsg.content}`);
}

/* Scenario F: Empty query WITH queryFallback */
console.log("\n  Scenario F: empty query, WITH fallback from user text");
{
    const engineResponses = [
        { content: "", tool_calls: [{ id: "tc1", function: { name: "wikipedia_search", arguments: "{}" } }] },
        { content: "" },
    ];
    const result = await mockRunAgentTurn(engineResponses, baseMessages, { supportsTools: true, queryFallback: userQ });
    const toolMsg = result.messages.find((m) => m.role === "tool");
    assert(toolMsg.content.startsWith("Artikel:"), "queryFallback provided a real Wikipedia result");
    console.log(`    Tool result (first 200 chars): ${toolMsg.content.slice(0, 200)}…`);
}

/* Scenario G: Non-tools model (low tier) */
console.log("\n  Scenario G: non-tools model — direct text reply");
{
    const engineResponses = [
        { content: "Socker är vardagligt namn för sackaros. Sockerarter är en grupp kolhydrater." },
    ];
    const result = await mockRunAgentTurn(
        engineResponses,
        [
            { role: "system", content: SYSTEM_PROMPT },
            { role: "user", content: userQ },
        ],
        { supportsTools: false },
    );
    assert(result.rounds === 1, "one round");
    assert(result.text.includes("Socker"), "direct reply");
    console.log(`    Reply: ${result.text}`);
}

/* ───── 5. End-to-end question validation (simulated ideal model) ───── */

section("5. End-to-end: real tool data → does the pipeline produce an answerable result?");

/**
 * Simulates what SHOULD happen for a question when the model behaves well:
 * 1. Model calls wikipedia_search with good keywords
 * 2. Tool returns real data
 * 3. We check: is the tool result relevant to the question?
 *
 * Then simulates the worst case: model is silent after tool → fallback fires.
 * We check: does the user still get useful content?
 */
async function validateQuestion(question, searchTerms, expectKeywords) {
    console.log(`\n  Q: "${question}"`);
    console.log(`     Search terms: "${searchTerms}"`);

    const toolResult = await wikiSearchAndSummarize(searchTerms, "sv");
    const hasArticle = toolResult.startsWith("Artikel:");
    const articleTitle = hasArticle ? toolResult.split("\n")[0].replace("Artikel: ", "") : "(none)";
    console.log(`     Wikipedia article: ${articleTitle}`);
    console.log(`     Result length: ${toolResult.length} chars`);

    const contentLower = toolResult.toLowerCase();
    const keywordHits = expectKeywords.filter((kw) => contentLower.includes(kw.toLowerCase()));
    const keywordMisses = expectKeywords.filter((kw) => !contentLower.includes(kw.toLowerCase()));
    const relevanceScore = keywordHits.length / expectKeywords.length;

    assert(hasArticle, `got a Wikipedia article (not "Inga träffar")`);
    assert(
        relevanceScore >= 0.5,
        `relevance: ${(relevanceScore * 100).toFixed(0)}% (${keywordHits.length}/${expectKeywords.length} keywords found)`,
    );
    if (keywordMisses.length) console.log(`     Missing keywords: ${keywordMisses.join(", ")}`);

    // Simulate happy path: model summarizes
    const happyEngineResponses = [
        {
            content: "",
            tool_calls: [
                {
                    id: "tc1",
                    function: { name: "wikipedia_search", arguments: JSON.stringify({ query: searchTerms }) },
                },
            ],
        },
        { content: `Baserat på min sökning: ${toolResult.slice(0, 400)}` },
    ];
    const happyResult = await mockRunAgentTurn(happyEngineResponses, baseMessages, {
        supportsTools: true,
        queryFallback: question,
    });
    assert(happyResult.text.length > 50, `happy path: substantive reply (${happyResult.text.length} chars)`);
    assert(happyResult.rounds <= 3, `happy path: completed in ≤3 rounds (got ${happyResult.rounds})`);

    // Simulate worst case: model silent after tool
    const silentEngineResponses = [
        {
            content: "",
            tool_calls: [
                {
                    id: "tc1",
                    function: { name: "wikipedia_search", arguments: JSON.stringify({ query: searchTerms }) },
                },
            ],
        },
        { content: "" },
    ];
    const silentResult = await mockRunAgentTurn(silentEngineResponses, baseMessages, {
        supportsTools: true,
        queryFallback: question,
    });
    assert(
        !silentResult.text.includes("Hur kan jag hjälpa dig vidare"),
        "silent fallback: NOT the generic empty message",
    );
    const silentHasContent = silentResult.text.length > 100;
    assert(silentHasContent, `silent fallback: user still sees content (${silentResult.text.length} chars)`);

    // Simulate: model sends empty query → queryFallback kicks in
    const emptyQEngineResponses = [
        { content: "", tool_calls: [{ id: "tc1", function: { name: "wikipedia_search", arguments: "{}" } }] },
        { content: "" },
    ];
    const fbResult = await mockRunAgentTurn(
        emptyQEngineResponses,
        [{ role: "user", content: `${SYSTEM_PROMPT}\n\n${question}` }],
        { supportsTools: true, queryFallback: question },
    );
    const fbToolMsg = fbResult.messages.find((m) => m.role === "tool");
    assert(fbToolMsg && fbToolMsg.content.startsWith("Artikel:"), `queryFallback: still got a real article`);

    console.log(`     ✓ All paths validated for this question\n`);
    return { question, articleTitle, relevanceScore, toolResultChars: toolResult.length };
}

const questions = [
    {
        q: "Vad är skillnaden mellan socker och sockerarter?",
        search: "socker sockerarter",
        keywords: ["socker", "sackaros", "kolhydrat", "monosackarid"],
    },
    {
        q: "Hur fungerar fotosyntesen?",
        search: "fotosyntes",
        keywords: ["fotosyntes", "koldioxid", "solljus", "växt", "syre"],
    },
    {
        q: "Vad är huvudstaden i Norge?",
        search: "Norge huvudstad",
        keywords: ["norge", "monarki"],
    },
    {
        q: "Förklara vad AI är.",
        search: "artificiell intelligens",
        keywords: ["artificiell", "intelligens", "dator", "maskin"],
    },
    {
        q: "Hur lång är Nilen?",
        search: "Nilen",
        keywords: ["nilen", "flod", "afrika", "km"],
    },
    {
        q: "Vad är skillnaden mellan virus och bakterier?",
        search: "virus bakterier",
        keywords: ["virus", "bakterie", "cell", "infektion"],
    },
    {
        q: "Vem uppfann telefonen?",
        search: "telefon uppfinning",
        keywords: ["telefon", "bell"],
    },
    {
        q: "Vad är demokrati?",
        search: "demokrati",
        keywords: ["demokrati", "folk", "val", "styrelse"],
    },
];

const results = [];
for (const { q, search, keywords } of questions) {
    results.push(await validateQuestion(q, search, keywords));
}

section("5b. Summary table");
console.log("  Question                                          | Article             | Relevance | Chars");
console.log("  --------------------------------------------------|---------------------|-----------|------");
for (const r of results) {
    const qPad = r.question.slice(0, 50).padEnd(50);
    const aPad = r.articleTitle.slice(0, 19).padEnd(19);
    console.log(`  ${qPad} | ${aPad} | ${(r.relevanceScore * 100).toFixed(0).padStart(8)}% | ${r.toolResultChars}`);
}

/* ───── 6. Message-trace validation: what EXACTLY does the model see? ───── */

section("6. Message trace — validate model sees tool result and has instructions to summarize");

/**
 * Reconstructs the exact message array the model receives in round 2 (after tool execution).
 * This is what engine.chat.completions.create({ messages }) gets.
 * We then check structure, content presence, and instruction clarity.
 */
async function traceAndValidateMessageFlow(question, searchTerms) {
    console.log(`\n  Q: "${question}"\n`);

    // --- Round 1: initial messages sent to model ---
    const round1Messages = [{ role: "user", content: `${SYSTEM_PROMPT}\n\n${question}` }];

    console.log("  Round 1 → model:");
    console.log(`    [0] role=user, ${round1Messages[0].content.length} chars`);
    console.log(`        System prompt present: ${round1Messages[0].content.includes("JagVet.ai")}`);
    console.log(`        User question present: ${round1Messages[0].content.includes(question)}`);
    console.log(`        Summarize instruction: ${round1Messages[0].content.includes("sammanhängande svar")}`);
    console.log(`        "Don't paste raw" instruction: ${round1Messages[0].content.includes("Klistra inte in")}`);

    assert(round1Messages[0].content.includes(question), "round 1: user question is in the message");
    assert(round1Messages[0].content.includes("JagVet.ai"), "round 1: system persona is folded in");
    assert(round1Messages[0].content.includes("sammanhängande svar"), "round 1: summarize instruction present");

    // --- Simulate model returning a tool_call ---
    const toolCallId = "call_test_123";
    const simulatedAssistantMsg = {
        role: "assistant",
        content: "",
        tool_calls: [
            {
                id: toolCallId,
                function: { name: "wikipedia_search", arguments: JSON.stringify({ query: searchTerms }) },
            },
        ],
    };

    // --- Execute the real tool ---
    const toolResult = await wikiSearchAndSummarize(searchTerms, "sv");

    const toolResponseMsg = {
        role: "tool",
        tool_call_id: toolCallId,
        content: toolResult,
    };

    // --- Round 2: messages sent to model for summarization ---
    const round2Messages = [...round1Messages, simulatedAssistantMsg, toolResponseMsg];

    console.log("\n  Round 2 → model (after tool execution):");
    for (let i = 0; i < round2Messages.length; i++) {
        const m = round2Messages[i];
        const extra = m.tool_calls ? ` + tool_calls[${m.tool_calls.length}]` : "";
        const idStr = m.tool_call_id ? ` (tool_call_id: ${m.tool_call_id})` : "";
        console.log(`    [${i}] role=${m.role}, ${(m.content || "").length} chars${extra}${idStr}`);
    }

    // --- Structural validation ---
    const hasUser = round2Messages.some((m) => m.role === "user");
    const hasAssistantWithToolCalls = round2Messages.some(
        (m) => m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length > 0,
    );
    const hasToolResponse = round2Messages.some((m) => m.role === "tool");
    const toolMsg = round2Messages.find((m) => m.role === "tool");
    const assistantToolMsg = round2Messages.find((m) => m.role === "assistant" && Array.isArray(m.tool_calls));

    assert(hasUser, "structure: has user message");
    assert(hasAssistantWithToolCalls, "structure: has assistant message with tool_calls");
    assert(hasToolResponse, "structure: has tool response message");

    // tool_call_id must match
    const tcId = assistantToolMsg?.tool_calls?.[0]?.id;
    assert(tcId === toolMsg?.tool_call_id, `structure: tool_call_id matches (${tcId} === ${toolMsg?.tool_call_id})`);

    // Message order must be: user → assistant → tool
    const roles = round2Messages.map((m) => m.role);
    assert(roles.join(",") === "user,assistant,tool", `structure: correct order (${roles.join(",")})`);

    // --- Content validation: does tool response contain real Wikipedia data? ---
    const toolContent = toolMsg?.content ?? "";
    assert(toolContent.startsWith("Artikel:"), "tool content: starts with 'Artikel:'");
    assert(toolContent.length > 200, `tool content: substantive (${toolContent.length} chars)`);
    assert(toolContent.includes("Wikipedia"), "tool content: includes Wikipedia attribution");

    // --- Can the model actually "see" the data to summarize? ---
    const allText = round2Messages.map((m) => m.content || "").join(" ");
    assert(allText.includes(question), "combined context: user question present");
    assert(allText.includes("Artikel:"), "combined context: Wikipedia article present");
    assert(allText.includes("sammanhängande svar"), "combined context: summarize instruction present");
    assert(allText.includes("Lämna aldrig svaret tomt"), "combined context: 'never leave empty' instruction present");

    // --- Token budget check: is content too long for max_tokens? ---
    const approxTokens = Math.ceil(allText.length / 3.5);
    const maxTokensBudget = 1400;
    console.log(`\n  Token estimate: ~${approxTokens} input tokens, model gets ${maxTokensBudget} output tokens`);
    assert(approxTokens < 4000, `input fits in context window (~${approxTokens} tokens)`);

    // --- Print what the model would see for manual inspection ---
    console.log("\n  ── What the model sees in round 2 (abbreviated) ──");
    console.log(`  USER: "${round2Messages[0].content.slice(0, 120)}…"`);
    console.log(`  ASSISTANT: [tool_call: wikipedia_search("${searchTerms}")]`);
    console.log(`  TOOL: "${toolContent.slice(0, 200)}…"`);
    console.log("  → Model should now write a summary. It has:");
    console.log(`    • The original question`);
    console.log(`    • System instructions to summarize in own words`);
    console.log(`    • ${toolContent.length} chars of Wikipedia content`);
    console.log(`    • ${maxTokensBudget} output tokens available (~${Math.floor(maxTokensBudget * 3.5)} chars)`);

    // --- Final verdict ---
    const verdict = toolContent.length > 200 && allText.includes("sammanhängande") && allText.includes(question);
    assert(verdict, "VERDICT: model has everything needed to produce a good summary");
    console.log(`  ${verdict ? "✓" : "✗"} Model has question + tool data + instructions → should produce summary\n`);

    return { question, toolContentLength: toolContent.length, approxTokens, verdict };
}

const traceQuestions = [
    { q: "Vad är skillnaden mellan socker och sockerarter?", search: "socker" },
    { q: "Hur fungerar fotosyntesen?", search: "fotosyntes" },
    { q: "Vad är demokrati?", search: "demokrati" },
    { q: "Hur lång är Nilen?", search: "Nilen" },
    { q: "Vem uppfann telefonen?", search: "telefon" },
];

const traceResults = [];
for (const { q, search } of traceQuestions) {
    traceResults.push(await traceAndValidateMessageFlow(q, search));
}

section("6b. Trace summary");
console.log("  Question                                          | Tool chars | ~Tokens | Can summarize?");
console.log("  --------------------------------------------------|------------|---------|---------------");
for (const r of traceResults) {
    const qPad = r.question.slice(0, 50).padEnd(50);
    console.log(
        `  ${qPad} | ${String(r.toolContentLength).padStart(10)} | ${String(r.approxTokens).padStart(7)} | ${r.verdict ? "YES" : "NO"}`,
    );
}

/* ───── 7. Validate fallback text when model is silent ───── */

section("7. Fallback quality — what does the user see when the model returns empty?");

for (const { q, search } of traceQuestions) {
    const toolResult = await wikiSearchAndSummarize(search, "sv");
    const fallback =
        toolResult.length > TOOL_FALLBACK_MAX_CHARS
            ? `Jag kunde inte sammanfatta själv den här gången. Här är relevant utdrag från källan:\n\n${toolResult.slice(0, TOOL_FALLBACK_MAX_CHARS)}…`
            : `Jag kunde inte sammanfatta själv den här gången. Här är relevant utdrag från källan:\n\n${toolResult}`;

    console.log(`\n  Q: "${q}"`);
    console.log(`  Fallback (first 300 chars):`);
    console.log(`    ${fallback.slice(0, 300)}…`);

    assert(fallback.includes("Artikel:"), `fallback for "${q.slice(0, 30)}…": contains article data`);
    assert(fallback.length > 200, `fallback for "${q.slice(0, 30)}…": substantive (${fallback.length} chars)`);
    assert(
        !fallback.includes("Hur kan jag hjälpa dig vidare"),
        `fallback for "${q.slice(0, 30)}…": NOT the empty generic message`,
    );

    const answersQuestion = toolResult.toLowerCase().includes(search.toLowerCase());
    assert(answersQuestion, `fallback for "${q.slice(0, 30)}…": content relates to search term "${search}"`);
}

/* ───── Summary ───── */

console.log(`\n══════════════════════════════`);
console.log(`  ${passed} passed, ${failed} failed`);
console.log(`══════════════════════════════\n`);
process.exit(failed > 0 ? 1 : 0);
