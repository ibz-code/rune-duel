# Rune Duel in the browser

A web version of the game, with the same village, characters and three modes (Adventure, Free Cast, Duel) drawn in 3D in the browser. It uses the same trained network as the desktop game (`models/rune_cnn_air.onnx`) and the same steps to turn a drawn path into a 28 x 28 picture, so a rune is read the same way in both.

It is a plain static site: no server code, no build step.

## What is in this folder

| File | What it does |
|---|---|
| `index.html`, `style.css` | The page |
| `js/runes.js` | Pinch tracking, the 28 x 28 picture, the call to the network |
| `js/world.js` | The 3D village, characters, spell effects and breaking houses (Three.js) |
| `js/app.js` | Game rules, the three modes, the duel, walking, pause, spellbook, touch controls |
| `js/fx.js` | The flat layer over the 3D picture: screen flash, shake, the glowing trail of a stroke |
| `js/sound.js` | Sound effects made with the Web Audio API, no audio files |
| `models/rune_cnn_air.onnx` | The fine-tuned CNN, 614 KB |
| `models3d/` | The same character models as the desktop game |
| `fonts/` | Cinzel and Barlow, both under the SIL Open Font License |

## Try it on this laptop

    cd web
    python -m http.server 8765

Open http://127.0.0.1:8765 in Chrome or Edge. The camera only works on `localhost`, `127.0.0.1` or an `https` address.

## How it works

1. MediaPipe Hand Landmarker runs in the browser and gives 21 points per hand.
2. Thumb tip close to index tip starts a stroke. Moving them apart ends it.
3. The stroke is drawn on a 256 x 256 canvas and shrunk to 28 x 28.
4. ONNX Runtime Web runs the CNN on that picture.
5. Under 50% confidence the spell fizzles. Otherwise the rune casts its spell, and higher confidence means more power.

Without a camera the player holds the mouse button, or a finger on a touch screen, and draws. The drawing goes through the same network.

## Controls

| Action | Laptop | Phone or tablet |
|---|---|---|
| Draw a rune | Pinch and draw in the air, or hold the mouse button and draw | Draw on the screen with a finger, or pinch in the air |
| Walk | WASD or arrow keys | On-screen stick, bottom left |
| Run | Hold Shift | Push the stick to its edge |
| Spellbook | B | Spellbook button |
| Pause | Esc | Pause button |

With no monster to aim at, a spell flies the way the wizard is facing and stops at the first wall, which is how to break a house in Free Cast. Pause stops the game in Adventure and Free Cast. A duel keeps running while the pause menu is open.

## The duel

One player creates a room and gets a five-character code. The other types it in or opens the invite link. The two browsers then connect directly to each other with WebRTC, through the PeerJS library. The messages are small:

    {"type": "cast", "spell": "fireball", "conf": 0.93, "ult": false}
    {"type": "hp", "hp": 61, "shield": 0, "slow": 0}
    {"type": "pos", "x": 1.25, "z": 4.1}
    {"type": "rematch"}

No picture or video is sent. Each browser checks every message before using it.

## Putting it online

It is live at https://ibz-code.github.io/rune-duel/ (GitHub Pages, repository `ibz-code/rune-duel`). The publishing copy is the folder `rune-duel-web` next to `sign-wizard`: copy changed files there, commit and push, and the site updates in about a minute.

## The desktop game

`RuneDuel_desktop.zip` on the site is the full desktop game for Windows, the one the project was built and demonstrated with: https://ibz-code.github.io/rune-duel/RuneDuel_desktop.zip

Extract it, run `setup.bat` once (it needs Python 3.10, 3.11 or 3.12 and the internet), then `play.bat`. The zip holds the code, the trained models and the assets.

## Limits

- The page loads four libraries from public CDNs (Three.js, ONNX Runtime Web, MediaPipe Tasks Vision, PeerJS) and the hand model from Google's model storage. If one of them is unreachable the page does not fully work.
- The duel uses the free public PeerJS server only to introduce the two browsers. On some university or company networks a direct connection is blocked and the duel will not start.
- The network was fine-tuned on one person's air-drawn runes.
- It was checked with an automated browser using a simulated camera and simulated touch. It has not yet been tried with a real hand, on a real phone, or in a duel between two networks.
- Broken houses are not sent in a duel, and a destroyed house still blocks walking.

## Credits

Characters: "Animated Wizard" by Quaternius (CC-BY 3.0); Green Blob, Ghost, Yeti and Demon by Quaternius (CC0), via poly.pizza.
