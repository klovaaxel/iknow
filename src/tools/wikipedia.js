/**
 * Wikipedia MediaWiki API (read-only, no key).
 * What: Search titles and fetch extract text for tools.
 * Why: CORS allows origin=* style queries; good factual grounding in Swedish.
 */

const DEFAULT_LANG = "sv";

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

/**
 * Strips Swedish stopwords and question marks to extract content keywords.
 * Used as fallback when the model sends the raw user question instead of focused search terms.
 */
function extractKeywords(sentence) {
    return sentence
        .toLowerCase()
        .replace(/[?!.,;:"'()]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length > 1 && !SWEDISH_STOPWORDS.has(w))
        .slice(0, 6)
        .join(" ");
}

/**
 * Builds API URL for the given wiki language subdomain.
 * What: Single place for host naming.
 * Why: Switching en/sv without duplicating paths.
 */
function apiBase(lang) {
    const l = (lang || DEFAULT_LANG).toLowerCase();
    return `https://${l}.wikipedia.org/w/api.php`;
}

/**
 * Searches article titles matching a query.
 * What: First step before full article fetch.
 * Why: Disambiguation and spelling tolerance.
 */
export async function wikipediaSearchTitles(query, lang = DEFAULT_LANG, limit = 8) {
    const q = String(query || "").trim();
    if (!q) return [];
    const params = new URLSearchParams({
        action: "query",
        list: "search",
        srsearch: q,
        srlimit: String(limit),
        format: "json",
        origin: "*",
    });
    const res = await fetch(`${apiBase(lang)}?${params}`);
    if (!res.ok) throw new Error("Wikipedia-sök misslyckades.");
    const data = await res.json();
    const hits = data?.query?.search;
    if (!Array.isArray(hits)) return [];
    return hits.map((h) => h.title).filter(Boolean);
}

/**
 * Fetches plain-text extract for a known title.
 * What: Compact context for the model.
 * Why: Full wikitext is noisy; extracts are licence-friendly summaries.
 */
const MAX_EXTRACT_CHARS = 3000;

export async function wikipediaGetExtract(title, lang = DEFAULT_LANG) {
    const t = String(title || "").trim();
    if (!t) return "";
    const params = new URLSearchParams({
        action: "query",
        prop: "extracts",
        explaintext: "1",
        exchars: String(MAX_EXTRACT_CHARS),
        titles: t,
        format: "json",
        origin: "*",
    });
    const res = await fetch(`${apiBase(lang)}?${params}`);
    if (!res.ok) throw new Error("Kunde inte hämta Wikipedia-artikel.");
    const data = await res.json();
    const pages = data?.query?.pages;
    if (!pages) return "";
    const first = Object.values(pages)[0];
    return first?.extract ? String(first.extract) : "";
}

/**
 * Combined search + first hit extract as one tool result string.
 * What: Convenience for agents that pass a single query string.
 * Why: One round-trip when the model does not pick a title explicitly.
 */
/**
 * Among search results, prefer a title that closely matches one of the query keywords.
 * Falls back to the first result if no match.
 */
function pickBestTitle(titles, query) {
    if (titles.length <= 1) return titles[0] ?? "";
    const words = query
        .toLowerCase()
        .replace(/[?!.,;:"'()]/g, " ")
        .split(/\s+/)
        .filter(Boolean);
    for (const title of titles) {
        const tl = title.toLowerCase();
        if (words.some((w) => tl === w || tl.startsWith(w) || w.startsWith(tl))) {
            return title;
        }
    }
    return titles[0];
}

export async function wikipediaSearchAndSummarize(query, lang = DEFAULT_LANG) {
    let q = String(query || "").trim();
    const looksLikeSentence = q.length > 30 || /[?!]/.test(q) || q.split(/\s+/).length > 5;
    if (looksLikeSentence) {
        const kw = extractKeywords(q);
        if (kw) q = kw;
    }
    const titles = await wikipediaSearchTitles(q, lang, 8);
    if (!titles.length) return `Inga Wikipedia-träffar för "${q}".`;
    const best = pickBestTitle(titles, q);
    const body = await wikipediaGetExtract(best, lang);
    if (!body) return `Hittade titeln "${best}" men ingen textutdrag.`;
    const attrib = "Källa: Wikipedia (" + lang + ".wikipedia.org), licens CC BY-SA.";
    return `Artikel: ${best}\n\n${body}\n\n${attrib}`;
}
