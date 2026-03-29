/**
 * Persist chat threads and messages in IndexedDB.
 * What: CRUD for multi-chat UX.
 * Why: localStorage is too small for long histories; survives refresh.
 */

const DB_NAME = "jagvet-chats";
const DB_VERSION = 1;
const STORE = "threads";

/** @type {Promise<IDBDatabase> | null} */
let dbPromise = null;

/**
 * Opens the chats database once per page load (cached connection).
 * What: IDB upgrade creates object store.
 * Why: Reuses one connection instead of opening per read/write.
 */
function openDb() {
    if (!dbPromise) {
        dbPromise = new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onerror = () => {
                dbPromise = null;
                reject(req.error);
            };
            req.onsuccess = () => resolve(req.result);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(STORE)) {
                    db.createObjectStore(STORE, { keyPath: "id" });
                }
            };
        });
    }
    return dbPromise;
}

/**
 * @typedef {{ role: string, content: string, tool_calls?: unknown, tool_call_id?: string }} ChatMessage
 * @typedef {{ id: string, title: string, updatedAt: number, messages: ChatMessage[] }} ChatThread
 */

/**
 * Loads every thread sorted by recent update.
 * What: Sidebar list source.
 * Why: Users expect newest chats on top.
 */
export async function listThreads() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, "readonly");
        const store = tx.objectStore(STORE);
        const req = store.getAll();
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
            const rows = /** @type {ChatThread[]} */ (req.result || []);
            rows.sort((a, b) => b.updatedAt - a.updatedAt);
            resolve(rows);
        };
    });
}

/**
 * Fetches one thread or null.
 * What: Active chat hydration.
 * Why: Engine messages must be restored when switching threads.
 */
export async function getThread(id) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, "readonly");
        const req = tx.objectStore(STORE).get(id);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => resolve(req.result ?? null);
    });
}

/**
 * Writes a full thread record (upsert).
 * What: Save after each message batch.
 * Why: Simple snapshot model avoids complex message indexing.
 */
export async function putThread(thread) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, "readwrite");
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.objectStore(STORE).put(thread);
    });
}

/**
 * Removes a thread permanently.
 * What: Optional delete control from UI.
 * Why: Privacy and clutter control for local-only app.
 */
export async function deleteThread(id) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, "readwrite");
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.objectStore(STORE).delete(id);
    });
}

/**
 * Creates a new empty thread with UUID.
 * What: Factory for "Ny chatt".
 * Why: Caller sets title after first user message if desired.
 */
export function createEmptyThread() {
    return /** @type {ChatThread} */ ({
        id: crypto.randomUUID(),
        title: "Ny chatt",
        updatedAt: Date.now(),
        messages: [],
    });
}

/**
 * Derives a short title from first user message.
 * What: Sidebar preview text.
 * Why: Avoids "Ny chatt" forever.
 */
export function titleFromFirstMessage(text) {
    const t = text.replace(/\s+/g, " ").trim();
    if (!t) return "Ny chatt";
    return t.length > 42 ? `${t.slice(0, 39)}…` : t;
}
