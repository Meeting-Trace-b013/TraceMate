# ADR 008 · Client–server communication

**Status** Proposed, then accepted as implemented on 2026-12-23 (below).

**Accepted as implemented on 2026-12-23 by the maintainer (DOC-15).** The behavior the code implements, including choices recorded below as proposed or needing team approval, is accepted. Anything below that the code does not implement is postponed beyond graduation with the [open decisions](README.md#open-decisions-and-implementation-follow-up).

## Problem

The desktop needs authenticated writes, repeatable chunk delivery and visible processing progress across unstable connections.

## Available options

Use versioned REST and polling, add a persistent event channel, or upload directly to private binary storage.

## Recommended solution

Extend the existing Fastify v1 API with authenticated HTTPS JSON, binary PUT per session and sequence, and status polling. Main owns tokens and network operations. Use bounded typed Electron IPC, checksums, server receipts and idempotency keys for retryable creations.

## Trade-offs

Polling and API-mediated binary traffic are simple to operate for two laptops. Increased traffic or larger jobs may later justify direct storage upload or push updates.

## Risks

A client timeout can occur after commit. Replay identical writes, reject conflicting payloads, enforce access on retries and bound upload sizes. Use the specified 24-hour JWT session and FLAC upload. LAN TLS, the worker delivery protocol, implementation limits and retry/key lifetimes await a design decision. Session media type describes the upload bytes. The speech worker's normalized input belongs to a different processing stage. [Audio formats by stage](../architecture/SYSTEM_ARCHITECTURE.md#capture-and-audio-formats)
