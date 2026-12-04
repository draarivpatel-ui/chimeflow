# ChimeFlow Devpost Submission

- [Open the live demo](https://aariv.xyz/chimeflow/)
- [Watch the demo video](https://youtu.be/3cT_ILXYH_Q)
- [Read the source](https://github.com/draarivpatel-ui/chimeflow)

## Inspiration

Customer communication often depends on a chain of voice, messaging and email services. A failed carrier action is hard to reason about when the only artifacts are payload templates and scattered service documentation. ChimeFlow was built to make that failure behavior visible before any message is sent.

## What it does

ChimeFlow is a static browser workbench for designing and replaying fictional communication flows across Amazon Chime SDK voice, AWS End User Messaging SMS and WhatsApp, and Amazon SES. A user can break a channel, compare retries and failover on a timeline, inspect SMS segmentation and redaction, simulate keypad input with real tones, and export request templates plus a Lambda scaffold. A separate acoustics lab compares tuning systems and a struck bar model with exported, verifiable evidence. The new Run 30s Judge Demo button in the hero stages the just intonation, equal temperament and free bar comparison, reruns the live acoustics self tests, verifies the evidence digest, and summarizes the proof above the fold.

## How we built it

The project is vanilla HTML, CSS and JavaScript with no runtime dependencies and no network calls. The deterministic engine is shared by the page and the Node test suite. SVG is used for the timeline and plots, the Web Audio API produces keypad and comparison tones, and the exporters build payloads from documented request shapes. Rates, delays and costs stay editable because they are planning fixtures rather than measurements.

AI-assisted development tools were used during implementation and documentation. Aariv Patel directed the project, reviewed the output and made the final decisions.

## Challenges

The main challenge was keeping the simulation useful without overstating it. GSM-7 and UCS-2 segmentation has edge cases around extension characters and surrogate pairs. Redaction can catch structured personal data but cannot understand every sentence. Time zone aware quiet hours, deterministic failover and honest treatment of unverified WhatsApp export shapes all required explicit limits in the interface and the documentation.

## Accomplishments

ChimeFlow keeps scenarios deterministic, shows blocked channels with reasons, masks several categories of sensitive data before pricing, and marks exported payloads as structurally checked rather than deployed. The same engine runs in the browser and under Node tests. The acoustics lab also exports JSON, CSV and Markdown evidence with a tamper detection digest that can be verified again in the page.

## What we learned

A failover tool earns trust by showing its reasoning, not by hiding behind a single success state. Structural validation is useful, but it is not proof of delivery. Clear labeling of fixtures, fictional organizations and unverified integration paths is as important as the simulation itself.

## What's next

Validate the exporters against a controlled AWS environment, add a WhatsApp exporter only after its request shape is verified, and exercise the page on more browsers and devices. Future work could also compare the acoustic model with recorded measurements while keeping modeled and measured evidence separate.
