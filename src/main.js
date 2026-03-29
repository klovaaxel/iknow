/**
 * Application entry: wires UI, benchmark, IndexedDB chats, and Transformers.js.
 * What: Binds DOM events and owns high-level state (active thread, engine).
 * Why: Keeps HTML free of logic and matches the plan's single bootstrap file.
 */

import { runAgentTurn } from "./agent/chatLoop.js";
import {
    clearBenchmarkCompletionFlag,
    hasWebGpuAdapter,
    loadAutoTier,
    loadTierOverride,
    markBenchmarkSkipped,
    runHardwareBenchmark,
    saveAutoTier,
    saveTierOverride,
    shouldShowBenchmarkModal,
} from "./benchmark/hardwareTier.js";
import {
    createEmptyThread,
    deleteThread,
    getThread,
    listThreads,
    putThread,
    titleFromFirstMessage,
} from "./chats/store.js";
import { sv } from "./i18n/sv.js";
import { runComposerAutocomplete } from "./llm/composerAutocomplete.js";
import { createEngine, isLikelyOnnxLoadOomError, reloadEngineModel } from "./llm/engine.js";
import { modelEnableThinking, modelSupportsTools } from "./llm/models.js";
import { getModelIdForTier, getResolvedTier } from "./settings/advanced.js";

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

/** Legacy: persona was folded into user content for older WebLLM threads. Stripped on load/persist; do not add for new sends. */
const PERSONA_FOLD_PREFIX = `${SYSTEM_PROMPT}\n\n`;

/**
 * Removes persona text accidentally persisted into user message content (tools mode).
 * @param {string} content
 */
function stripFoldedPersonaFromUserContent(content) {
    let s = typeof content === "string" ? content : "";
    while (s.startsWith(PERSONA_FOLD_PREFIX)) {
        s = s.slice(PERSONA_FOLD_PREFIX.length);
    }
    return s;
}

/**
 * @param {import("./chats/store.js").ChatThread["messages"]} messages
 */
function stripFoldedPersonaFromMessages(messages) {
    return messages.map((m) =>
        m.role === "user" ? { ...m, content: stripFoldedPersonaFromUserContent(m.content) } : m,
    );
}

/** Max non-system messages sent to the model (tail of thread); avoids huge slow requests. */
const MAX_CONTEXT_MESSAGES = 72;

const CHAT_LIST_REFRESH_MS = 80;
const AUTOCOMPLETE_DEBOUNCE_MS = 520;

/** @type {unknown} */
let engine = null;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let autocompleteDebounceTimer;
let autocompleteRequestSerial = 0;
let pendingCompletionText = "";
let activeThreadId = null;
/** @type {import("./chats/store.js").ChatThread | null} */
let activeThread = null;

