# Live Fire

A real-world shooter for 2–8 phones. Each phone's camera is the scope and the people you play with are the targets. Player Scan means **anyone who is not playing is never hit**.

Everything runs in the phone's browser (Chrome). Body tracking runs on the phone; nothing is uploaded.

## What is in this folder

| Path | What it is |
|---|---|
| `web/` | The whole game as a static website. |
| `web/play.html` | The phone app: home, armory, lobby, Player Scan, combat, results. |
| `web/tv.html` | The TV screen: hosts a room or watches one. Live scoreboard, kill feed, killcams, map, results. |
| `web/badges.html` | Printable colour badges (chest + back) and team bands. |
| `web/js/engine.js` | The referee. Runs on the host device and decides damage, kills, respawns, modes, drops and the winner. |
| `web/js/vision.js` | Camera, body tracking, hit zones, distance and Player Scan identity matching. Also the PC simulator. |
| `web/js/combat.js` | The fight screen: firing, spread and recoil, grenades, HUD, effects, drops, radar. |
| `web/js/gun3d.js` | The 3D weapons, recoil, muzzle flash, brass, reloads, sights. The AR-7 loads a detailed model from `web/models`; the others are built in code. |
| `tools/blender/` | Blender source files for the detailed weapon models (`ar7.blend`). Export to `web/models` as GLB plus a baked shadow (AO) texture. |
| `web/js/audio.js` | All sound, synthesized live (no sound files). |
| `tools/serve.js` | Test server for this PC. |

## Play now

**https://jagadish030.github.io/live-fire/** — open `play.html` on each phone in Chrome, and `tv.html` on the TV. Every push to `main` republishes it (GitHub Pages workflow in `.github/workflows/pages.yml`).

## Put it online somewhere else (optional)

Phones only allow the camera on an **https** page. Drag the `web` folder onto Netlify (*Add new site → Deploy manually*). You get an address like `https://something.netlify.app`.

## Play

1. **Room:** one phone taps **Host a match**, or open `tv.html` on the TV and choose **Host the room on this TV** (the most stable option indoors). Everyone else scans the QR code or types the 4-letter code.
2. **Rules:** the host phone picks the mode, the **Location map** switch, who can be hit, how strict hit confirmation is, time and score.
3. **Player Scan:** tap **Scan players**. Point at each player for about 2 seconds from the front, then 2 seconds from the back. One phone can scan everyone. Afterwards every person in view gets a live tag: their name, or **CIVILIAN**.
4. **Ready:** each phone taps **Ready**. This opens the camera and turns the phone to landscape. The host taps **Start match**.

### Controls (phone held sideways)
- **FIRE** (right thumb): hold for automatic weapons, tap for semi-automatic ones.
- **AIM** (left thumb): tap to toggle, or hold and release.
- **RELOAD** and **SWAP** (primary / pistol / power weapon).
- **Grenades** (frag, smoke, flash, EMP) fly at whoever is in your sights.
- **II** pauses the match for everyone. Use it whenever someone needs to walk through.
- **Move and resize the buttons:** Settings → *Controls layout*, or *Edit controls* in the pause menu. Drag any control, pinch or use the slider to resize it, and set how see-through the buttons are. Saved on that phone.
- **Supply drops:** point the camera at the floor to collect. With the map on, walk to the crate first.

### Modes
Free-for-All · Team Deathmatch · Duel (best of 5 rounds) · Last One Standing · King of the Hill (hill zone with map on, crown without) · Juggernaut · Squad Revive · Infection.

### Who can be hit
- **Scanned players only** (default): bystanders are always safe. In teams, allies are tagged blue and can't be hit unless friendly fire is on.
- **Anyone in the sights (1 v 1 only)**: no scan needed. Only use it when nobody else is around.
- **Hit confirmation: Relaxed / Normal / Strict.** If hits are missed, use Relaxed. If a bystander dressed like a player gets tagged as that player, use Strict. For 5 or more players, print the badges: they make everyone easy to tell apart.

## Testing on this PC

```powershell
node tools\serve.js 8092
```
Open `http://localhost:8092/play.html?local&sim&auto=host&name=Ravi` in one tab and `http://localhost:8092/play.html?local&sim&join=CODE&auto&name=Priya` in another (use the code the first tab shows). `?local` links the tabs inside the browser and `?sim` replaces the camera with simulated people, including one bystander. Add `tv.html?local&watch=CODE` for the TV.

Simulator keys: **Space** fire, **Shift** aim, **R** reload, **Q** swap, **1–4** grenades, **F** scan the floor, **arrows** turn, **Tab** scoreboard, **P** pause.

## Known limits
- **Not yet tested on real phones.** The simulator checks the full game loop. Real-camera thresholds (scan matching, distance) may need tuning after the first real match.
- Outdoors on mobile data, two phones on different networks sometimes cannot connect directly (carrier NAT). One phone's hotspot for everyone fixes it.
- GPS is about 3–10 m accurate in open sky and poor indoors. Keep the location map off indoors.
- iPhones: no vibration, no torch control. Motion permission is requested on the first tap.
