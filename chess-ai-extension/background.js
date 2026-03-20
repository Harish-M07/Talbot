const OFFSCREEN_DOCUMENT_PATH = "offscreen.html";
const SUPPORTED_URL_PATTERNS = [
    /^https:\/\/www\.chess\.com\//,
    /^https:\/\/lichess\.org\//
];

let creatingOffscreenDocument = null;
const lastAnalyzedFenByTab = new Map();

async function hasOffscreenDocument() {
    const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);

    if (chrome.runtime.getContexts) {
        const contexts = await chrome.runtime.getContexts({
            contextTypes: ["OFFSCREEN_DOCUMENT"],
            documentUrls: [offscreenUrl]
        });

        return contexts.length > 0;
    }

    const matchedClients = await self.clients.matchAll();
    return matchedClients.some((client) => client.url === offscreenUrl);
}

async function ensureOffscreenDocument() {
    if (await hasOffscreenDocument()) {
        return;
    }

    if (!creatingOffscreenDocument) {
        creatingOffscreenDocument = chrome.offscreen.createDocument({
            url: OFFSCREEN_DOCUMENT_PATH,
            reasons: ["WORKERS"],
            justification: "Run the Stockfish WebAssembly worker for board analysis."
        });
    }

    try {
        await creatingOffscreenDocument;
    } finally {
        creatingOffscreenDocument = null;
    }
}

function isSupportedTabUrl(url) {
    return typeof url === "string" && SUPPORTED_URL_PATTERNS.some((pattern) => pattern.test(url));
}

async function ensureContentScript(tabId, url) {
    if (!tabId || !isSupportedTabUrl(url)) {
        return;
    }

    try {
        await chrome.scripting.executeScript({
            target: { tabId: tabId },
            files: ["page-bridge.js"],
            world: "MAIN"
        });

        await chrome.scripting.executeScript({
            target: { tabId: tabId },
            files: ["content.js"]
        });
    } catch (error) {
        const message = error?.message || String(error);
        if (
            message.includes("Cannot access contents of url")
            || message.includes("The extensions gallery cannot be scripted")
            || message.includes("Frame with ID 0 was removed")
        ) {
            return;
        }

        console.debug("Talbot content injection skipped:", message);
    }
}

async function analyzeFen(fen, tabId) {
    if (!tabId || !fen) {
        return;
    }

    if (lastAnalyzedFenByTab.get(tabId) === fen) {
        return;
    }

    lastAnalyzedFenByTab.set(tabId, fen);
    await ensureOffscreenDocument();

    await chrome.runtime.sendMessage({
        type: "ANALYZE_FEN",
        fen: fen,
        tabId: tabId
    });
}

chrome.runtime.onMessage.addListener((msg, sender) => {
    if (msg.type === "BOARD_STATE" && Array.isArray(msg.data) && msg.data.length) {
        const tabId = sender.tab?.id;
        const fen = msg.fen || convertToFEN(msg.data);

        if (fen) {
            void analyzeFen(fen, tabId);
        }

        return;
    }

    if (msg.type !== "ENGINE_BEST_MOVE" || !msg.move || !msg.tabId) {
        return;
    }

    chrome.tabs.sendMessage(
        msg.tabId,
        {
            type: "BEST_MOVE",
            move: msg.move,
            fen: msg.fen
        },
        () => {
            const runtimeError = chrome.runtime.lastError;
            if (runtimeError) {
                console.debug("Talbot could not deliver move:", runtimeError.message);
            }
        }
    );
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status !== "complete" && !changeInfo.url) {
        return;
    }

    void ensureContentScript(tabId, changeInfo.url || tab.url);
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
    try {
        const tab = await chrome.tabs.get(tabId);
        await ensureContentScript(tabId, tab.url);
    } catch (error) {
        console.debug("Talbot tab activation skipped:", error?.message || error);
    }
});

function convertToFEN(pieces) {
    const board = Array.from({ length: 8 }, () => Array(8).fill(""));
    const map = {
        wp: "P",
        wr: "R",
        wn: "N",
        wb: "B",
        wq: "Q",
        wk: "K",
        bp: "p",
        br: "r",
        bn: "n",
        bb: "b",
        bq: "q",
        bk: "k"
    };

    pieces.forEach((pieceEntry) => {
        const square = pieceEntry.square;
        if (!square || square.length < 2) {
            return;
        }

        const file = square.charCodeAt(0) - 97;
        const rank = 8 - parseInt(square[1], 10);
        if (file < 0 || file > 7 || rank < 0 || rank > 7) {
            return;
        }

        const pieceCode = Object.keys(map).find((code) => pieceEntry.piece.includes(code));
        if (!pieceCode) {
            return;
        }

        board[rank][file] = map[pieceCode];
    });

    const fen = board
        .map((row) => {
            let empty = 0;
            let rowFen = "";

            row.forEach((cell) => {
                if (!cell) {
                    empty += 1;
                    return;
                }

                if (empty) {
                    rowFen += empty;
                    empty = 0;
                }

                rowFen += cell;
            });

            if (empty) {
                rowFen += empty;
            }

            return rowFen;
        })
        .join("/");

    return `${fen} w KQkq - 0 1`;
}