const el = {
    brandTitle: /** @type {HTMLElement} */ (document.getElementById("brand-title")),
    brandTagline: /** @type {HTMLElement} */ (document.getElementById("brand-tagline")),
    privacySidebar: /** @type {HTMLElement} */ (document.getElementById("privacy-sidebar")),
    chatList: /** @type {HTMLUListElement} */ (document.getElementById("chat-list")),
    messages: /** @type {HTMLDivElement} */ (document.getElementById("messages")),
    input: /** @type {HTMLTextAreaElement} */ (document.getElementById("message-input")),
    btnSend: /** @type {HTMLButtonElement} */ (document.getElementById("btn-send")),
    btnNewChat: /** @type {HTMLButtonElement} */ (document.getElementById("btn-new-chat")),
    btnSettings: /** @type {HTMLButtonElement} */ (document.getElementById("btn-settings")),
    statusPill: /** @type {HTMLSpanElement} */ (document.getElementById("status-pill")),
    composerMirrorPre: /** @type {HTMLPreElement} */ (document.getElementById("composer-mirror-pre")),
    composerMirrorTyped: /** @type {HTMLElement} */ (document.getElementById("composer-mirror-typed")),
    composerMirrorGhost: /** @type {HTMLElement} */ (document.getElementById("composer-mirror-ghost")),
    composerInlineHint: /** @type {HTMLElement} */ (document.getElementById("composer-inline-hint")),
    modalBenchmark: /** @type {HTMLDivElement} */ (document.getElementById("modal-benchmark")),
    modalNoGpu: /** @type {HTMLDivElement} */ (document.getElementById("modal-no-gpu")),
    modalSettings: /** @type {HTMLDivElement} */ (document.getElementById("modal-settings")),
    btnBenchmarkRun: /** @type {HTMLButtonElement} */ (document.getElementById("btn-benchmark-run")),
    btnBenchmarkSkip: /** @type {HTMLButtonElement} */ (document.getElementById("btn-benchmark-skip")),
    btnNogpuClose: /** @type {HTMLButtonElement} */ (document.getElementById("btn-nogpu-close")),
    tierOverride: /** @type {HTMLSelectElement} */ (document.getElementById("tier-override")),
    settingsProfileLabel: /** @type {HTMLLabelElement} */ (document.getElementById("settings-profile-label")),
    settingsAdvanced: /** @type {HTMLDetailsElement} */ (document.getElementById("settings-advanced")),
    settingsAdvancedSummary: /** @type {HTMLElement} */ (document.getElementById("settings-advanced-summary")),
    settingsTierStatus: /** @type {HTMLElement} */ (document.getElementById("settings-tier-status")),
    btnRerunBenchmark: /** @type {HTMLButtonElement} */ (document.getElementById("btn-rerun-benchmark")),
    settingsRerunHint: /** @type {HTMLElement} */ (document.getElementById("settings-rerun-hint")),
    btnSettingsSave: /** @type {HTMLButtonElement} */ (document.getElementById("btn-settings-save")),
    btnSettingsClose: /** @type {HTMLButtonElement} */ (document.getElementById("btn-settings-close")),
    settingsTierHint: /** @type {HTMLElement} */ (document.getElementById("settings-tier-hint")),
    sidebar: /** @type {HTMLElement} */ (document.getElementById("sidebar")),
    btnToggleSidebar: /** @type {HTMLButtonElement} */ (document.getElementById("btn-toggle-sidebar")),
    mainChat: /** @type {HTMLElement} */ (document.getElementById("main-chat")),
    skipLink: /** @type {HTMLAnchorElement} */ (document.getElementById("skip-link")),
    appShell: /** @type {HTMLElement} */ (document.getElementById("app-shell")),
    composer: /** @type {HTMLElement} */ (document.getElementById("composer")),
    benchmarkProgress: /** @type {HTMLParagraphElement} */ (document.getElementById("benchmark-progress")),
};

/** @type {(Element | null)[]} */
const modalFocusStack = [];

/** @type {ReturnType<typeof setTimeout> | undefined} */
let chatListRefreshTimer;

/**
 * Shows a modal backdrop and moves focus into it.
 * What: Accessible open pattern with restore on hide.
 * Why: Keyboard and screen-reader users need a sane focus order.
 */
function showModal(backdrop, focusTarget) {
    /** Topmost-first: matches paint order (later siblings in index.html). */
    const topDown = [el.modalSettings, el.modalNoGpu, el.modalBenchmark];
    for (const b of topDown) {
        if (b !== backdrop && !b.hidden) hideModal(b);
    }

    if (!backdrop.hidden) {
        syncShellInertWithModals();
        requestAnimationFrame(() => {
            const elFocus =
                focusTarget ?? backdrop.querySelector(".modal button, .modal select, .modal input, .modal textarea");
            elFocus?.focus();
        });
        return;
    }
    modalFocusStack.push(document.activeElement);
    backdrop.hidden = false;
    syncShellInertWithModals();
    requestAnimationFrame(() => {
        const elFocus =
            focusTarget ?? backdrop.querySelector(".modal button, .modal select, .modal input, .modal textarea");
        elFocus?.focus();
    });
}

/**
 * Hides a modal and restores focus to the element that opened it.
 * What: Pairs with showModal stack discipline.
 * Why: Avoid leaving focus inside a hidden subtree.
 */
