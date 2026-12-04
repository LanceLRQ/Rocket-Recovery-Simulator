# Rocket Recovery Simulator · 火箭回收三维仿真系统

<p align="center">
  <a href="./README.md">中文</a> · <strong>English</strong>
</p>

<p align="center">
  <a href="./LICENSE"><img alt="License: GPL-3.0" src="https://img.shields.io/badge/License-GPLv3-blue.svg" /></a>
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178C6.svg" />
  <img alt="Three.js" src="https://img.shields.io/badge/Three.js-WebGL2%20HDR-000000.svg" />
  <img alt="Zero Framework" src="https://img.shields.io/badge/Frontend-Zero%20Framework-2ea44f.svg" />
</p>

A browser-based **6-DOF physics simulation and 3D visualization system for reusable rocket recovery**. It covers **5 vehicles and 7 recovery missions** across Falcon 9 Block 5, Super Heavy, Starship, Zhuque-3 (ZQ-3), and Long March 10B (CZ-10B).

**It is about closed-loop guidance, not scripted animation.** Every trajectory is integrated in real time with 6-DOF variable-mass rigid-body dynamics, multi-phase closed-loop guidance and attitude control, actuator rate/saturation limits, and a live decision log that exposes *why* the guidance computer commands every maneuver at every cycle—zero scripts, zero keyframes.

> [!WARNING]
> **AI Generation & Simulation Disclaimer**: This simulator was built with AI assistance and generation throughout. All equations of motion, propulsion and aerodynamic models, guidance/control laws, and terrain elevations use engineering simplifications and numerical approximations based on public literature and reporting. **Simulation data do not represent real spaceflight environments, actual tracking/telemetry, or internal rocket design parameters. Use of any simulation algorithms, model parameters, or outputs from this project for real aerospace engineering design, commercial aerospace/engineering applications, safety assessment, or decisions is strictly prohibited. This project is solely for spaceflight education, algorithm demonstrations, and non-commercial technical discussion.** See [NOTICE.md](./NOTICE.md) for the full disclaimer and third-party trademark/livery IP notice.

---

## Quick Start

```bash
pnpm install
pnpm dev          # Listens on 0.0.0.0:5180 by default (local & LAN access)
```

> Requirements: Node.js ≥ 20, pnpm ≥ 10 (`packageManager` is pinned to pnpm).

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

| Vehicle | Mission ID | Launch / Entry | Recovery Mode & Target | Highlights |
|---|---|---|---|---|
| **Falcon 9 Block 5** | `F9_RTLS` | LC-39A | Return to Launch Site (LZ-1) | 9× Merlin 1D, titanium grid fins, folding carbon-fiber landing legs, hoverslam landing |
| **Falcon 9 Block 5** | `F9_ASDS` | LC-39A | Autonomous Spaceport Drone Ship | Downrange ocean recovery, automated barge placement, animated ocean waves & deck touchdown |
| **Super Heavy** | `SH_CATCH` | Starbase Pad | Mechazilla Tower Catch | 33× Raptor (3/10/20 rings), V-truss hot-stage ring, serrated grid fins, chopstick catch criteria |
| **Starship** | `SHIP_CATCH` | Entry Interface (EI) | Reentry → Belly Flop → Flip → Tower Catch | 3× RVac + 3× Raptor SL, 4 aero flaps, heat-flux/g-load monitoring, single-tower arm catch |
| **Zhuque-3 (ZQ-3)** | `ZQ3_RTLS` | Jiuquan LC-96B | Return to Launch Site (Jiuquan Pad) | 9× TQ-12A methalox engines, stainless-steel hull, grid fins, faceted folding landing legs |
| **Zhuque-3 (ZQ-3)** | `ZQ3_DOWNRANGE` | Jiuquan LC-96B | Downrange Land Recovery (Minqin Pad) | Gobi desert terrain, 60 m × 60 m concrete landing pad, downrange entry & landing gear deploy |
| **Long March 10B (CZ-10B)** | `CZ10B_NET_CATCH` | Hainan Commercial Space Launch Site LC-2 | Downrange net capture on Linghangzhe in the South China Sea | Platform placement solver, cable cinching, four latching hooks, and damped suspension |

