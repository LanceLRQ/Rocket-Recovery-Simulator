# TouchdownLab — Spacecraft Landing & Recovery Simulator

<p align="center">
  <a href="./README.md">中文</a> · <strong>English</strong> · <a href="https://rocket.hutao.wiki/"><strong>Live Demo</strong></a> · <a href="https://lancelrq.github.io/TouchdownLab/">GitHub Pages Mirror</a>
</p>

<p align="center">
  <a href="./LICENSE"><img alt="License: GPL-3.0" src="https://img.shields.io/badge/License-GPLv3-blue.svg" /></a>
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178C6.svg" />
  <img alt="Three.js" src="https://img.shields.io/badge/Three.js-WebGL2%20HDR-000000.svg" />
  <img alt="Zero Framework" src="https://img.shields.io/badge/Frontend-Zero%20Framework-2ea44f.svg" />
  <a href="https://edgeone.ai"><img alt="Hosted on Tencent EdgeOne Makers" src="https://img.shields.io/badge/Hosted%20on-EdgeOne%20Makers-0052D9.svg" /></a>
</p>

<p align="center">
  <img src="./docs/images/lobby-cz10b.webp" alt="TouchdownLab lobby — Long March 10B at Hainan Commercial Space Launch Site LC-2" width="100%" /><br />
  <sub>Mission Lobby Showcase · Long March 10B at Hainan Commercial Space Launch Site LC-2</sub>
</p>

<table>
  <tr>
    <td align="center" width="50%">
      <img src="./docs/images/tianwen2-sampling.webp" alt="Tianwen-2 co-rotating descent over tumbling asteroid 2016 HO3 with tumble inset and mechanics guides" width="100%" /><br />
      <sub>Tianwen-2 · Co-Rotating Descent at Asteroid 2016 HO3 &amp; Non-Principal-Axis Tumble Inset</sub>
    </td>
    <td align="center" width="50%">
      <img src="./docs/images/cz10b-net-catch.webp" alt="Long March 10B offshore net capture on Linghangzhe" width="100%" /><br />
      <sub>Long March 10B · Offshore net capture on Linghangzhe</sub>
    </td>
  </tr>
  <tr>
    <td align="center" colspan="2">
      <img src="./docs/images/superheavy-liftoff.webp" alt="Super Heavy 33-Raptor methalox liftoff from Starbase" width="70%" /><br />
      <sub>Super Heavy · 33-Raptor methalox liftoff</sub>
    </td>
  </tr>
</table>

TouchdownLab simulates reusable rocket recovery on Earth and touch-and-go sampling at asteroid 2016 HO3 (469219 Kamoʻoalewa). Its **9 vehicles and 16 profiles** cover 13 Earth recovery missions across Falcon 9, Falcon Heavy, Super Heavy, Starship, New Glenn, New Shepard, Zhuque-3, and Long March 10B, plus 3 deep-space missions for Tianwen-2 (34 m touch-and-go sampling, 300 m descent rehearsal, and a 4-hour 548-frame pose reconstruction replay).

**It is about closed-loop guidance, not scripted animation.** Every trajectory is integrated in real time with 6-DOF variable-mass rigid-body dynamics, multi-phase closed-loop guidance and attitude control, actuator rate/saturation limits, and a live decision log that exposes *why* the guidance computer commands every maneuver at every cycle—zero scripts, zero keyframes.

> [!WARNING]
> **AI Generation & Simulation Disclaimer**: This simulator was built with AI assistance and generation throughout. All equations of motion, propulsion and aerodynamic models, guidance/control laws, and terrain elevations use engineering simplifications and numerical approximations based on public literature and reporting. **Simulation data do not represent real spaceflight environments, actual tracking/telemetry, or internal rocket design parameters. This project makes no guarantee of accuracy or engineering suitability and is not suitable for real aerospace engineering design, safety assessment, or operational decisions; it is provided "AS IS" at the user's own risk.** See [NOTICE.md](./NOTICE.md) for the full disclaimer, third-party trademark/livery IP notice, and third-party component licenses.

---

## Quick Start

```bash
pnpm install
pnpm dev          # Listens on 0.0.0.0:5180 by default (local & LAN access)
```

