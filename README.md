# ChimeFlow

Voice fails. The message still lands.

ChimeFlow is an open-source workbench for teams building agentic conversations on AWS Communication Developer Services. You design a multi-step flow across Amazon Chime SDK voice, AWS End User Messaging (SMS and WhatsApp) and Amazon SES, break a carrier on purpose, and watch the failover, the guardrails and the exported payloads.

It is one static page. No build step, no dependencies, no network calls, and the same deterministic engine runs in the browser and under `node --test`.

## Demo

- [Open the live demo](https://aariv.xyz/chimeflow/)
- [Watch the demo video](https://youtu.be/3cT_ILXYH_Q)

Built for the AWS Communication Developer Services Agentic AI Partner Hackathon.

## What is in the page

**Failover bench.** Four fictional scenarios (clinic reschedule with nurse escalation, power outage dispatch, flight rebooking, high-value fraud verification). Set the recipient clock and time zone, then break any channel with a timeout, an undeliverable result or a carrier outage. An SVG sequence diagram shows every attempt on a millisecond axis, the retries, the failover edges and the human bridge, with a step list as the text version. Every blocked channel is shown with its reason.

**Message inspector.** Type an agent reply and see GSM-7 against UCS-2 encoding, extension characters that cost two units, segment boundaries (a two-unit character or an emoji pair never splits across segments), and cost per 10,000 sends from rates you edit. Luhn-verified card numbers, SSNs, phone numbers, emails, medical record numbers, labelled dates of birth, diagnosis codes, checksum-verified routing numbers and labelled account numbers are masked before the message is priced. A tester recognises STOP, UNSUBSCRIBE, CANCEL, END, QUIT and STOPALL, and the TCPA check applies an 8:00 AM to 9:00 PM recipient local time window using the IANA time zone.

**Call and message simulator.** Run a scenario as a live conversation. The keypad plays real DTMF tones by adding two sine waves (697, 770, 852 or 941 Hz plus 1209, 1336 or 1477 Hz) with the Web Audio API, and each digit branches a pure state machine. Free-text replies go through a keyword classifier with a 0.6 confidence gate, red-flag phrases such as "chest pain" escalate immediately, and two invalid digits escalate to a human bridge.

**Acoustics and tuning lab.** Five presets are expanded into partials and compared side by side: 12-TET equal temperament, just intonation (5-limit), Pythagorean tuning, quarter-comma meantone, and a struck free-free bar ringing in the flexural modes of the Euler-Bernoulli model (about 1, 2.76, 5.40, 8.93 times the fundamental, so it sounds like metal instead of a flute). Each preset reports exact cent deviation (`1200 * log2(f1/f2)`), Plomp and Levelt sensory roughness with a clearly labelled convenience consonance score, spectral centroid in Hz, RMS and peak crest factor in dB, and a zero-clipping headroom margin. SVG plots show the partial spectrum, a diverging cent-deviation chart and normalized amplitude envelopes. Synthesis runs at 16 kHz; partials above Nyquist are dropped and counted, never folded. The comparison exports as a JSON patch, a cent-table CSV or a markdown brief, all carrying an unkeyed SHA-256 digest over the canonical payload that the page can verify again after a paste. A `#cf=` URL hash bookmarks the exact comparator state, and a self-test panel re-runs the same checks the node suite runs, live in the page.

**AWS export.** Templates for the selected scenario built from the documented request shapes.

- `SpeakAndGetDigits` and `PlayAudioAndGetDigits` actions for a Chime SDK SIP media application
- `CallAndBridge` to a human agent
- `ModifyChimeMeetingAttendees` (the documentation allows `Mute` and `Unmute` only)
- AWS End User Messaging SMS `SendTextMessage` request (dry run, transactional)
- Amazon SES v2 `SendEmail` request
- `CreateSipMediaApplication` request
- A Node.js Lambda scaffold that walks the flow by received digits

Each template is checked against the required fields and value ranges in the AWS documentation before it is shown.

## Run it

```
python3 -m http.server 8000
```

Then open http://localhost:8000. Any static file server works. To run the tests:

```
npm test
```

The suite uses only `node:test`. There is nothing to install.

## Honest limits

- Latencies, per-attempt costs, the response delay and the SMS rates are editable planning fixtures. They are not measurements and not AWS list prices.
- The exporters have never been deployed or sent. They follow the request shapes in the AWS documentation and are checked structurally, not against a live account.
- The TCPA check is a conservative engineering rule, not legal advice. Which rules bind a given message depends on who is being contacted and why.
- The clinic, utility, airline and credit union are fictional. There are no customers, no telemetry and no testimonials.
- Redaction is pattern based. It misses a name written in a sentence.
- The channel identifiers keep the `PINPOINT_` prefix as stable names. The services are now AWS End User Messaging SMS and AWS End User Messaging Social, and the labels in the page say so.
- WhatsApp is modelled in routing and failover but has no exporter, because its request shape was not verified.
- The acoustics numbers are model outputs, not measurements. Roughness is the Plomp and Levelt sensory model on summed partial pairs; it says nothing about inharmonicity (which the deviation table reports separately) and it is not a perceptual guarantee. The struck bar scores zero roughness because no two modes share a critical band, not because metal is consonant.
- The SHA-256 patch digest is unkeyed tamper detection over the canonical JSON payload. It catches edits and bit flips; it is not a signature and proves no authorship.

## AI assistance disclosure

AI-assisted development tools were used during implementation and documentation. Aariv Patel directed the project, reviewed the output and made the final decisions.

## Files

| File | Purpose |
| --- | --- |
| `engine.js` | Deterministic engine, UMD for browser and Node |
| `signal.js` | DTMF synthesis and Goertzel analysis, UMD for browser and Node |
| `acoustics.js` | Tuning and material comparator, synthesis stats, SHA-256 patch export and bookmark codec, UMD for browser and Node |
| `app.js` | DOM wiring, SVG diagram, keypad and Web Audio |
| `index.html`, `styles.css`, `tokens.css` | Page, styles and design tokens |
| `tests/` | `engine.test.js`, `signal.test.js`, `acoustics.test.js`, `acoustics-dom.test.js`, `trace-analytics.test.js` and `dom-smoke.test.js` |
| `NOTES.md` | Build notes, doc checks and what was verified |
| `video/SUBMISSION.md` | Devpost copy and voiceover script |

## License

MIT. Fonts (Instrument Serif, Plus Jakarta Sans, JetBrains Mono) are self-hosted under the SIL Open Font License.