function hideModal(backdrop) {
    if (backdrop.hidden) return;
    backdrop.hidden = true;
    const prev = modalFocusStack.pop();
    if (prev && "focus" in prev && typeof prev.focus === "function") {
        prev.focus();
    }
    syncShellInertWithModals();
}

/** Disables interaction with #app-shell while any modal is open (modals live outside the shell). */
function syncShellInertWithModals() {
    if (!("inert" in el.appShell)) return;
    const anyOpen = !el.modalBenchmark.hidden || !el.modalNoGpu.hidden || !el.modalSettings.hidden;
    el.appShell.inert = anyOpen;
}

function trapTabWithinModal(backdrop, e) {
    const modal = backdrop.querySelector(".modal");
    if (!modal) return;
    const sel =
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const focusables = [...modal.querySelectorAll(sel)].filter((node) => node instanceof HTMLElement && !node.hidden);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (!focusables.includes(active)) {
        e.preventDefault();
        first.focus();
        return;
    }
    if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
    } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
    }
}

function scheduleChatListRefresh() {
    clearTimeout(chatListRefreshTimer);
    chatListRefreshTimer = setTimeout(() => {
        chatListRefreshTimer = undefined;
        void refreshChatList();
    }, CHAT_LIST_REFRESH_MS);
}

async function flushChatListRefresh() {
    clearTimeout(chatListRefreshTimer);
    chatListRefreshTimer = undefined;
    await refreshChatList();
}

/**
 * Applies static Swedish strings to the DOM once.
 * What: i18n bootstrap without a framework.
 * Why: Plan asked for central copy and short sentences.
 */
function applyI18n() {
    document.title = sv.brandName;
    el.skipLink.textContent = sv.skipToChat;
    el.composerInlineHint.textContent = sv.composerInlineHint;
    el.brandTitle.textContent = sv.brandName;
    el.brandTagline.textContent = sv.tagline;
    el.privacySidebar.textContent = sv.privacyShort;
    el.btnNewChat.textContent = sv.newChat;
    el.btnSettings.textContent = sv.settings;
    el.btnSend.textContent = sv.send;
    el.input.placeholder = sv.composerPlaceholder;

    document.getElementById("benchmark-heading").textContent = sv.benchmarkTitle;
    document.getElementById("benchmark-body").textContent = sv.benchmarkBody;
    el.btnBenchmarkRun.textContent = sv.benchmarkRun;
    el.btnBenchmarkSkip.textContent = sv.benchmarkSkip;

    document.getElementById("nogpu-heading").textContent = sv.noWebGpuTitle;
    document.getElementById("nogpu-body").textContent = sv.noWebGpuBody;
    el.btnNogpuClose.textContent = sv.close;

    document.getElementById("settings-heading").textContent = sv.settingsTitle;
    el.settingsProfileLabel.textContent = sv.settingsProfileLabel;
    el.settingsAdvancedSummary.textContent = sv.settingsAdvancedSummary;
    el.btnRerunBenchmark.textContent = sv.settingsRerunBenchmark;
    el.settingsRerunHint.textContent = sv.settingsRerunBenchmarkHint;
    el.settingsTierHint.textContent = sv.tierOverrideHint;
    el.btnSettingsSave.textContent = sv.save;
    el.btnSettingsClose.textContent = sv.close;

    const sel = el.tierOverride;
    sel.options[0].textContent = sv.tierAuto;
    sel.options[1].textContent = sv.tierLow;
    sel.options[2].textContent = sv.tierMedium;
    sel.options[3].textContent = sv.tierHigh;

    el.btnToggleSidebar.textContent = sv.mobileOpenChats;
}

/**
 * Updates the status chip text and style class.
 * What: Visual feedback for model load and errors.
 * Why: Non-technical users need plain language, not stack traces.
 * @param {string} variant "" | "ready" | "error" | "loading"
 */
function setStatus(text, variant = "") {
    el.statusPill.textContent = text;
    el.statusPill.classList.remove("is-ready", "is-error", "is-loading");
    if (variant === "ready") el.statusPill.classList.add("is-ready");
    if (variant === "error") el.statusPill.classList.add("is-error");
    if (variant === "loading") el.statusPill.classList.add("is-loading");
    const busy = variant === "loading";
    el.appShell.setAttribute("aria-busy", busy ? "true" : "false");
}

