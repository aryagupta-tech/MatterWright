# Final submission answers

Ready to paste into the final form. The form itself is shared on the hackathon Discord. Left for you: name, registered email, Discord username and teammates.

## Links

- Live: https://matterwright.aryabuilds.online (no sign-up)
- Code: https://github.com/aryagupta-tech/MatterWright
- Demo video, 1 min 50 s: `docs/media/matterwright-demo.mp4`, or https://github.com/aryagupta-tech/MatterWright/blob/main/docs/media/matterwright-demo.mp4

## Project name

MatterWright

## Track

Open Initiative

## One line

Describe a small USB device in your own language and get its circuit board, case and working firmware.

## Problem statement

Making even a simple custom device, like a desk controller, a keyboard or a room monitor, takes circuit design, 3D modelling and firmware skills, each with its own expert tools. Students, makers and small workshops in India can say exactly what they need in Hindi or Tamil, but cannot get from that sentence to files they can build from.

## What it does

You describe the device by text or voice. MatterWright shows what it understood and which of your words each requirement came from, and offers designs with prices in rupees. It then makes a routed KiCad board, a printable case and compiled RP2040 firmware. Separate tools check each result, and you can press the keys in your browser with the real firmware running on an emulated chip. Ask for changes in any of 23 languages and see the effect on cost and size before anything is rebuilt. You can download every file.

## How Sarvam is used

- **Sarvam 105B** turns the request into structured requirements, turns change messages into edits, and pulls values out of datasheet pages.
- **Prism** judges whether a request is safe to design and what kind of device it is.
- **Sarvam-Translate** handles 22 Indian languages in both directions.
- **Mayura** handles Indian languages typed in Latin letters.
- **Saaras** takes spoken requests and **Bulbul** reads replies aloud, in 11 languages.
- **Dictate** takes spoken bench notes and picks out the measured number.
- **Document AI** reads component datasheets for a person to confirm.
- **Embeddings** find parts by meaning.

All calls go through one gateway, `packages/ai/src/gateway.ts`, which checks every answer, caches it, keeps a budget and records the cost.

## What makes it different

The AI proposes and engineering tools decide. Models never draw a circuit or approve one. Freerouting routes the board, CadQuery models the case, Arm GCC compiles the firmware, and separate checks measure the results. A failed or missing check keeps the design in draft. Unsafe requests, such as mains switches, are refused with a safer idea in the language you asked in.

## Results

- 30 of 31 benchmark requests ended as expected with real engines and live Sarvam models (26 December). The first full run got 23, and its misses were then fixed.
- 5 of 5 requests in Indian languages became checked designs, and 5 of 5 prohibited requests were refused.
- 18 of 18 browser tests passed on the live site (28 December), and 262 of 262 automated tests passed from a fresh clone (29 December).
- On the live site a desk controller takes one to two minutes, and a 44-key keyboard two to three.

All checks are digital, including the firmware running on an emulated chip.

## Quickest way to judge it

1. Open the live site and pick Hindi beside the box.
2. Paste: मुझे मेज़ के लिए चार बटन, एक नॉब और छोटी स्क्रीन वाला कंट्रोलर चाहिए
3. Choose "Build this" and wait about a minute.
4. Open "Try it" and press the keys.
5. Back in "Product", ask for a change in Tamil: ஆறு பொத்தான்களாக மாற்று, மூலைகளை இன்னும் வளைவாக்கு
