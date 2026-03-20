const ENGINE_PATH = "engine/stockfish-18.js";
const SEARCH_DEPTH = 15;

let stockfish = null;
let engineReady = false;
let latestRequest = null;
let queuedRequest = null;

function initEngine() {
    stockfish = new Worker(chrome.runtime.getURL(ENGINE_PATH));

    stockfish.onmessage = (event) => {
        const line = String(event.data || "");

        if (line === "uciok") {
            engineReady = true;

            if (queuedRequest) {
                analyzePosition(queuedRequest);
            }

            return;
        }

        if (!line.includes("bestmove")) {
            return;
        }

        const move = line.split(" ")[1];
        if (!move || !latestRequest?.tabId) {
            return;
        }

        chrome.runtime.sendMessage({
            type: "ENGINE_BEST_MOVE",
            move: move,
            fen: latestRequest.fen,
            tabId: latestRequest.tabId
        });
    };

    stockfish.onerror = (error) => {
        console.error("Talbot engine failed:", error.message || error);
    };

    stockfish.postMessage("uci");
}

function analyzePosition(request) {
    if (!stockfish) {
        return;
    }

    if (!engineReady) {
        queuedRequest = request;
        return;
    }

    queuedRequest = null;
    latestRequest = request;
    stockfish.postMessage("stop");
    stockfish.postMessage(`position fen ${request.fen}`);
    stockfish.postMessage(`go depth ${SEARCH_DEPTH}`);
}

chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type !== "ANALYZE_FEN" || !msg.fen || !msg.tabId) {
        return;
    }

    if (latestRequest?.tabId === msg.tabId && latestRequest?.fen === msg.fen) {
        return;
    }

    analyzePosition({
        fen: msg.fen,
        tabId: msg.tabId
    });
});

initEngine();