function reportEngineLoadProgress(p) {
    if (!p || typeof p !== "object") return;
    let frac = typeof p.progress === "number" ? p.progress : undefined;
    if (frac === undefined && typeof p.loaded === "number" && typeof p.total === "number" && p.total > 0) {
        frac = p.loaded / p.total;
    }
    const f = frac ?? 0;
    const pct = Math.round(f <= 1 ? f * 100 : Math.min(100, f));
    setStatus(`${sv.loadingModel} ${pct}%`, "loading");
}

function handleModalKeydown(e) {
    if (e.key === "Escape") {
        /** Same order as visual stacking (settings above no-gpu above benchmark). */
        if (!el.modalSettings.hidden) {
            closeSettings();
            e.preventDefault();
            return;
        }
        if (!el.modalNoGpu.hidden) {
            hideModal(el.modalNoGpu);
            e.preventDefault();
            return;
        }
        if (!el.modalBenchmark.hidden) {
            void onBenchmarkSkip();
            e.preventDefault();
        }
        return;
    }
    if (e.key !== "Tab") return;
    const stacked = [el.modalBenchmark, el.modalNoGpu, el.modalSettings];
    const openBackdrop = [...stacked].reverse().find((b) => !b.hidden);
    if (!openBackdrop) return;
    trapTabWithinModal(openBackdrop, e);
}

/**
 * Tail of the thread for model context: non-system roles only, capped length, tool-safe start.
 * What: Strips any stored `system` rows and legacy folded persona from user text.
 * Why: The app always injects {@link SYSTEM_PROMPT} in {@link messagesForApi}; persisted threads are user/assistant/tool only.
 */
function trimMessagesForContext(messages) {
    let base = stripFoldedPersonaFromMessages(messages.filter((m) => m.role !== "system"));
    if (base.length <= MAX_CONTEXT_MESSAGES) return base;
    base = base.slice(-MAX_CONTEXT_MESSAGES);
    while (base.length && base[0].role === "tool") {
        base.shift();
    }
    return base;
}

/**
 * @param {import("./chats/store.js").ChatThread} thread
 */
function messagesForApi(thread) {
    const base = trimMessagesForContext(thread.messages);
    return [{ role: "system", content: SYSTEM_PROMPT }, ...base];
}

/** Scrolls the chat column (not #messages — that node is not overflow-scrolled). */
function scrollChatToBottom() {
    const sc = el.mainChat;
    sc.scrollTop = sc.scrollHeight;
}

function syncComposerMirrorScroll() {
    const ta = el.input;
    const pre = el.composerMirrorPre;
    pre.style.transform = `translate(${-ta.scrollLeft}px, ${-ta.scrollTop}px)`;
}

function updateComposerMirrorText() {
    el.composerMirrorTyped.textContent = el.input.value;
    syncComposerMirrorScroll();
}

/**
 * Recent user/assistant lines so completion matches thread tone (not sent to agent tools).
 * @returns {string[]}
 */
function buildComposerThreadContextLines() {
    if (!activeThread) return [];
    /** @type {string[]} */
    const out = [];
    const msgs = activeThread.messages.filter((m) => m.role === "user" || m.role === "assistant");
    const tail = msgs.slice(-4);
    for (const m of tail) {
        let raw = typeof m.content === "string" ? m.content.trim() : "";
        if (m.role === "user") raw = stripFoldedPersonaFromUserContent(raw);
        if (!raw) continue;
        const label = m.role === "user" ? "Användare" : "Assistent";
        const clip = raw.length > 200 ? `${raw.slice(0, 197)}…` : raw;
        out.push(`${label}: ${clip}`);
    }
    return out;
}

function hideComposerCompletion() {
    pendingCompletionText = "";
    el.composerMirrorGhost.textContent = "";
}

function showComposerCompletion(text) {
    pendingCompletionText = text;
    el.composerMirrorGhost.textContent = text;
    syncComposerMirrorScroll();
}