---

## Key Features

### 1. Deterministic 6-DOF Physics & Multi-Phase Closed-Loop GNC

- **Bitwise Reproducible**: No `Math.random()`, no wall-clock dependence—identical configurations produce bitwise-identical runs. Executed in a dedicated Web Worker with fixed-rate scheduling (200 Hz RK4 physics, 100 Hz control, 10 Hz guidance, 20 Hz telemetry; guidance steps up to physics rate below 20 m altitude).
- **Hoverslam / Suicide Burn**: Because Falcon 9 and Zhuque-3 have a thrust-to-weight ratio greater than 1 even at minimum single-engine throttle, hovering is physically impossible. The guidance computer solves the unique ignition instant online via bisection and combines ZEM/ZEV optimal energy guidance, terminal throttle bisection, and touchdown cutoff.
- **Five-Phase Closed-Loop Guidance**:
  - **Ascent**: Gravity turn, Max-Q throttle bucket, axial g-limit, and backward MECO propellant budget planning
  - **Boostback**: Impact-point prediction with secant solver for burn duration and azimuth
  - **Entry**: 1D bisection for target entry velocity with peak dynamic-pressure protection (plus heating, g-load, and L/D flap trim for Starship)
  - **Aero Descent**: Grid-fin / aero-flap trim feedforward and lateral miss-distance correction
  - **Powered Descent & Capture** uses ZEM/ZEV optimal guidance and online ignition bisection, with touchdown, tower-arm catch, or net-catch criteria for each mission.
- **Monte Carlo Dispersion & Telemetry Export**: Batch dispersion sweeps (wind, dry mass, thrust, entry dispersion) with landing scatter statistics and JSON/CSV telemetry export.

### 2. 100% Procedural Three.js 3D Visualization

- **Procedural Models and Liveries** use Three.js `BufferGeometry` and Canvas textures for vehicles, sites, and recovery facilities. The distant Earth view uses NASA Blue Marble imagery.
- **Detailed Vehicle Modeling**:
  - Dedicated liveries and progressive reentry soot (including Falcon 9 leg-shadow masking and Zhuque-3 stainless/painted aft skirt details)
  - Vehicle-specific grid fins, folding/deploying A-frame landing legs with telescoping struts, Merlin 1D / Raptor engine clusters, hot-stage ring, chines, heat-shield tiles, and aero flap hinge covers
  - Long March 10B has a seven-engine layout. Four hooks latch onto the cinching cable grid during recovery, and a second-order spring–damper model drives the animation as the suspended booster settles.
  - The Long March 10B and Zhuque-3 specifications support additional vehicle variants with different fairing and stack dimensions.
- **WebGL2 + HDR Post-Processing** includes MSAA, Bloom, AgX tone mapping, tracking shadows, plumes and particles, layered clouds, and ocean wave normals. The simulator offers day and night lighting and **7 flight camera modes** (Chase / Onboard / Pad / Orbit / Split / Tower or Recovery Platform / Entry).

### 3. Aerospace Broadcast UI (Bilingual ZH / EN)

- **Full-Width Broadcast Footer** includes playback controls (Start / Pause / Single-Step +0.5 s / Reset / `0.25×–16×` speed), a mission event arc, and camera selection.
- **Right Telemetry Drawer (4 Tabs)**:
  - **Propulsion & Fuel**: Live engine cluster diagram, thrust/TWR, throttle, propellant & RCS status
  - **Guidance**: Active guidance phase, `t_go`, ZEM/ZEV magnitude, actuator saturation flags, and human-readable decision rationale
  - **Flight Charts**: Altitude profile, throttle history, dynamic pressure, and velocity-altitude suicide-burn boundary plot
  - **Timeline**: Nominal mission stages and event timestamps
