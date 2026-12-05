# Smart Mute Detection

**Status** Accepted for the functional baseline. Implementation details and results are tracked separately.

The [approved Features specification, p. 4](../requirements/TraceMate-Features-2026-11-30.pdf#page=4) requires Smart Mute alongside manual controls.

## Problem

A conferencing mute button and a local microphone operate independently.

## Selected behavior

Combine local OS input checks, hardware silence, desktop-app controls and a Chrome/Edge extension for web calls. Recognize Arabic and English self-mute labels, ignore host controls, display the observed button text locally, and never take screenshots. Trust only the local adapter channel and test spoof rejection. Manual controls remain available and a manual pause cannot be cleared by a detector.

## Required platform coverage

Each cell tracks one required combination for FR-023. **Planned** means the adapter is still to be implemented. **Implemented** means the adapter exists and platform acceptance is pending. **Verified** requires a linked run with the relevant OS and app or browser versions, TraceMate revision and results in both modes. **Unsupported** records an evidenced compatibility limitation and requires a team decision on the affected requirement. It does not remove the combination from scope.

| Desktop client          | Windows | macOS   |
| ----------------------- | ------- | ------- |
| Zoom Desktop            | Planned | Planned |
| Microsoft Teams Desktop | Planned | Planned |
| Discord Desktop         | Planned | Planned |

| Web client          | Windows Chrome | Windows Edge | macOS Chrome | macOS Edge |
| ------------------- | -------------- | ------------ | ------------ | ---------- |
| Google Meet         | Planned        | Planned      | Planned      | Planned    |
| Microsoft Teams Web | Planned        | Planned      | Planned      | Planned    |
| Zoom Web            | Planned        | Planned      | Planned      | Planned    |
| Discord Web         | Planned        | Planned      | Planned      | Planned    |

Use the [platform test protocol](../TEST_STRATEGY.md#smart-mute-platform-verification). Default and Strict must satisfy their [separate mute policies](003-unknown-mute.md) on each required combination.

## Risks and open details

Windows Core Audio and UI Automation, macOS input volume and Accessibility, and the MV3 bridge need feasibility evidence for each supported combination. Aim for roughly half a second where feasible. Teams and Discord on macOS may take about two seconds per Features. Device silence is a hardware signal, never proof of conferencing mute.
