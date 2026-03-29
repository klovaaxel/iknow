/**
 * Transformers.js v4 (preview) engine: WebGPU text-generation pipeline.
 * What: Loads Qwen3 ONNX models from Hugging Face.
 * Why: Replaces WebLLM with @huggingface/transformers native chat templates and tools.
 *
 * Browser note: `transformers.web.js` imports `onnxruntime-web/webgpu` and `onnxruntime-common` as bare specifiers.
 * `index.html` must define an import map with URLs matching this package's `dependencies` on npm
 * Use the same **release** line for both (e.g. 1.24.3). Bump those entries when changing {@link TRANSFORMERS_JS_VERSION}.
 *
 * Safari: Transformers.js points `wasm.wasmPaths` at `ort-wasm-simd-threaded.{mjs,wasm}` (no asyncify). The WebGPU
 * bundle expects the **asyncify** WASM where `webgpuInit` exists on the module — otherwise: `webgpuInit is not a function`.
 */

/** Pin to `index.html` import map `onnxruntime-web@` version (fallback if ORT env has no `versions.web`). */
const ORT_WEB_IMPORT_MAP_VERSION = "1.24.3";

/** Pinned build; bump with care (ONNX runtime + model repos track this). */
export const TRANSFORMERS_JS_VERSION = "4.0.0-next.10";

export const TRANSFORMERS_ESM_URL = `https://cdn.jsdelivr.net/npm/@huggingface/transformers@${TRANSFORMERS_JS_VERSION}/dist/transformers.web.js`;

/** @type {Promise<typeof import("@huggingface/transformers")> | undefined} */
let transformersModulePromise;

/**
 * Lazy ESM singleton so all modules share one copy of the heavy bundle.
 * @returns {Promise<typeof import("@huggingface/transformers")>}
 */
export function getTransformers() {
    transformersModulePromise ??= import(/* @vite-ignore */ TRANSFORMERS_ESM_URL);
    return transformersModulePromise;
}

/**
 * ONNX Runtime Web still uses WASM to parse/load graphs; multi-threaded WASM can spike RAM enough to OOM.
 * @param {any} transformers Loaded `@huggingface/transformers` module namespace.
 */
function applyOnnxBrowserMemoryTuning(transformers) {
    const onnx = /** @type {{ wasm?: { numThreads?: number } } | undefined} */ (transformers.env?.backends?.onnx);
    if (onnx?.wasm) {
        onnx.wasm.numThreads = 1;
    }
}

/**
 * @returns {boolean} True when the same UA heuristic as Transformers.js `IS_SAFARI` (desktop WebKit, not Chrome-on-iOS).
 */
function isTransformersSafariDetection() {
    if (typeof navigator === "undefined") return false;
    const ua = navigator.userAgent;
    const vendor = navigator.vendor || "";
    const isAppleVendor = vendor.includes("Apple");
    const notOtherBrowser =
        !/CriOS|FxiOS|EdgiOS|OPiOS|mercury|brave/i.test(ua) && !ua.includes("Chrome") && !ua.includes("Android");
    return isAppleVendor && notOtherBrowser;
}

/**
 * Re-point ORT Web at asyncify WASM on Safari so WebGPU init matches `ort.webgpu.bundle` (see module doc).
 * @param {any} transformers Loaded `@huggingface/transformers` module namespace.
 */
function applySafariWebGpuWasmPaths(transformers) {
    if (!isTransformersSafariDetection()) return;
    const onnx = /** @type {{ versions?: { web?: string }; wasm?: { wasmPaths?: unknown } } | undefined} */ (
        transformers.env?.backends?.onnx
    );
    const version = onnx?.versions?.web ?? ORT_WEB_IMPORT_MAP_VERSION;
    const wasm = onnx?.wasm;
    if (!wasm || typeof wasm !== "object") return;

    const prefix = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${version}/dist/`;
    wasm.wasmPaths = {
        mjs: `${prefix}ort-wasm-simd-threaded.asyncify.mjs`,
        wasm: `${prefix}ort-wasm-simd-threaded.asyncify.wasm`,
    };
}

/**
 * Heuristic for load failures inside ort wasm-core (std::bad_alloc, ORT error 6).
 * @param {unknown} e
 */
export function isLikelyOnnxLoadOomError(e) {
    const msg = e instanceof Error ? e.message : String(e);
    return /bad_alloc|ERROR_CODE:\s*6|allocation failed|allocate a buffer|Array buffer allocation failed/i.test(msg);
}

/**
 * Creates a text-generation pipeline for the given Hugging Face model id.
 * What: `pipeline("text-generation", modelId, { device: "webgpu", dtype, progress_callback })`.
 * Why: Matches official Qwen3 ONNX examples in Transformers.js v4.
 * @param {string} modelId Hub id (e.g. onnx-community/Qwen3-4B-ONNX).
 * @param {(data: { progress?: number, loaded?: number, total?: number, status?: string, file?: string }) => void} [initProgressCallback]
 */
export async function createEngine(modelId, initProgressCallback) {
    const transformers = await getTransformers();
    applyOnnxBrowserMemoryTuning(transformers);
    applySafariWebGpuWasmPaths(transformers);
    const { pipeline } = transformers;
    return pipeline("text-generation", modelId, {
        dtype: "q4f16",
        device: "webgpu",
        progress_callback: initProgressCallback,
    });
}

/**
 * Unloads weights and loads a new model id.
 * What: await dispose() then createEngine.
 * Why: Tier changes must not leak WebGPU sessions.
 */
export async function reloadEngineModel(engine, modelId, initProgressCallback) {
    await engine.dispose();
    return createEngine(modelId, initProgressCallback);
}
