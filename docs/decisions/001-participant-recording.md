# ADR 001 · Participant-side recording

**Status** Accepted

## Problem

A reviewable timeline needs attributable audio from each consenting participant.

## Available options

Use one mixed recording from a shared device, or collect a separate track from each participant.

## Recommended solution

Each desktop captures its own microphone after explicit consent, tracks interruptions and uploads chunks to the central API. Processing runs asynchronously on the server and aligns tracks by meeting. A participant may attend without recording.

## Trade-offs

Separate tracks preserve their source and allow independent retries. They require per-device consent, storage and clock alignment.

## Risks

Headset bleed, lost devices and timing uncertainty can affect attribution or coverage. Acceptance covers the recording topology only.
