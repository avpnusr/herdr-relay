/// <reference types="vite/client" />

declare const __BUILD_ID__: string; // injected by web/vite.config.ts at every build
declare const __BUILD_COMMIT__: string | null; // injected by web/vite.config.ts: the 7-hex HEAD of the build, null when git failed. Read it behind `typeof __BUILD_COMMIT__ !== "undefined"` (the dev server and unit tests do not define it)
