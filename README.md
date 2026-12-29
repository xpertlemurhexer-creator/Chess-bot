# Kibitz — chess bots that think out loud

A chess website where your opponent is a **Stockfish engine + a strategist mind**.
The engine proposes sound candidate moves; the strategist (a small language model running
in your browser, or a built-in rule-based coach) keeps a long-term plan, picks the move that
fits its plan, style and personality, and **talks it over with the engine** — you can read the
whole "huddle" after every move. Every move (yours and the bot's) can be explained in plain sentences.

## Play online
**▶ https://xpertlemurhexer-creator.github.io/Chess-bot/** — works on phones too.

**Install it as an app** (own icon, opens full-screen):
- iPhone / iPad (Safari): Share → **Add to Home Screen**
- Android (Chrome): ⋮ menu → **Add to Home screen** / **Install app**
- Desktop Chrome / Edge: the install icon at the right of the address bar

Hosted on GitHub Pages — every push to `main` rebuilds and redeploys automatically
(see `.github/workflows/pages.yml`).

## Run it locally
Browsers block Web Workers on `file://` pages, so the site must be served. Any static server works:

```bash
# from the dist/ folder (the ready-made site)
node serve.mjs              # → http://localhost:8080
# or
python3 -m http.server 8080
```

Or host `dist/` for free on GitHub Pages / Netlify / Cloudflare Pages (just upload the folder).

To rebuild from source: `npm install && npm start`.

## Features
- **Bots**: 8 original characters (500 → 2500, plus adaptive "Mirror"), each with a style,
  personality and opening repertoire.
- **Make your own bot**: rating, aggression / positional / solidity / tactics / trades sliders,
  personality, chattiness, opening repertoire. **Download** any bot as a `.kbot.json` file and
  **upload** bot files from friends.
- **Difficulty that adapts**: your rating updates after every game (results + move accuracy).
  Adaptive bots play at your level and adjust during the game (they relax when far ahead and
  fight harder when behind, like people do). Challenge offset in *My rating*.
- **Human feel**: variable thinking time, typing indicator, in-character chat, reactions to
  your blunders and great moves, resigning lost positions, accepting/declining draws, takebacks.
- **Explanations**: click any move → classification (Best / Inaccuracy / Blunder / Brilliant…),
  evaluation change, the better move and line, the expected reply, threats, and the bot's plan,
  written up in sentences. Hints in two steps (which piece → which move).
- **AI coach (optional)**: *AI coach* button → pick a model → *Load*. Uses
  [WebLLM](https://github.com/mlc-ai/web-llm) + WebGPU (desktop Chrome / Edge). The model is
  downloaded once (≈0.4–5 GB depending on choice) and cached. Nothing leaves your computer.

## How the bot decides (why it plays like a person, not an algorithm)
1. Opening repertoire per style (gambits, solid systems, …); weaker bots leave book earlier.
2. Stockfish (depth scaled to the bot's rating) returns 6–8 candidate moves with evaluations.
3. Code computes verifiable **features** for each: checks, captures, threats, king pressure,
   development, centre, pawn structure, trades, sacrifices, hanging pieces…
4. The strategist picks a **plan** (develop, attack the king, simplify when ahead, complicate when
   behind, push a passer, defend…) and keeps it across moves.
5. Candidates are scored: engine loss vs. style + plan bonus, sampled with a rating-dependent
   "temperature", and moves losing more than the rating allows are excluded.
6. With the LLM on, it receives the position facts, its plan and only the *sound-for-its-level*
   candidates, and replies with JSON (plan, move, reason, remark). If it names an unsound or
   made-up move, the engine **vetoes** it and explains why — that exchange is shown in the huddle.

Facts always come from code/Stockfish; the language model only chooses among checked moves and
puts facts into words, which is what small models are good at.

## Credits & licences
Stockfish 19 (GPLv3, via stockfish.js), Chessground (GPLv3), chess.js (BSD-2), WebLLM (Apache-2.0),
cburnett piece set (CC BY-SA 3.0). Because of the GPL components, this project is distributed under GPLv3.
