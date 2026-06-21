import { afterEach } from "bun:test";
import { cleanup } from "@testing-library/react";

// Testing Library auto-registers cleanup only with Jest/Vitest globals, not bun:test.
// Without this, rendered components are never unmounted between tests, so their effects
// (e.g. SessionCard's 1s ticker) keep firing and trigger "not wrapped in act()" warnings.
// Loaded as a second preload (after ./preload.ts) so the DOM globals exist before
// Testing Library's module is evaluated.
afterEach(cleanup);
