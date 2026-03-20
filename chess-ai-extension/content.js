if (window.__talbotInjected) {
    console.debug("Talbot already injected");
} else {
    window.__talbotInjected = true;

    (() => {
        const BOARD_POLL_INTERVAL_MS = 500;
        const TALBOT_OVERLAY_ID = "talbot-suggestion-overlay";
        const TALBOT_BOARD_STATE_EVENT = "talbot:board-state";
        const TALBOT_BOARD_STATE_ATTRIBUTE = "data-talbot-board-state";
        const TALBOT_WAITING_TEXT = "Waiting for opponent...";
        const TALBOT_ANALYZING_TEXT = "Analyzing...";
        const TURN_WHITE = 1;
        const TURN_BLACK = 2;

        let intervalId = null;
        let stableBoardTimeoutId = null;
        let lastObservedSnapshotSignature = "";
        let lastProcessedSnapshotSignature = "";
        let lastRequestedFen = "";
        let analysisTimeoutId = null;
        let lastBestMove = "";
        let latestBoardState = {
            fen: "",
            playerTurn: null,
            currentTurn: null,
            boardOrientation: null
        };

        function extractBoard() {
            const pieces = document.querySelectorAll('[class*="piece"][class*="square-"]');
            const result = [];

            pieces.forEach((pieceElement) => {
                const classList = typeof pieceElement.className === "string"
                    ? pieceElement.className
                    : pieceElement.className.baseVal || "";

                const squareMatch = classList.match(/square-(\d)(\d)/);
                if (!squareMatch) {
                    return;
                }

                const fileIndex = parseInt(squareMatch[1], 10) - 1;
                const rankNumber = parseInt(squareMatch[2], 10);

                if (fileIndex < 0 || fileIndex > 7 || rankNumber < 1 || rankNumber > 8) {
                    return;
                }

                result.push({
                    piece: classList,
                    square: `${String.fromCharCode(97 + fileIndex)}${rankNumber}`
                });
            });

            result.sort((left, right) => left.square.localeCompare(right.square));
            return result;
        }

        function getBoardSignature(board) {
            return JSON.stringify(
                board.map((entry) => {
                    const pieceMatch = entry.piece.match(/\b([wb][prnbqk])\b/);
                    return `${entry.square}:${pieceMatch ? pieceMatch[1] : "unknown"}`;
                })
            );
        }

        function getTurnFromFen(fen) {
            const parts = String(fen || "").trim().split(/\s+/);
            if (parts[1] === "b") {
                return TURN_BLACK;
            }

            if (parts[1] === "w") {
                return TURN_WHITE;
            }

            return null;
        }

        function readBridgeBoardState() {
            const rawState = document.documentElement.getAttribute(TALBOT_BOARD_STATE_ATTRIBUTE);
            if (!rawState) {
                return latestBoardState;
            }

            try {
                const parsedState = JSON.parse(rawState);
                latestBoardState = {
                    fen: typeof parsedState.fen === "string" ? parsedState.fen : "",
                    playerTurn: parsedState.playerTurn === TURN_WHITE || parsedState.playerTurn === TURN_BLACK
                        ? parsedState.playerTurn
                        : null,
                    currentTurn: parsedState.currentTurn === TURN_WHITE || parsedState.currentTurn === TURN_BLACK
                        ? parsedState.currentTurn
                        : (getTurnFromFen(parsedState.fen) || null),
                    boardOrientation: parsedState.boardOrientation === TURN_WHITE || parsedState.boardOrientation === TURN_BLACK
                        ? parsedState.boardOrientation
                        : null
                };
            } catch (error) {
                console.debug("Talbot board bridge parse skipped:", error);
            }

            return latestBoardState;
        }

        function getSelectedPlayerTurn() {
            return readBridgeBoardState().playerTurn;
        }

        function getCurrentTurn(fen) {
            const turnFromFen = getTurnFromFen(fen);
            if (turnFromFen) {
                return turnFromFen;
            }

            return readBridgeBoardState().currentTurn;
        }

        function getCurrentFen() {
            return readBridgeBoardState().fen;
        }

        function getBoardOrientation() {
            return readBridgeBoardState().boardOrientation || readBridgeBoardState().playerTurn || TURN_WHITE;
        }

        function buildBoardSnapshot(board) {
            const boardSignature = getBoardSignature(board);
            const fen = getCurrentFen();
            const playerTurn = getSelectedPlayerTurn();
            const currentTurn = getCurrentTurn(fen);

            return {
                board: board,
                boardSignature: boardSignature,
                fen: fen,
                playerTurn: playerTurn,
                currentTurn: currentTurn,
                signature: [boardSignature, fen, playerTurn, currentTurn].join("|")
            };
        }

        function getBoardElement() {
            return document.querySelector(".board-layout-chessboard.board-board")
                || document.querySelector('[class*="board-layout-chessboard"]')
                || document.querySelector('[class*="board-board"]');
        }

        function ensureOverlay() {
            const boardElement = getBoardElement();
            if (!boardElement) {
                return null;
            }

            if (window.getComputedStyle(boardElement).position === "static") {
                boardElement.style.position = "relative";
            }

            let overlay = document.getElementById(TALBOT_OVERLAY_ID);
            if (!overlay) {
                overlay = document.createElement("div");
                overlay.id = TALBOT_OVERLAY_ID;
                overlay.innerHTML = [
                    '<div class="talbot-chip">',
                    '<div class="talbot-label">Talbot</div>',
                    '<div class="talbot-move">Analyzing...</div>',
                    "</div>",
                    '<div class="talbot-highlight talbot-from"></div>',
                    '<div class="talbot-highlight talbot-to"></div>'
                ].join("");

                Object.assign(overlay.style, {
                    position: "absolute",
                    inset: "0",
                    pointerEvents: "none",
                    zIndex: "30",
                    overflow: "visible"
                });

                const style = document.createElement("style");
                style.textContent = `
                    #${TALBOT_OVERLAY_ID} .talbot-chip {
                        position: absolute;
                        top: -52px;
                        right: 0;
                        width: min(180px, calc(100% - 8px));
                        padding: 6px 10px;
                        border-radius: 12px;
                        background: rgba(15, 23, 42, 0.88);
                        color: #f8fafc;
                        box-shadow: 0 12px 24px rgba(15, 23, 42, 0.25);
                        font-family: ui-sans-serif, system-ui, sans-serif;
                        backdrop-filter: blur(6px);
                        text-align: right;
                    }

                    #${TALBOT_OVERLAY_ID} .talbot-label {
                        font-size: 10px;
                        letter-spacing: 0.08em;
                        text-transform: uppercase;
                        color: #93c5fd;
                        margin-bottom: 2px;
                    }

                    #${TALBOT_OVERLAY_ID} .talbot-move {
                        font-size: 13px;
                        font-weight: 700;
                        line-height: 1.25;
                        word-break: break-word;
                    }

                    #${TALBOT_OVERLAY_ID} .talbot-highlight {
                        position: absolute;
                        width: 12.5%;
                        height: 12.5%;
                        border-radius: 10px;
                        box-sizing: border-box;
                        display: none;
                    }

                    #${TALBOT_OVERLAY_ID} .talbot-from {
                        border: 4px solid rgba(250, 204, 21, 0.95);
                        background: rgba(250, 204, 21, 0.18);
                    }

                    #${TALBOT_OVERLAY_ID} .talbot-to {
                        border: 4px solid rgba(34, 197, 94, 0.95);
                        background: rgba(34, 197, 94, 0.18);
                    }
                `;

                overlay.appendChild(style);
                boardElement.appendChild(overlay);
            } else if (overlay.parentElement !== boardElement) {
                boardElement.appendChild(overlay);
            }

            return overlay;
        }

        function squareToPosition(square) {
            if (!square || square.length < 2) {
                return null;
            }

            const fileIndex = square.charCodeAt(0) - 97;
            const rankNumber = parseInt(square[1], 10);
            if (fileIndex < 0 || fileIndex > 7 || rankNumber < 1 || rankNumber > 8) {
                return null;
            }

            const boardOrientation = getBoardOrientation();
            const leftIndex = boardOrientation === TURN_BLACK ? 7 - fileIndex : fileIndex;
            const topIndex = boardOrientation === TURN_BLACK ? rankNumber - 1 : 8 - rankNumber;

            return {
                left: `${leftIndex * 12.5}%`,
                top: `${topIndex * 12.5}%`
            };
        }

        function updateSuggestionOverlay(moveText) {
            const overlay = ensureOverlay();
            if (!overlay) {
                return;
            }

            const moveElement = overlay.querySelector(".talbot-move");
            const fromHighlight = overlay.querySelector(".talbot-from");
            const toHighlight = overlay.querySelector(".talbot-to");
            const move = String(moveText || "").trim();
            const isCoordinateMove = /^[a-h][1-8][a-h][1-8][qrbn]?$/i.test(move);

            moveElement.textContent = isCoordinateMove ? `Best move: ${move}` : (move || TALBOT_ANALYZING_TEXT);

            const fromSquare = isCoordinateMove ? move.slice(0, 2) : "";
            const toSquare = isCoordinateMove ? move.slice(2, 4) : "";
            const fromPosition = squareToPosition(fromSquare);
            const toPosition = squareToPosition(toSquare);

            if (!fromPosition || !toPosition) {
                fromHighlight.style.display = "none";
                toHighlight.style.display = "none";
                return;
            }

            Object.assign(fromHighlight.style, fromPosition, { display: "block" });
            Object.assign(toHighlight.style, toPosition, { display: "block" });
        }

        function clearAnalysisTimeout() {
            if (!analysisTimeoutId) {
                return;
            }

            clearTimeout(analysisTimeoutId);
            analysisTimeoutId = null;
        }

        function setOverlayStatus(text) {
            clearAnalysisTimeout();
            updateSuggestionOverlay(text);
        }

        function beginAnalysisState(fen) {
            lastRequestedFen = fen;
            clearAnalysisTimeout();
            updateSuggestionOverlay(TALBOT_ANALYZING_TEXT);

            analysisTimeoutId = setTimeout(() => {
                if (lastRequestedFen === fen) {
                    updateSuggestionOverlay(lastBestMove ? `Best move: ${lastBestMove}` : TALBOT_ANALYZING_TEXT);
                }
            }, 12000);
        }

        function stopTracking() {
            if (!intervalId) {
                return;
            }

            clearInterval(intervalId);
            intervalId = null;
        }

        function processStableBoard(snapshot) {
            if (snapshot.signature === lastProcessedSnapshotSignature) {
                return;
            }

            lastProcessedSnapshotSignature = snapshot.signature;
            sendBoardState(snapshot);
        }

        function sendBoardState(snapshot) {
            const { board, playerTurn, currentTurn, fen } = snapshot;

            if (!fen || !playerTurn || !currentTurn) {
                setOverlayStatus(TALBOT_ANALYZING_TEXT);
                return;
            }

            if (playerTurn !== currentTurn) {
                lastRequestedFen = "";
                setOverlayStatus(TALBOT_WAITING_TEXT);
                return;
            }

            beginAnalysisState(fen);

            chrome.runtime.sendMessage(
                {
                    type: "BOARD_STATE",
                    data: board,
                    fen: fen
                },
                () => {
                    const runtimeError = chrome.runtime.lastError;
                    if (!runtimeError) {
                        return;
                    }

                    if (runtimeError.message?.includes("Extension context invalidated")) {
                        console.warn("Talbot stopped: extension invalid");
                        stopTracking();
                        return;
                    }

                    console.debug("Talbot board update skipped:", runtimeError.message);
                }
            );
        }

        function startTracking() {
            if (intervalId) {
                return;
            }

            console.log("Talbot tracking active");

            intervalId = setInterval(() => {
                if (!chrome.runtime?.id) {
                    console.warn("Talbot stopped: extension invalid");
                    stopTracking();
                    return;
                }

                try {
                    const board = extractBoard();
                    if (!board.length) {
                        return;
                    }

                    const snapshot = buildBoardSnapshot(board);
                    if (
                        snapshot.signature === lastProcessedSnapshotSignature
                        || snapshot.signature === lastObservedSnapshotSignature
                    ) {
                        return;
                    }

                    lastObservedSnapshotSignature = snapshot.signature;
                    clearTimeout(stableBoardTimeoutId);
                    stableBoardTimeoutId = setTimeout(() => {
                        processStableBoard(snapshot);
                    }, 350);
                } catch (error) {
                    console.warn("Talbot crashed:", error);
                    stopTracking();
                }
            }, BOARD_POLL_INTERVAL_MS);
        }

        window.addEventListener(TALBOT_BOARD_STATE_EVENT, () => {
            readBridgeBoardState();
        });

        readBridgeBoardState();
        startTracking();

        chrome.runtime.onMessage.addListener((msg) => {
            if (msg.type === "BEST_MOVE") {
                const currentFen = getCurrentFen();
                if (msg.fen && currentFen && msg.fen !== currentFen) {
                    return;
                }

                if (msg.fen && lastRequestedFen && msg.fen !== lastRequestedFen) {
                    return;
                }

                clearAnalysisTimeout();
                lastBestMove = msg.move;
                console.log("Talbot suggestion:", msg.move);
                updateSuggestionOverlay(msg.move);
            }
        });
    })();
}