async function runComposerAutocompleteTick() {
    const serial = ++autocompleteRequestSerial;
    const draft = el.input.value;
    const trimmed = draft.trim();
    if (trimmed.length < 6 || el.composer.classList.contains("is-waiting") || el.input.disabled || !engine) {
        return;
    }

    try {
        const suggestion = await runComposerAutocomplete(
            /** @type {Record<string, unknown>} */ (engine),
            draft,
            buildComposerThreadContextLines(),
        );
        if (serial !== autocompleteRequestSerial || el.input.value !== draft) return;
        if (!suggestion.trim()) {
            hideComposerCompletion();
            return;
        }
        showComposerCompletion(suggestion);
    } catch {
        if (serial === autocompleteRequestSerial) hideComposerCompletion();
    }
}

/**
 * Renders message bubbles into the main column.
 * What: DOM sync from thread.messages.
 * Why: Keeps UI declarative from stored state.
 */
function renderMessages() {
    el.messages.replaceChildren();
    if (!activeThread) return;
    for (const m of activeThread.messages) {
        if (m.role === "system") continue;
        if (m.role === "tool") continue;
        const assistantToolOnly =
            m.role === "assistant" &&
            Array.isArray(m.tool_calls) &&
            m.tool_calls.length > 0 &&
            !(typeof m.content === "string" && m.content.trim());
        if (assistantToolOnly) continue;
        const wrap = document.createElement("article");
        const msgVariant = m.role === "user" ? "user" : "assistant";
        wrap.className = `msg msg-${msgVariant}`;
        const role = document.createElement("div");
        role.className = "msg-role";
        role.textContent = m.role === "user" ? "Du" : "JagVet.ai";
        const body = document.createElement("div");
        body.className = "msg-body";
        let raw = typeof m.content === "string" ? m.content : "";
        if (m.role === "user") {
            raw = stripFoldedPersonaFromUserContent(raw);
        }
        body.textContent = raw;
        wrap.append(role, body);
        el.messages.append(wrap);
    }
    scrollChatToBottom();
}

/**
 * Refreshes the sidebar thread list and highlights the active id.
 * What: Lists persisted chats.
 * Why: Multi-chat requirement from product plan.
 */
async function refreshChatList() {
    const threads = await listThreads();
    el.chatList.replaceChildren();
    for (const t of threads) {
        const li = document.createElement("li");
        const row = document.createElement("div");
        row.className = "chat-list-row";

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "chat-list-item";
        if (t.id === activeThreadId) btn.classList.add("is-active");
        btn.textContent = t.title;
        btn.addEventListener("click", () => selectThread(t.id));

        const del = document.createElement("button");
        del.type = "button";
        del.className = "btn btn-ghost chat-list-delete";
        del.setAttribute("aria-label", sv.deleteChat);
        del.textContent = "×";
        del.addEventListener("click", async (e) => {
            e.stopPropagation();
            await deleteThread(t.id);
            if (activeThreadId === t.id) await startNewChat();
            else await flushChatListRefresh();
        });

        row.append(btn, del);
        li.append(row);
        el.chatList.append(li);
    }
}

/**
 * Selects a thread from storage and paints UI.
 * What: Loads messages for continued conversation.
 * Why: Engine history is client-side only via our message array.
 */
async function selectThread(id) {
    const t = await getThread(id);
    if (!t) return;
    activeThreadId = id;
    activeThread = t;
    renderMessages();
    await flushChatListRefresh();
    el.input.focus();
}

/**
 * Creates a fresh thread and selects it.
 * What: "Ny chatt" handler.
 * Why: Resets context without clearing other saved threads.
 */
async function startNewChat() {
    const t = createEmptyThread();
    await putThread(t);
    await selectThread(t.id);
}

/**
 * Persists the active thread after mutation.
 * What: Writes IndexedDB snapshot.
 * Why: Survive refresh; cheap for v1 message counts.
 */