- **Mission Setup & Decision Log** let you tune mission parameters and compute offshore platform placement in the lobby, then inspect guidance decisions in flight. The interface switches between Chinese and English.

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
├── ui/         Broadcast HUD · event arc · drawer · engine diagram · charts · decision log · modals
└── app/        Application bootstrap, routing & state coordination
```

`src/` contains **134 TypeScript source files (~36.6k lines) and 101 test files (~20.9k lines)**. The project uses `strict` mode and has no frontend framework dependencies.

---

## Known Boundaries & Documentation

- All physical, propulsion, and aerodynamic parameters are simplified engineering approximations from public sources; payload margins and extreme crosswind landing attitudes differ from real operational vehicles.
- High-detail terrain surrounds the launch and recovery sites. The distant globe uses satellite imagery with a procedural fallback.
- Detailed design specs, engineering notes, and verification reports live in [`docs/`](./docs/README.md) (primarily in Chinese):
  - [docs/01–05](./docs/README.md): Vehicle parameters, flight profiles, GNC algorithms, and system architecture
  - [docs/06-open-issues.md](./docs/06-open-issues.md): Engineering lessons learned and known boundaries
  - [docs/12-render-modernization.md](./docs/12-render-modernization.md): Rendering pipeline and HDR visual design
  - [docs/13-starship-tower-catch.md](./docs/13-starship-tower-catch.md): Super Heavy & Starship tower catch modeling and verification

---

## A Few Personal Notes

This project started on the day Zhuque-3 achieved its successful booster recovery (August 19, 2026). On a whim, I asked Claude to look up public references on Falcon 9 and build a browser-based recovery simulator.

The entire project was explored and developed autonomously by AI, consulting public technical documents and papers to construct the simulation. I hope it helps share spaceflight knowledge and lets more people appreciate the beauty of engineering and science.

I cannot guarantee that everything it built is completely accurate, so if you spot anything that falls short, feel free not only to open an issue, but also to submit a PR to improve it directly.

Finally, whether it is China or the United States, a private company or a national agency, successfully recovering an orbital rocket is a remarkable achievement in its own right. Every technology has its pioneers and those who follow, and in the end, what is achieved belongs to all of humanity. I hope everyone can view it objectively and keep discussions constructive—free of emotional attacks, sarcasm, or putting one side down to praise another.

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

---

## License, AI Disclaimer & Trademarks

- **License**: The source code of this project is licensed under the [GNU General Public License v3.0 (GPL-3.0)](./LICENSE); derivative works must also be released under GPL-3.0.
- **AI Assistance Disclosure**: This project was designed and built with AI assistance throughout (including Claude Opus 5.0, Claude Opus 5.5, GPT 6.2 Astra, GPT 6.2 Sol, and Gemini 4 Neon).
- **Disclaimer & Prohibition on Commercial/Engineering Use of Algorithms**: Provided solely for spaceflight education, algorithm demonstrations, and non-commercial technical discussion. **Use of any simulation algorithms, model parameters, or outputs from this project for commercial aerospace/engineering applications, real aerospace engineering design, safety assessment, or decisions is strictly prohibited.**
- **Trademarks & Liveries** belong to their respective owners. These include SpaceX and its vehicles, LandSpace and Zhuque-3, CASC, CALT, CHINAROCKET, Long March 10B, Linghangzhe, and Hainan Commercial Space Launch Site. The project has no official affiliation, authorization, sponsorship, or endorsement from those organizations. See [NOTICE.md](./NOTICE.md).
- **Public Sources & Imagery** include LandSpace, Xinhua, People’s Daily, CCTV News, China Pictorial, Wikipedia, HuijiWiki’s Satellite Wiki, and the Weibo contributors @空天逐梦, @卡尔达瓦里希, and @云上天镜SpaceLens. See [NOTICE.md](./NOTICE.md) for source links.
