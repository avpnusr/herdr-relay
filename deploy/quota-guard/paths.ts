// The repo stub: no baked paths, so the guard registers nothing when loaded straight from the repo.
// deploy/quota-guard/install.sh generates the installed copy with three ABSOLUTE paths.
export const PATHS: { readonly claude: string; readonly ollama: string; readonly settings: string } | undefined = undefined;