async function persistActiveThread() {
    if (!activeThread) return;
    activeThread.messages = stripFoldedPersonaFromMessages(activeThread.messages);
    activeThread.updatedAt = Date.now();
    await putThread(activeThread);
    scheduleChatListRefresh();
}

/**
 * Appends a live assistant bubble that updates as tokens stream in.
 * What: Returns an update function; the bubble starts empty with a blinking cursor.
 * Why: Gives real-time feedback instead of a static "writing..." placeholder.
 */
function appendStreamingBubble() {
    const wrap = document.createElement("article");
    wrap.className = "msg msg-assistant msg-streaming";
    wrap.setAttribute("role", "status");
    const role = document.createElement("div");
    role.className = "msg-role";
    role.textContent = "JagVet.ai";
    const body = document.createElement("div");
    body.className = "msg-body";
    body.textContent = sv.assistantWriting;
    wrap.append(role, body);
    el.messages.append(wrap);
    scrollChatToBottom();

    let firstToken = true;
    return (/** @type {string} */ text) => {
        if (firstToken) {
            firstToken = false;
            wrap.classList.remove("msg-streaming");
        }
        body.textContent = text;
        scrollChatToBottom();
    };
}

/**
 * Loads or reloads the ONNX Qwen3 pipeline for the resolved tier.
 * What: createEngine + status updates.
 * Why: Tier changes from settings call this again.
 */
async function bootEngine() {
    const tier = getResolvedTier();
    const modelId = getModelIdForTier(tier);
    if (!modelId) {
        setStatus(sv.tierNoSupport, "error");
        el.btnSend.disabled = true;
        return;
    }

    setStatus(sv.loadingModel, "loading");
    el.btnSend.disabled = true;

    try {
        if (engine) {
            engine = await reloadEngineModel(engine, modelId, reportEngineLoadProgress);
        } else {
            engine = await createEngine(modelId, reportEngineLoadProgress);
        }
        setStatus(`${sv.modelReady} ${sv.tierLabel}: ${tier}`, "ready");
        el.btnSend.disabled = false;
    } catch (e) {
        console.error(e);
        engine = null;
        setStatus(isLikelyOnnxLoadOomError(e) ? sv.modelLoadOutOfMemory : sv.errorGeneric, "error");
        el.btnSend.disabled = true;
    }
}

/**
 * Sends the user message through the agent and persists results.
 * What: Main chat action.
 * Why: Glues engine, agent loop, and IndexedDB.
 */
async function onSend() {
    const text = el.input.value.trim();
    if (!text || !engine || !activeThread) return;

    clearTimeout(autocompleteDebounceTimer);
    autocompleteDebounceTimer = undefined;
    hideComposerCompletion();

    el.input.value = "";
    updateComposerMirrorText();
    el.btnSend.disabled = true;
    el.composer.classList.add("is-waiting");
    el.input.disabled = true;

    try {
        if (activeThread.messages.filter((m) => m.role === "user").length === 0) {
            activeThread.title = titleFromFirstMessage(text);
        }

        activeThread.messages.push({ role: "user", content: text });
        await persistActiveThread();
        renderMessages();

        const tier = getResolvedTier();
        const modelId = getModelIdForTier(tier);
        const supportsTools = modelId ? modelSupportsTools(modelId) : false;

        setStatus(sv.thinking, "loading");
        const updateBubble = appendStreamingBubble();
        try {
            const { text: reply, messages } = await runAgentTurn(
                /** @type {Record<string, unknown>} */ (engine),
                messagesForApi(activeThread),
                {
                    supportsTools,
                    enableThinking: modelId ? modelEnableThinking(modelId) : false,
                    queryFallback: text,
                    onToken: updateBubble,
                },
            );
            activeThread.messages = stripFoldedPersonaFromMessages(
                /** @type {import("./chats/store.js").ChatMessage[]} */ (messages.filter((m) => m.role !== "system")),
            );
            await persistActiveThread();
            renderMessages();
            setStatus(`${sv.modelReady} ${sv.tierLabel}: ${tier}`, "ready");
        } catch (e) {
            console.error(e);
            activeThread.messages.push({
                role: "assistant",
                content: sv.errorGeneric,
            });
            await persistActiveThread();
            renderMessages();
            setStatus(sv.errorGeneric, "error");
        }
    } catch (e) {
        console.error(e);
        setStatus(sv.errorGeneric, "error");
    } finally {
        el.composer.classList.remove("is-waiting");
        el.input.disabled = false;
        el.btnSend.disabled = !engine;
    }
}

