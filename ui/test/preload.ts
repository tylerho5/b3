import { Window } from "happy-dom";

const win = new Window({
  url: "http://localhost:6767",
  width: 1024,
  height: 768,
});

// Standard constructors that happy-dom lacks but testing-lib / React need
const ctors = [
  "SyntaxError", "TypeError", "Error", "RangeError", "ReferenceError",
  "URIError", "EvalError",
] as const;
for (const c of ctors) {
  (win as any)[c] = (globalThis as any)[c];
}

(globalThis as any).window = win;
(globalThis as any).document = win.document;
(globalThis as any).HTMLElement = win.HTMLElement;
(globalThis as any).HTMLInputElement = win.HTMLInputElement;
(globalThis as any).HTMLButtonElement = win.HTMLButtonElement;
(globalThis as any).HTMLDivElement = win.HTMLDivElement;
(globalThis as any).HTMLSpanElement = win.HTMLSpanElement;
(globalThis as any).HTMLAnchorElement = win.HTMLAnchorElement;
(globalThis as any).Event = win.Event;
(globalThis as any).CustomEvent = win.CustomEvent;
(globalThis as any).Node = win.Node;
(globalThis as any).Element = win.Element;
(globalThis as any).MouseEvent = win.MouseEvent;
(globalThis as any).KeyboardEvent = win.KeyboardEvent;
(globalThis as any).InputEvent = win.InputEvent;
(globalThis as any).getComputedStyle = win.getComputedStyle.bind(win);
(globalThis as any).requestAnimationFrame = (cb: FrameRequestCallback) =>
  setTimeout(cb, 0) as unknown as number;
(globalThis as any).cancelAnimationFrame = clearTimeout;
(globalThis as any).devicePixelRatio = 1;
(globalThis as any).matchMedia = () => ({
  matches: false,
  media: "",
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
});
(globalThis as any).ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
(globalThis as any).CSS = { supports: () => false, escape: (s: string) => s };
(globalThis as any).navigator = { userAgent: "bun-test", platform: "macOS" };
(globalThis as any).HTMLCanvasElement = win.HTMLElement;
(globalThis as any).CanvasRenderingContext2D = {};

// React 18 + Testing Library expect this flag to route state updates through act().
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
