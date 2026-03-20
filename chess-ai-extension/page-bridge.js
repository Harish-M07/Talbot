if (!window.__talbotPageBridgeInjected) {
    window.__talbotPageBridgeInjected = true;

    (() => {
        const BOARD_STATE_EVENT = "talbot:board-state";
        const BOARD_STATE_ATTRIBUTE = "data-talbot-board-state";
        const TURN_WHITE = 1;
        const TURN_BLACK = 2;
        let lastSignature = "";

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

        function getCoordinateCenter(label) {
            const coordinateNodes = document.querySelectorAll("text");

            for (const node of coordinateNodes) {
                if (node.textContent?.trim() !== label) {
                    continue;
                }

                const rect = node.getBoundingClientRect();
                if (!rect.width || !rect.height) {
                    continue;
                }

                return {
                    x: rect.x + (rect.width / 2),
                    y: rect.y + (rect.height / 2)
                };
            }

            return null;
        }

        function detectPlayerTurnFromCoordinates() {
            const aLabel = getCoordinateCenter("a");
            const hLabel = getCoordinateCenter("h");
            if (aLabel && hLabel && Math.abs(aLabel.y - hLabel.y) < 40) {
                return aLabel.x < hLabel.x ? TURN_WHITE : TURN_BLACK;
            }

            const oneLabel = getCoordinateCenter("1");
            const eightLabel = getCoordinateCenter("8");
            if (oneLabel && eightLabel && Math.abs(oneLabel.x - eightLabel.x) < 40) {
                return oneLabel.y > eightLabel.y ? TURN_WHITE : TURN_BLACK;
            }

            return null;
        }

        function readBoardState() {
            const boardElement = document.querySelector("wc-chess-board");
            const boardGame = boardElement?.game;
            const boardState = boardElement?.state;
            const fen = boardGame?.getFEN?.() || "";
            const boardOrientation = detectPlayerTurnFromCoordinates();
            const playerTurn = boardGame?.getPlayingAs?.()
                ?? boardState?.playingAs
                ?? boardOrientation;
            const currentTurn = getTurnFromFen(fen) ?? boardGame?.getTurn?.() ?? null;

            return {
                fen: fen,
                playerTurn: playerTurn === TURN_WHITE || playerTurn === TURN_BLACK ? playerTurn : null,
                currentTurn: currentTurn === TURN_WHITE || currentTurn === TURN_BLACK ? currentTurn : null,
                boardOrientation: boardOrientation === TURN_WHITE || boardOrientation === TURN_BLACK ? boardOrientation : null
            };
        }

        function publishBoardState() {
            const payload = readBoardState();
            const signature = `${payload.fen}|${payload.playerTurn}|${payload.currentTurn}|${payload.boardOrientation}`;
            if (signature === lastSignature) {
                return;
            }

            lastSignature = signature;
            document.documentElement.setAttribute(BOARD_STATE_ATTRIBUTE, JSON.stringify(payload));
            window.dispatchEvent(new CustomEvent(BOARD_STATE_EVENT, { detail: payload }));
        }

        publishBoardState();
        const intervalId = window.setInterval(publishBoardState, 250);

        window.addEventListener("beforeunload", () => {
            window.clearInterval(intervalId);
        }, { once: true });
    })();
}