> Requirements: Node.js ≥ 20, pnpm ≥ 10 (`packageManager` is pinned to pnpm). See [.env.example](./.env.example) for optional `VITE_HO3_MEDIA_BASE_URL` (external static bucket such as Cloudflare R2 for optional 4h comparison packs; when unset, zero remote requests are made and the UI falls back cleanly to 3D model view + local MP4 drag-and-drop).

Common commands:

```bash
pnpm dev          # Start dev server (http://localhost:5180)
pnpm test         # Run full unit & trajectory test suite (Vitest)
pnpm typecheck    # Strict TypeScript check
pnpm build        # Typecheck + production bundle
pnpm preview      # Preview production build
```

---

## Supported Vehicles & Mission Profiles

<table>
  <tr>
    <td align="center" width="11.1%"><img src="./src/assets/vehicles/falcon9.svg" alt="Falcon 9 Block 5" height="86" /><br /><sub><strong>Falcon 9</strong><br />Kerolox · RTLS/ASDS</sub></td>
    <td align="center" width="11.1%"><img src="./src/assets/vehicles/falcon-heavy.svg" alt="Falcon Heavy" height="86" /><br /><sub><strong>Falcon Heavy</strong><br />27-Engine · 4 Profiles</sub></td>
    <td align="center" width="11.1%"><img src="./src/assets/vehicles/super-heavy.svg" alt="Super Heavy" height="86" /><br /><sub><strong>Super Heavy</strong><br />Methalox · Tower</sub></td>
    <td align="center" width="11.1%"><img src="./src/assets/vehicles/starship.svg" alt="Starship" height="86" /><br /><sub><strong>Starship</strong><br />Methalox · Entry</sub></td>
    <td align="center" width="11.1%"><img src="./src/assets/vehicles/new-glenn.svg" alt="New Glenn" height="86" /><br /><sub><strong>New Glenn</strong><br />Methalox · Hover ASDS</sub></td>
    <td align="center" width="11.1%"><img src="./src/assets/vehicles/new-shepard.svg" alt="New Shepard" height="86" /><br /><sub><strong>New Shepard</strong><br />Hydrolox · Dual VTVL</sub></td>
    <td align="center" width="11.1%"><img src="./src/assets/vehicles/zhuque3.svg" alt="Zhuque-3" height="86" /><br /><sub><strong>Zhuque-3</strong><br />Methalox · Land</sub></td>
    <td align="center" width="11.1%"><img src="./src/assets/vehicles/cz10b.svg" alt="Long March 10B" height="86" /><br /><sub><strong>Long March 10B</strong><br />Kerolox · Net Catch</sub></td>
    <td align="center" width="11.1%"><img src="./src/assets/vehicles/tianwen2.svg" alt="Tianwen-2" height="86" /><br /><sub><strong>Tianwen-2</strong><br />Asteroid 2016 HO3</sub></td>
  </tr>
</table>