/**
 * @param {string} tier
 */
function tierLabelSv(tier) {
    switch (tier) {
        case "low":
            return sv.tierLow;
        case "medium":
            return sv.tierMedium;
        case "high":
            return sv.tierHigh;
        case "no-support":
            return sv.tierNoSupport;
        default:
            return "—";
    }
}

function updateSettingsTierStatus() {
    const resolved = getResolvedTier();
    const auto = loadAutoTier();
    const override = loadTierOverride();
    const autoPart =
        auto === null || auto === "" ? sv.tierStatusNotMeasured : tierLabelSv(/** @type {string} */ (auto));
    const overridePart = override ? tierLabelSv(override) : sv.tierStatusNoOverride;
    const effectivePart = tierLabelSv(resolved);
    el.settingsTierStatus.textContent = `${sv.settingsStatusEffective}${effectivePart}\n${sv.settingsStatusAuto}${autoPart}\n${sv.settingsStatusOverride}${overridePart}`;
}

/**
 * Opens settings modal with current override selection.
 * What: Prefills select from localStorage.
 * Why: User sees effective manual tier.
 */
function openSettings() {
    el.tierOverride.value = loadTierOverride();
    el.settingsAdvanced.open = false;
    updateSettingsTierStatus();
    showModal(el.modalSettings, el.tierOverride);
}

function onRerunBenchmarkFromSettings() {
    clearBenchmarkCompletionFlag();
    closeSettings();
    el.btnSend.disabled = true;
    showModal(el.modalBenchmark, el.btnBenchmarkRun);
}

function closeSettings() {
    hideModal(el.modalSettings);
}

/**
 * Saves advanced tier override and reloads model if needed.
 * What: Settings primary action.
 * Why: Manual profile must affect which Qwen checkpoint loads immediately.
 */
async function saveSettings() {
    saveTierOverride(el.tierOverride.value);
    closeSettings();
    await bootEngine();
}

/**
 * First-time benchmark flow entry.
 * What: Modal button runs GPU check and stores tier.
 * Why: Plan asked for first-run classification.
 */
async function onBenchmarkRun() {
    el.btnBenchmarkRun.disabled = true;
    el.btnBenchmarkSkip.disabled = true;
    el.benchmarkProgress.textContent = sv.benchmarkRunning;
    el.benchmarkProgress.hidden = false;
    setStatus(sv.benchmarkRunning, "loading");
    try {
        const tier = await runHardwareBenchmark();
        saveAutoTier(tier);
        hideModal(el.modalBenchmark);
        if (tier === "no-support") {
            showModal(el.modalNoGpu, el.btnNogpuClose);
            setStatus(sv.tierNoSupport, "error");
            el.btnSend.disabled = true;
            return;
        }
        await bootEngine();
    } catch (e) {
        console.error(e);
        setStatus(sv.errorGeneric, "error");
    } finally {
        el.benchmarkProgress.hidden = true;
        el.btnBenchmarkSkip.disabled = false;
        el.btnBenchmarkRun.disabled = false;
    }
}

/**
 * Skips the hardware benchmark and continues with resolved tier (default medium when auto is unset).
 * What: Dismiss first-run modal without GPU probe.
 * Why: Users may prefer defaults; storage fallback avoids broken private-mode loops.
 */
async function onBenchmarkSkip() {
    markBenchmarkSkipped();
    hideModal(el.modalBenchmark);
    el.btnSend.disabled = true;
    const auto = loadAutoTier();
    if (auto === "no-support" || !(await hasWebGpuAdapter())) {
        showModal(el.modalNoGpu, el.btnNogpuClose);
        setStatus(sv.tierNoSupport, "error");
        return;
    }
    await bootEngine();
}

