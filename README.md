# Drift 🌌

A tiny neon **tilt game** for your phone. Tilt to roll a glowing orb, dodge neon blocks, gates and spinners, and grab gems to build combos.

**▶ Play:** https://shreyanka-b-m.github.io/drift/

## Install on your phone
- **iPhone (Safari):** open the link → Share → **Add to Home Screen**. Tap *Play* and allow motion access.
- **Android (Chrome):** open the link → ⋮ menu → **Add to Home screen** (or *Install app*).

It then opens full-screen like a normal app and works offline.

## How to play
- **Tilt** your phone to move. Wherever you're holding it when the countdown ends becomes "neutral".
- **Gems** collected back to back build a combo (up to ×5).
- **Shields** (blue rings) absorb one hit.
- Brush past obstacles for **CLOSE!** bonus points.
- No tilt sensor? Drag with your finger, or use arrow keys / WASD on a computer.

## Tech
Plain HTML + Canvas + JavaScript, no dependencies or build step. A service worker makes it work offline, and it's hosted on GitHub Pages.

Run locally: `python3 -m http.server` and open http://localhost:8000 (tilt needs HTTPS on a real phone).