| Vehicle | Mission ID | Launch / Entry | Recovery Mode & Target | Highlights |
|---|---|---|---|---|
| **Falcon 9 Block 5** | `F9_RTLS` | LC-39A | Return to Launch Site (LZ-1) | 9× Merlin 1D, titanium grid fins, folding carbon-fiber landing legs, hoverslam landing |
| **Falcon 9 Block 5** | `F9_ASDS` | LC-39A | Autonomous Spaceport Drone Ship | Downrange ocean recovery, automated barge placement, animated ocean waves & deck touchdown |
| **Falcon Heavy** | `FH_TRIPLE` | LC-39A | Dual Side RTLS (LZ-1 / LZ-2) + Core ASDS (OCISLY) | 27× Merlin 1D coupled ascent, center-core throttle bucket, 3 independent 6-DOF closed-loop recoveries, natural staggered twin landings & double sonic booms |
| **Falcon Heavy** | `FH_EXPENDABLE_CORE` | LC-39A | Dual Side RTLS (LZ-1 / LZ-2) + Expendable Core | Higher-payload profile (46 t); stripped expendable center core burns to depletion while both side boosters land at LZ-1 / LZ-2 |
| **Falcon Heavy** | `FH_TRIPLE_ASDS` | LC-39A | Triple Offshore ASDS (ASOG / OCISLY / JRTI) | Three-barge curvature-aligned Atlantic placement solver with independent offshore landings for all three cores |
| **Falcon Heavy** | `FH_DUAL_ASDS_EXPENDABLE` | LC-39A | Dual Side ASDS (ASOG / JRTI) + Expendable Core | Maximum-payload profile (54 t); dual-barge placement solver, dedicated deck camera + PiP framing, and planned expendable core |
| **Super Heavy** | `SH_CATCH` | Starbase Pad | Mechazilla Tower Catch | 33× Raptor (3/10/20 rings), V-truss hot-stage ring, serrated grid fins, chopstick catch criteria |
| **Starship** | `SHIP_CATCH` | Entry Interface (EI) | Reentry → Belly Flop → Flip → Tower Catch | 3× RVac + 3× Raptor SL, 4 aero flaps, heat-flux/g-load monitoring, single-tower arm catch |
| **New Glenn 7×2** | `NG_ASDS` | Cape Canaveral LC-36 | Offshore Landing on LPV1 *Jacklyn* | 7× BE-4 methalox engines, 2 aft strakes + 4 fixed-mount articulated forward aero fins, 6 hydraulic landing legs, off-barge 3-engine braking → single-engine hover & lateral translation onto deck |
| **New Shepard** | `NS_SUBORBITAL` | West Texas Corn Ranch | Booster VTVL Pad + Capsule Parachute Dual Recovery | Single BE-3PM hydrolox (18% deep throttle), ring fin + 8 drag brakes, no-flip suborbital VTVL, reusable multi-stage chute engine + retro-cushion capsule, and dual-body director view |
| **Zhuque-3 (ZQ-3)** | `ZQ3_RTLS` | Jiuquan LC-96B | Return to Launch Site (Jiuquan Pad) | 9× TQ-12A methalox engines, stainless-steel hull, grid fins, faceted folding landing legs |
| **Zhuque-3 (ZQ-3)** | `ZQ3_DOWNRANGE` | Jiuquan LC-96B | Downrange Land Recovery (Minqin Pad) | Gobi desert terrain, 60 m × 60 m concrete landing pad, downrange entry & landing gear deploy |
| **Long March 10B (CZ-10B)** | `CZ10B_NET_CATCH` | Hainan Commercial Space Launch Site LC-2 | Downrange net capture on Linghangzhe in the South China Sea | Platform placement solver, cable cinching, four latching hooks, and damped suspension |
| **Tianwen-2** | `TW2_SAMPLING` | 34 m above 2016 HO3 | Co-rotating descent, contact sampling, and ascent | 6-DOF tumbling-site guidance, boom compression, sample mass, and solar-array clearance monitoring |
| **Tianwen-2** | `TW2_REHEARSAL_300M` | 300 m above 2016 HO3 | Descend via 100 m and 34 m, turn back at 3.6 m | Full non-contact descent rehearsal (up to `256×` warp with timeline alarms) |
| **Tianwen-2** | `TW2_REHEARSAL_REPLAY` | 2026-11-20 Rehearsal (4h) | 548-frame reconstructed pose 4-hour replay | Scrubbable 4h timeline, attitude-matched 3D Model View, tumble inset, up to `512×`, local MP4 / optional external R2 comparison |

---

## Key Features

- **Asteroid Sampling & 4h Pose-Reconstructed Replay** builds on Zhuoxiao's MIT-licensed 2016 HO3 polyhedral shape, non-principal-axis tumbling reference, and 548-frame pose index. Six-degree-of-freedom guidance tracks a moving surface target, paired with single-WebGL-context offscreen **3D Model View**, **Tumble Inset**, granular **Mechanics Guides Legend** (inertial/body-fixed trajectory, LOS, Sun vector, angular momentum `L`, body axes, and target zone), scrubbable 4h timeline, and local MP4 drag-and-drop or optional external comparison media (`VITE_HO3_MEDIA_BASE_URL`). Switch among chase, body-fixed, navigation, sampler, selfie, and split views with keys `1–6`.

### 1. Deterministic 6-DOF Physics & Multi-Phase Closed-Loop GNC

