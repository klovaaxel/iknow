/**
 * First-run hardware classification for JagVet.ai.
 * What: Detect WebGPU + rough RAM to pick low / medium / high.
 * Why: Large Hermes models OOM on weak devices; tiny Qwen keeps the app usable.
 */

const STORAGE_AUTO = "jagvet:tier:auto";
const STORAGE_OVERRIDE = "jagvet:tier:override";
const STORAGE_BENCHMARK_DONE = "jagvet:benchmark:done";

/** @typedef {"no-support" | "low" | "medium" | "high"} HardwareTier */

/**
 * Checks WebGPU availability without loading a model.
 * What: Gate before downloading ONNX weights from Hugging Face.
 * Why: Saves time and avoids opaque failures on unsupported browsers.
 */
export async function hasWebGpuAdapter() {
    const gpu = globalThis.navigator?.gpu;
    if (!gpu) return false;
    try {
        const adapter = await gpu.requestAdapter();
        return Boolean(adapter);
    } catch {
        return false;
    }
}

/**
 * Reads navigator.deviceMemory (Chrome) when present.
 * What: Hint for tier; undefined is common on Firefox/Safari.
 * Why: Extra signal beyond WebGPU presence.
 */
function readDeviceMemoryGb() {
    const dm = globalThis.navigator?.deviceMemory;
    return typeof dm === "number" ? dm : undefined;
}

/**
 * Maps memory hint + conservative defaults into a tier.
 * What: Pure logic for tests and reuse.
 * Why: Keeps requestAdapter async path separate from policy.
 * Note: The high tier loads ~4B ONNX; browser ONNX+zlib load peaks often OOM below ~16 GiB device RAM.
 */
export function tierFromMemoryHint(gb) {
    if (gb === undefined) return "medium";
    if (gb <= 4) return "low";
    if (gb <= 8) return "medium";
    if (gb < 16) return "medium";
    return "high";
}

/**
 * Runs the full benchmark once and returns a tier (or no-support).
 * What: Async entry used on first launch modal.
 * Why: User-facing promise we can await before loading the text-generation pipeline.
 */
export async function runHardwareBenchmark() {
    const ok = await hasWebGpuAdapter();
    if (!ok) return /** @type {const} */ ("no-support");
    const mem = readDeviceMemoryGb();
    return tierFromMemoryHint(mem);
}

/**
 * Persists automatic tier after benchmark.
 * What: localStorage write.
 * Why: Skip modal on next visits; still allow override in settings.
 */
export function saveAutoTier(tier) {
    try {
        localStorage.setItem(STORAGE_AUTO, tier);
        localStorage.setItem(STORAGE_BENCHMARK_DONE, "1");
    } catch {
        /* Intentional: private mode may throw; app still runs in-session */
        try {
            sessionStorage.setItem(STORAGE_BENCHMARK_DONE, "1");
        } catch {
            /* ignore */
        }
    }
}

/**
 * Returns stored auto tier if any.
 * What: Read path for resolved tier.
 * Why: Separates auto from manual override.
 */
export function loadAutoTier() {
    try {
        return localStorage.getItem(STORAGE_AUTO);
    } catch {
        return null;
    }
}

/**
 * Returns manual tier override: "", or low/medium/high.
 * What: Advanced settings persistence.
 * Why: Power users can force smaller models when auto is wrong.
 */
export function loadTierOverride() {
    try {
        return localStorage.getItem(STORAGE_OVERRIDE) ?? "";
    } catch {
        return "";
    }
}

/**
 * Writes manual override; empty string clears to automatic.
 * What: Settings save.
 * Why: Clearing must restore benchmark-based behaviour.
 */
export function saveTierOverride(value) {
    try {
        if (value) localStorage.setItem(STORAGE_OVERRIDE, value);
        else localStorage.removeItem(STORAGE_OVERRIDE);
    } catch {
        /* Intentional: private mode */
    }
}

/**
 * Marks first-run benchmark as done without running the GPU probe.
 * What: Persists dismiss; falls back to sessionStorage if localStorage is blocked.
 * Why: User can continue with default medium profile; avoids modal loops in strict storage modes.
 */
export function markBenchmarkSkipped() {
    try {
        localStorage.setItem(STORAGE_BENCHMARK_DONE, "1");
        return;
    } catch {
        /* Intentional: private / blocked localStorage */
    }
    try {
        sessionStorage.setItem(STORAGE_BENCHMARK_DONE, "1");
    } catch {
        /* Intentional: no session storage */
    }
}

/**
 * Whether first-run benchmark modal should show.
 * What: Combines benchmark flag and existing tier.
 * Why: Avoid nagging returning users; session fallback when localStorage read fails.
 */
export function shouldShowBenchmarkModal() {
    try {
        if (localStorage.getItem(STORAGE_BENCHMARK_DONE)) return false;
    } catch {
        /* fall through to sessionStorage */
    }
    try {
        if (sessionStorage.getItem(STORAGE_BENCHMARK_DONE)) return false;
    } catch {
        /* If both unreadable, skip modal so the app is usable */
        return false;
    }
    return true;
}

/**
 * Clears the “benchmark already completed” flag so the first-run modal can show again.
 * What: localStorage + sessionStorage (same keys as {@link markBenchmarkSkipped}).
 * Why: Advanced settings can offer “re-run measurement” without DevTools.
 */
export function clearBenchmarkCompletionFlag() {
    try {
        localStorage.removeItem(STORAGE_BENCHMARK_DONE);
    } catch {
        /* Intentional: private / blocked */
    }
    try {
        sessionStorage.removeItem(STORAGE_BENCHMARK_DONE);
    } catch {
        /* ignore */
    }
}
