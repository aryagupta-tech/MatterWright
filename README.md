# MatterWright

Describe a small device in your own language. Get a circuit board, a case and working firmware that have been checked by real engineering tools, and press its buttons in the browser before anyone builds it.

![The studio running a design's compiled firmware in the browser](docs/media/x1-try-it.png)

Built for the [Sarvam year-end hackathon](https://www.sarvam.ai/year-end-hackathon), open initiative track.

## What it does

> மேசைக்கு நான்கு பொத்தான்கள், ஒரு சுழல் குமிழ், ஒரு சிறிய திரை கொண்ட கருவி வேண்டும்.
> "I want a desk device with four buttons, a knob and a small screen."

1. Sarvam models read the request and turn it into requirements. Each one shows the words it came from, or is marked as an assumption.
2. Ordinary code, not a model, finds designs that fit, from parts whose datasheets have been checked. It explains the ones that do not.
3. KiCad draws and routes the board. CadQuery models the case. The Pico SDK compiles the firmware. All three come from one design document, so they cannot disagree.
4. Separate checkers measure the results: electrical and board rules, copper against the design, collisions and wall thickness in the case, circuit simulation, and the compiled firmware running on an emulated chip.
5. You change it by chat, voice or direct controls. You see what a change does to cost, size and files before you accept it, and only what depends on it is rebuilt.
6. You download a KiCad project, Gerbers, STEP, STL, UF2 firmware, source code and the evidence.

The model proposes. It never approves. A failed, missing, old or simulated result keeps the design locked, and a person has to release it.

**It has limits.** It designs USB-powered desk controllers, sensor displays, environment monitors and light accessories. Nothing it made has been physically built yet: "Design checked" means the digital checks passed. See [what works and what does not](docs/LIMITATIONS.md).

## Try it

You need Docker with Compose, about 5 GB of memory for containers and 8 GB of disk.

```sh
git clone https://github.com/aryagupta-tech/MatterWright && cd MatterWright
cp .env.example .env          # optional: put your SARVAM_API_KEY in it
docker compose up --build
```

Open <http://localhost:3000> and pick an example, or type your own. No account is needed.

**Without a key** it runs offline and says so. English requests are read with built-in rules; the board, case, firmware and checks are the same real tools.

## How Sarvam is used

| Model | Job | Why this one |
| --- | --- | --- |
| Sarvam 105B | Turns a request into requirements, a change message into edits, a datasheet page into values | Strict JSON output, good with Indian context |
| Prism | Yes or no: is this a weapon, a medical device, a hidden recorder? Which kind of device is it? | A probability per answer, for a fraction of a paisa |
| Sarvam-Translate | 22 Indian languages to and from English | Best on native scripts in our tests ([results](bench/results/translation.json)) |
| Mayura | Indian languages typed in Latin letters | Handles "mujhe paanch button chahiye" |
| Saaras | Spoken requests and changes | |
| Bulbul | Reads replies aloud | |
| Dictate | Spoken bench notes, with the measured number picked out | |
| Document AI | Reads component datasheets for a person to review | |
| Embeddings | Finds parts by meaning when words do not match | |

All calls go through [one gateway](packages/ai/src/gateway.ts). It validates every answer, caches by content, keeps a budget and records the cost. It never replaces a failed call with a made-up answer. A design costs well under one rupee of AI.

## Results

The [held-out benchmark](bench/results/requests.md) and the [live failure drills](bench/results/drills.json) keep their misses in the record.

## How it is built

[Architecture](docs/ARCHITECTURE.md) · [Hardware IR](docs/HARDWARE-IR.md) · [Checks and release gates](docs/VERIFICATION.md) · [API for agents](docs/API.md) · [Part catalog](docs/CATALOG.md) · [Security](docs/SECURITY.md) · [Running and deploying](docs/DEPLOYMENT.md) · [Limitations](docs/LIMITATIONS.md)

## Development

Node 24 or newer runs the TypeScript directly.

```sh
npm ci
npm run typecheck
npm test                      # unit, integration, isolation, recovery, real firmware in the emulator
docker compose up -d
npm run test:e2e              # the studio in Google Chrome, with real engines
node scripts/drills.ts        # breaks things on purpose: killed engines, bad walls, faked tests
npm run bench                 # held-out requests; uses a little Sarvam credit
```

`workers/*/test.sh` tests each engine in its container.

## Licence

MIT. Part data, footprints and tools keep their own licences, listed in the [catalog document](docs/CATALOG.md#licensing).