- **Bitwise Reproducible**: No `Math.random()`, no wall-clock dependence—identical configurations produce bitwise-identical runs. Executed in a dedicated Web Worker with fixed-rate scheduling (200 Hz RK4 physics, 100 Hz control, 10 Hz guidance, 20 Hz telemetry; guidance steps up to physics rate below 20 m altitude).
- **Hoverslam / Suicide Burn**: Because Falcon 9 and Zhuque-3 have a thrust-to-weight ratio greater than 1 even at minimum single-engine throttle, hovering is physically impossible. The guidance computer solves the unique ignition instant online via bisection and combines ZEM/ZEV optimal energy guidance, terminal throttle bisection, and touchdown cutoff.
- **Five-Phase Closed-Loop Guidance**:
  - **Ascent**: Gravity turn, Max-Q throttle bucket, axial g-limit, and backward MECO propellant budget planning
  - **Boostback**: Impact-point prediction with secant solver for burn duration and azimuth
  - **Entry**: 1D bisection for target entry velocity with peak dynamic-pressure protection (plus heating, g-load, and L/D flap trim for Starship)
  - **Aero Descent**: Grid-fin / aero-flap trim feedforward and lateral miss-distance correction
  - **Powered Descent & Capture** uses ZEM/ZEV optimal guidance and online ignition bisection, with touchdown, tower-arm catch, or net-catch criteria for each mission.
- **Multi-Worker Monte Carlo Dispersion & Telemetry Export**: Parallel Web Worker pool batch dispersion sweeps (wind, dry mass, thrust, entry dispersion) for all 5 single-booster vehicles with bitwise-identical seeded aggregation, landing scatter statistics, and JSON/CSV telemetry export (multi-booster Falcon Heavy Monte Carlo is not yet enabled).

### 2. 100% Procedural Three.js 3D Visualization

- **Procedural Models and Liveries** use Three.js `BufferGeometry` and Canvas textures for vehicles, sites, and recovery facilities. The distant Earth view uses NASA Blue Marble imagery.
- **Detailed Vehicle Modeling**:
  - Dedicated pristine factory liveries with an optional **Sooty Livery (Easter Egg)** toggle in view settings (including Falcon 9 leg-shadow masking and Zhuque-3 stainless/painted aft skirt details)
  - Vehicle-specific grid fins, folding/deploying A-frame landing legs with telescoping struts, Merlin 1D / Raptor engine clusters, hot-stage ring, chines, heat-shield tiles, and aero flap hinge covers
  - Long March 10B has a seven-engine layout. Four hooks latch onto the cinching cable grid during recovery, and a second-order spring–damper model drives the animation as the suspended booster settles.
  - The Long March 10B and Zhuque-3 specifications support additional vehicle variants with different fairing and stack dimensions.
- **WebGL2 + HDR Post-Processing & Procedural Audio** includes MSAA, 4-mip Dual-Kawase Bloom, AgX tone mapping, on-demand tracking shadows, single-pass 3-layer cumulus clouds, propellant-coded methalox blue / kerolox yellow plumes with logarithmic high-altitude vacuum expansion, launch/impact particles, ocean wave normals, and synthesized engine roar, double sonic booms, and multi-booster spatial audio. Supports live day/night lighting, High Quality / Balanced rendering, and **10 flight camera modes** (7 standard modes: Chase / Onboard / Pad / Orbit / Split / Tower or Recovery Platform / Entry, plus 3 Falcon Heavy modes: Director + PiP / Twin Pad / Tri-Split).

### 3. Aerospace Broadcast UI (Bilingual ZH / EN)

- **Full-Width Broadcast Footer & MechJeb-Style Auto-Warp** includes playback controls (Start / Pause / Single-Step +0.5 s / Reset / `0.25×–16×` Earth speeds and up to `512×` deep-space speeds), mission event arc (or 4h replay chart), post-flight quick actions, and camera selection. Enabling **Auto-Warp** automatically accelerates across long coasts, smoothly steps down before upcoming alarm milestones into a timed observation window (with countdown toast, one-click `Skip wait`, and terminal-phase hold protection), and immediately yields control on any manual speed change.
- **Right Engineering Panel (4 Tabs)**:
  - **Propulsion**: Live engine cluster diagram, thrust/TWR, throttle, propellant & RCS status
  - **Guidance**: Impact/ZEM radar, `t_go`, ZEM/ZEV, ignition margin, side-by-side pitch/AoA gauges, dynamic pressure `q`, Mach number, and control surfaces, with a header shortcut to the full decision log
  - **Charts**: Altitude profile, speed–altitude suicide-burn boundary, throttle history, and dynamic pressure (plus reentry heat flux and g-load for Starship), with compact bottom JSON/CSV telemetry exports
  - **Settings**: Timeline alarms, camera mode, render quality, night lighting, camera shake, sooty livery toggle, and engine audio volume
