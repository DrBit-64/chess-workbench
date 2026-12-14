# Endgame training and personal review (2026-12-14)

Branched from `feature/personal-game-notebook` at `8489ae6`. See [ADR 0029](../decisions/0029-endgame-training.md). The header opens `/practice`. The quickest path from a game is the selected move's menu → 练这步之前. The independent board starts at the parent and returns to the selected move. The backend keeps a source snapshot, versioned attempts and separate FSRS cards. Only explicit save appends to a game or course. A bare FEN has no earlier repetition history.

Use `make bootstrap`, `make install-stockfish`, `make install-endgames` and `./start.sh` in WSL. The optional installer places the CPU model environment and 3–5 piece tables under ignored data directories. Online 6–7 piece probing is opt-in. The local 5M policy ranked Ke8 first after e6+ in the pawn test, with 53.82% predicted loss of the student's win versus 11.63% after Kd8. Cold starts depend on CPU load. Larger models have not been exercised. CSV and book content are supplied by the user.

Verified revision 0023 on a clean database and by launching over a populated 0022 SQLite fixture with its prior dependencies. Checks included contract regeneration and drift, production build, 44 targeted backend tests, 59 frontend tests with extra time for asynchronous assertions, and Chromium with six training scenarios plus seven existing notebook, course and engine cases. Use native Stockfish for notebook analysis and the repository's FakeFish fixture for the two engine-workspace cases. Also exercised real Maia-3, Syzygy and opted-in Lichess queries separately. Phone checks used emulated touch and viewport sizes down to 304×741 and 741×228. Physical devices and the system keyboard remain unverified. Backend mypy still reports the same 78 diagnostics in eight files as the base revision.

## Follow-up on training review

Practice now pairs white and black moves using the source FEN. Only completed attempts expose move evaluations and the notebook analysis controls. New free-play attempts retain the quick Stockfish score from White's perspective. Use 分析整盘 to fill missing scores on older attempts or authored lines and cache deeper analysis. The live switch starts off and follows the selected ply. The board's drawing instructions remain available to assistive technology without a hover popup.

The setup view distinguishes missing Maia-3 weights from a missing policy interpreter. Detection checks files only. 顽强防守 requires reliable tablebase moves before ranking defenses with Maia. With 16 pieces the fallback is Stockfish. 拟人对手 can use an installed policy directly.

Follow-up checks passed for contracts, frontend typecheck and production build, 7 backend tests, 17 frontend tests and 10 Chromium scenarios with native Stockfish. A separate 23-ply replay showed all 24 scores including the root, retained the selected move after rotation and fit the 304×741 and 741×228 viewports. Touch input was emulated.

## Feedback for free play

A free-play session now evaluates the initial position as well as subsequent positions. When both outcomes are exact, retain the theoretical result test. Otherwise use the mover's change in Lichess winning chances and separate forced-mate rules from ADR 0029. A suspected mistake or blunder gets a second Stockfish search on each side of the move before any interruption. Only confirmed estimates are flagged. In delayed mode the same flags stay hidden until review. Later analysis can change the displayed score without rewriting the original decision. This does not alter scripted answers or the personal-game scanner.

Verified with 9 training backend tests and 11 Chromium scenarios. In the 16-piece bishop and knight example, Chromium with native Stockfish 18 flagged Bb4 as a mistake and Bd2 as a blunder, and continued normally after Bxf6+. Also checked Black moving first, reloading a paused attempt on an emulated phone, retry, hints and continuing to the opponent's reply.

## Immediate move display (2026-12-14)

Training and the engine workspace show a locally legal move on the board and in the move list while waiting for the server. Promotion in training waits for the selected piece. The server still owns adjudication, saved steps and replies. A failed submission clears the preview. An instant warning keeps the player's move visible and pauses before the reply.

Checked a held request, rejection, reload and retry in Chromium. With native Stockfish 18, the bishop capture Bxf6+ appeared before adjudication and ...gxf6 arrived separately. Also checked undo while thinking, drag input in both views and a knight promotion followed by retry on an emulated touch screen.
