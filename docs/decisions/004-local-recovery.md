# ADR 004 · Local audio storage and recovery

**Status** Proposed

## Problem

A disconnect or client crash can leave audio unacknowledged, duplicated or exposed on a shared laptop.

## Available options

Stream without buffering, keep everything until the meeting ends, or maintain a bounded local spool with per-chunk receipts.

## Recommended solution

Use a per-account spool and session journal. Write a temporary chunk, atomically rename it, then record sequence, offsets and digest. Reconcile orphaned files and journal entries after a crash. Compare with server receipts or retry immutable uploads. Revalidate identity and consent before sending. Require explicit action to restart capture. Delete acknowledged bytes per the retention decision.

## Trade-offs

A disk spool survives brief outages and adds sensitive files and recovery logic. On quota exhaustion, pause and show the gap.

## Risks

Evaluate OS-backed key storage and encryption before using real voices. On withdrawal block queued sends immediately. Offline withdrawal must reach the server before any resumed upload.