- **HUD Layers & Custom Keybindings**: The top-bar Layers menu controls every overlay (with left-side Flight Controls (`F`) and right-side Guidance Telemetry (`G`) hidden by default for a clean 3D view; Guidance Telemetry automatically shifts below the Director PiP when active), alongside Clean View (`H`) and rebindable keyboard / Xbox gamepad controls inside the Guide modal.
- **Tools Menu, Avionics Ghost Buttons & Vector Wordmark**: Features low-glare deep-space avionics ghost controls, unified dark frosted dropdowns, and a zero-flash inline SVG brand wordmark. The top-bar Tools menu gathers three dedicated frosted-glass modals—**Parameters**, **Monte Carlo** (parallel worker-pool scatter & statistics with background persistence and single-run replay), and **Decision Log** (active-phase filters, saturated-only toggle, keyword search, and `L` shortcut)—plus one-click live switches for **Day/Night Lighting** and **High Quality / Balanced**. The interface switches seamlessly between Chinese and English with self-hosted offline fonts.

---

## Architecture

Strict one-way layered dependencies: `guidance/` and `control/` **never import `physics/`** (guidance relies solely on its own predictor, never ground-truth physics), and `render/` **never imports `physics/`, `guidance/`, or `sim/`**.

```text
src/
├── core/       Math (vectors/quaternions/solvers) · RK4 integrator · constants · site definitions
├── physics/    US1976 atmosphere · J2 gravity · aerodynamics · variable-mass rigid body · frames
├── vehicle/    Vehicle specs & variants · engines/gridfins/flaps/RCS/actuators · state machine · mission registry
├── guidance/   Ascent · boostback · entry · aero descent · landing/catch · online trajectory predictor
├── control/    Attitude control · control allocation (TVC / grid fins / flaps / RCS) · throttle
├── sim/        Simulation runner · Web Worker · telemetry · Monte Carlo · tower and net catch · export
├── render/     Three.js scene · procedural vehicle models & liveries · plumes/particles/world · cameras
├── ui/         Broadcast HUD · event arc · engineering panel · engine diagram · charts · standalone modals
└── app/        Application bootstrap, routing & state coordination
```

`src/` contains **218 TypeScript source files (~58.2k lines) and 142 test files (~32.6k lines, 1,953+ automated tests)**. The project uses `strict` mode with zero frontend framework dependencies. Asteroid physics, 3D scene, and rehearsal data are strictly lazy-loaded with zero impact on the Earth entry bundle.

---

## Known Boundaries & Documentation

- All physical, propulsion, and aerodynamic parameters are simplified engineering approximations from public sources; payload margins and extreme crosswind landing attitudes differ from real operational vehicles.
- High-detail terrain surrounds the launch and recovery sites. The distant globe uses satellite imagery with a procedural fallback.
- Detailed design specs, engineering notes, and verification reports live in [`docs/`](./docs/README.md) (primarily in Chinese):
  - [docs/01–05](./docs/README.md): Vehicle parameters, flight profiles, GNC algorithms, and system architecture
  - [docs/06-open-issues.md](./docs/06-open-issues.md): Engineering lessons learned and known boundaries
  - [docs/12-render-modernization.md](./docs/12-render-modernization.md): Rendering pipeline and HDR visual design
  - [docs/13-starship-tower-catch.md](./docs/13-starship-tower-catch.md): Super Heavy & Starship tower catch modeling and verification
  - [docs/15-falcon-heavy-multi-booster.md](./docs/15-falcon-heavy-multi-booster.md): Falcon Heavy multi-booster recovery, multi-barge solver & broadcast director design
  - [docs/16-new-glenn-recovery.md](./docs/16-new-glenn-recovery.md): New Glenn 7×2 parameter calibration, off-barge hover-translate guidance, LPV1 *Jacklyn* & LC-36 modeling

---

## A Few Personal Notes

This project began on August 19, 2026, the day Zhuque-3 achieved its first successful booster recovery. On a whim, I asked Claude to look up public references on Falcon 9 and build a recovery simulator anyone could open straight in a browser.

Most of the research and coding has been driven autonomously by AI. I hope this little tool shares some spaceflight knowledge and lets more people experience the beauty of engineering and science firsthand. It certainly still has rough edges—if you spot an issue, feel free to open one or send a PR to help improve it.

