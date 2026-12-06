// The repo stub: no baked path, so the exporter falls back to ~/.cache/herdr-webui/claude-usage.json.
// deploy/quota-guard/install.sh generates the installed copy with the ABSOLUTE path the server reads.
export const PATHS: { readonly claude: string } | undefined = undefined;
