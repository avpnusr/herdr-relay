// The repo stub: no baked paths, so the guard registers nothing when loaded straight from the repo.
// deploy/quota-guard/install.sh generates the installed copy with four ABSOLUTE paths (the fourth,
// radius, is optional so an older installed guard without it keeps working: never a switch TO radius).
export const PATHS: { readonly claude: string; readonly ollama: string; readonly settings: string; readonly radius?: string } | undefined = undefined;