Whether it is China or the United States, a commercial startup or a national agency, successfully recovering an orbital rocket is a remarkable achievement in its own right. Every technology has its pioneers and those who follow, yet the progress ultimately belongs to all of humanity. Objective discussion is always welcome—please leave sarcasm and fanboy tribalism at the door.

## Contributing

Contributions, issues, and technical discussions are welcome! Whether you want to add new reusable vehicles or recovery profiles, refine GNC guidance and control algorithms, improve procedural Three.js modeling and visuals, or expand tests and bilingual documentation, feel free to open a Pull Request:

1. Fork the repository and create a feature branch (e.g. `feat/new-vehicle` or `fix/landing-guidance`)
2. Respect the layered architecture boundaries (`guidance/` and `control/` must not import `physics/`; `render/` must not import `physics/`, `guidance/`, or `sim/`)
3. Verify typechecks and tests pass before opening a PR:
   ```bash
   pnpm typecheck
   pnpm test
   ```
4. Open a Pull Request describing your changes and verification results

> **Contributing Guide & Licensing**: See [CONTRIBUTING.md](./CONTRIBUTING.md) for full guidelines and licensing terms. By opening a PR, you agree that your contribution is licensed under GNU GPL-3.0, subject to the Section 7 Unmodified Embedding & Display Exception and the free special-licensing policy for education, public outreach, and spaceflight organizations detailed in Section 2 of [NOTICE.md](./NOTICE.md).

---

## License, AI Disclaimer & Trademarks

- **License**: The original source code of this project is licensed under the [GNU General Public License v3.0 (GPL-3.0)](./LICENSE); derivative works must also be released under GPL-3.0 (preventing closed-source rebranding and resale).
- **Embedding Exception & Free Special Licensing** (see Section 2 of [NOTICE.md](./NOTICE.md)):
  - **Unmodified Embedding & Display Exception (GPL-3.0 Section 7)**: Spaceflight creators, classrooms, science museums, and organizations are welcome to record, livestream, self-host, or embed the unmodified build via `iframe` / WebView—provided all copyright, attribution, and disclaimer notices remain visible—without triggering GPL copyleft on the host system.
  - **Free Non-GPL Special Licensing**: Universities, non-profit exhibitions, and aerospace or commercial spaceflight organizations wishing to deeply integrate or customize modules inside closed-source systems may contact the author via GitHub to request a **free written non-GPL license**.
- **AI Assistance Disclosure**: This project was designed and built with AI assistance throughout (including Gemini 4 Neon, GPT 6.2 Astra, GPT 6.2 Sol, Claude Fable, and Claude Opus; special thanks to [@cycsics](https://github.com/cycsics/) for AI subscription support).
- **Engineering Safety Disclaimer**: Intended for spaceflight education, algorithm demonstrations, and technical discussion. **All models are simplified approximations with no guarantee of accuracy or engineering suitability, and are not suitable for real aerospace engineering design, safety assessment, or operational decisions; the software is provided "AS IS" without warranty of any kind.**
- **Trademarks & Liveries** belong to their respective owners. These include SpaceX and its vehicles, Blue Origin and New Glenn / LPV1 *Jacklyn*, LandSpace and Zhuque-3, CASC, CALT, CHINAROCKET, Long March 10B, Linghangzhe, Hainan Commercial Space Launch Site, Tianwen-2, and CNSA. The project has no official affiliation, authorization, sponsorship, or endorsement from those organizations. See [NOTICE.md](./NOTICE.md) and [THIRD-PARTY-LICENSES.txt](./public/THIRD-PARTY-LICENSES.txt).
- **Public Sources & Third-Party Open-Source Credits** include `exoplanet5/tianwen-2` (MIT License, 2016 HO3 shape and pose reconstruction), `three-globe` (MIT License), NASA Blue Marble, LandSpace, Xinhua, People’s Daily, CCTV News, China Pictorial, Wikipedia, HuijiWiki’s Satellite Wiki, Weibo contributors @空天逐梦 and @卡尔达瓦里希, and Bilibili creator @云上天镜SpaceLens. See [NOTICE.md](./NOTICE.md) for source links.
- **Hosting**: The primary live demo is hosted and accelerated by [Tencent EdgeOne Makers](https://edgeone.ai), with a fallback mirror on GitHub Pages.
