# <img src="apps/web/public/matterwright.svg" width="32" height="32" align="absmiddle" alt=""> MatterWright

Say what you want in your own language. Generate board and enclosure files, then try the compiled firmware in a browser emulator. Physical testing still requires a real prototype.

![The start page, with a box to describe a device and a desk controller to turn around](docs/media/start.png)

**Try it:** [matterwright.aryabuilds.online](https://matterwright.aryabuilds.online)

**Watch:** [the demo, 1 min 50 s](docs/media/matterwright-demo.mp4), from a request in Hindi to a finished design, then a change in Tamil. Narrated by Sarvam Bulbul

Built for the [Sarvam year-end hackathon](https://www.sarvam.ai/year-end-hackathon), open initiative track.

## From a sentence to a device

> மேசைக்கு நான்கு பொத்தான்கள், ஒரு சுழல் குமிழ், ஒரு சிறிய திரை கொண்ட கருவி வேண்டும்.
> "I want a desk device with four buttons, a knob and a small screen."

1. **Understand.** Sarvam models turn speech or text into requirements. Each one shows the words it came from.
2. **Choose.** You get designs that fit, from parts whose datasheets have been read, with size and cost in rupees.
3. **Build.** Freerouting routes the KiCad board. CadQuery models the case. Arm GCC builds the firmware with the Pico SDK. All three use one versioned design.
4. **Check.** Separate tools measure the results: electrical and board rules, copper against the design, fit and wall thickness in the case, circuit simulation, and the compiled firmware running on an emulated chip.
5. **Change.** Ask by chat, voice or direct controls. You see what a change does to cost, size and files before you accept it, and only what depends on it is rebuilt.
6. **Take it away.** Download a KiCad project, Gerbers, STEP, STL, UF2 firmware, source code and the evidence for every check.

On the live site a desk controller takes one to two minutes to build and check. A 44-key keyboard takes two to three.

![A 44-key keyboard running its compiled firmware in the browser](docs/media/keyboard-try.png)

![Dragging the controls and edges of a desk controller before rebuilding it](docs/media/edit-shape.png)

## What it makes

USB-powered desk controllers, keyboards and number pads of 20 to 60 mechanical keys, sensor displays, room monitors and light accessories. A desk controller can have up to 12 buttons or mechanical keys, 2 knobs, 6 lights, a small OLED screen, a temperature and humidity sensor, a light sensor and a buzzer. It can use any of five RP2040 boards, from Raspberry Pi, Seeed Studio, Waveshare, Adafruit and SparkFun. The full list is in [what it supports](docs/SUPPORT.md).

## Why you can trust the files

- **The AI proposes, engineering tools decide.** Models never draw circuits or approve anything.
- **Check the sources.** Parts have catalog evidence. Prices are dated estimates. Catalog comparisons are automated and still need human review.
- **Every result has evidence**: the tool, its version, what was measured and the limit it had to meet.
- **One failed, old or missing check keeps a design in draft.** Only an enrolled, qualified reviewer can approve a prototype package.
- **Unsafe requests are refused** with a reason and a safer idea, in the language you asked in.

## Run it

You need Docker with Compose, about 5 GB of memory for containers and 8 GB of disk.

```sh
git clone https://github.com/aryagupta-tech/MatterWright && cd MatterWright
cp .env.example .env          # put your SARVAM_API_KEY in it
docker compose up --build
```

Open <http://localhost:3000> and pick an example, or type your own. There is no sign-up.

It also starts without a key. English requests are then read with built-in rules, the studio says that AI is offline, and the board, case, firmware and checks are the same real tools.

## How Sarvam is used

| Model | Job |
| --- | --- |
| Sarvam 105B | Turns a request into requirements, a change message into edits, a datasheet page into values |
| Prism | Judges in one call whether a request is safe to design and what kind of device it is |
| Sarvam-Translate | 22 Indian languages to and from English |
| Mayura | Indian languages typed in Latin letters, like "mujhe paanch button chahiye" |
| Saaras | Spoken requests and changes |
| Bulbul | Reads replies aloud |
| Dictate | Spoken bench notes, with the measured number picked out |
| Document AI | Reads component datasheets for a person to confirm |
| Embeddings | Finds parts by meaning when the words do not match |

Text works in 23 languages and voice in 11. Use the globe beside the brief or in project chat to pick your input language. Type the first few letters of a language name to find it. Your browser remembers the choice.

All calls go through [one gateway](packages/ai/src/gateway.ts) that validates each answer, caches by content, keeps a budget and records the cost.

## Tested

The request benchmark used real engines and live Sarvam models on 26 December 2026. On 28 December the browser suite ran on the live site after its last update. On 29 December the unit and integration tests ran again from a fresh clone of this repository.

| What | Result |
| --- | --- |
| [Requests in many styles and languages](bench/results/requests.md) | 30 of 31 ended as expected, up from 23 on the [first full run](bench/results/first-full-run.md) |
| Prohibited requests | 5 of 5 refused with a safer idea |
| Requests in Indian languages | 5 of 5 became checked designs |
| [Offline drills on 27 December](bench/results/offline-audit.json) | 12 of 12 covering interrupted builds, failed checks, repairs, approval rules and isolation |
| [Spoken requests](bench/results/voice.json), synthetic speech | 5 of 5 languages understood |
| Automated tests | 262 of 262 passed from a fresh clone |
| Browser tests | 18 of 18 passed on the live site at `01d3aa3` |
| Electrical checks | 93 of 93 saved designs passed the updated checker, including 59 with I²C devices |

Read the [build review](docs/BUILD-REVIEW.md) for the scope of the tests and the remaining gaps.

## How it is built

[Architecture](docs/ARCHITECTURE.md) · [Hardware IR](docs/HARDWARE-IR.md) · [Checks and release gates](docs/VERIFICATION.md) · [API for agents](docs/API.md) · [Part catalog](docs/CATALOG.md) · [Security](docs/SECURITY.md) · [Running and deploying](docs/DEPLOYMENT.md) · [What it supports](docs/SUPPORT.md)

## Development

Node 24 or newer runs the TypeScript directly.

```sh
npm ci
npm run typecheck
npm test                      # unit, integration, isolation, recovery, real firmware in the emulator
docker compose up -d
npm run test:e2e              # the studio in Google Chrome, with real engines
node scripts/drills.ts        # local stack only, interrupts an engine and the API
npm run bench                 # requests in many styles and languages; uses a little Sarvam credit
```

`workers/*/test.sh` tests each engine in its container.

## Licence

MIT. Part data, footprints and tools keep their own licences, listed in the [catalog document](docs/CATALOG.md#licensing).