/**
 * Chooses initial thread: newest or create one.
 * What: Cold start UX.
 * Why: Empty state still needs a thread row for messages.
 */
async function hydrateInitialThread() {
    const threads = await listThreads();
    if (threads.length) await selectThread(threads[0].id);
    else await startNewChat();
}

/**
 * Registers DOM listeners once.
 * What: All button/keyboard wiring.
 * Why: Keeps constructors side-effect free.
 */
function bindEvents() {
    document.addEventListener("keydown", handleModalKeydown);
    el.modalBenchmark.addEventListener("click", (e) => {
        if (e.target === el.modalBenchmark) void onBenchmarkSkip();
    });
    /** Capture: invisible sibling backdrops must not swallow the target phase on these buttons. */
    el.modalSettings.addEventListener(
        "click",
        (e) => {
            const t = e.target;
            if (t instanceof Node && el.btnSettingsSave.contains(t)) {
                e.preventDefault();
                void saveSettings();
                return;
            }
            if (t instanceof Node && el.btnSettingsClose.contains(t)) {
                e.preventDefault();
                closeSettings();
                return;
            }
            if (t instanceof Node && el.btnRerunBenchmark.contains(t)) {
                e.preventDefault();
                onRerunBenchmarkFromSettings();
                return;
            }
            if (t === el.modalSettings) closeSettings();
        },
        true,
    );
    el.modalNoGpu.addEventListener("click", (e) => {
        if (e.target === el.modalNoGpu) hideModal(el.modalNoGpu);
    });
    el.btnSend.addEventListener("click", () => onSend());
    el.input.addEventListener("input", () => {
        updateComposerMirrorText();
        clearTimeout(autocompleteDebounceTimer);
        hideComposerCompletion();
        autocompleteDebounceTimer = setTimeout(() => {
            void runComposerAutocompleteTick();
        }, AUTOCOMPLETE_DEBOUNCE_MS);
    });
    el.input.addEventListener("scroll", () => syncComposerMirrorScroll());
    el.input.addEventListener("focus", () => updateComposerMirrorText());
    el.input.addEventListener("keydown", (e) => {
        if (e.key === "Tab" && pendingCompletionText && !e.shiftKey) {
            e.preventDefault();
            const ins = pendingCompletionText;
            hideComposerCompletion();
            const ta = el.input;
            const end = ta.selectionEnd ?? ta.value.length;
            const v = ta.value;
            ta.value = `${v.slice(0, end)}${ins}${v.slice(end)}`;
            ta.selectionStart = ta.selectionEnd = end + ins.length;
            updateComposerMirrorText();
            return;
        }
        if (e.key === "Escape" && pendingCompletionText) {
            e.preventDefault();
            hideComposerCompletion();
            return;
        }
        if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            onSend();
        }
    });
    el.btnNewChat.addEventListener("click", () => startNewChat());
    el.btnSettings.addEventListener("click", () => openSettings());
    el.btnBenchmarkRun.addEventListener("click", () => onBenchmarkRun());
    el.btnBenchmarkSkip.addEventListener("click", () => onBenchmarkSkip());
    el.btnNogpuClose.addEventListener("click", () => hideModal(el.modalNoGpu));
    el.btnToggleSidebar.addEventListener("click", (e) => {
        e.stopPropagation();
        el.sidebar.classList.toggle("is-open");
    });
    document.querySelector(".main-panel")?.addEventListener("click", () => {
        el.sidebar.classList.remove("is-open");
    });
}

applyI18n();
bindEvents();
updateComposerMirrorText();

(async () => {
    await hydrateInitialThread();

    if (shouldShowBenchmarkModal()) {
        el.btnSend.disabled = true;
        showModal(el.modalBenchmark, el.btnBenchmarkRun);
        return;
    }

    const auto = loadAutoTier();
    if (auto === "no-support" || !(await hasWebGpuAdapter())) {
        el.btnSend.disabled = true;
        showModal(el.modalNoGpu, el.btnNogpuClose);
        setStatus(sv.tierNoSupport, "error");
        return;
    }
    await bootEngine();
})();
