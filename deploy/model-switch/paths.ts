// The repo stub: no baked path, so the model switch registers nothing when loaded straight from the repo.
// deploy/quota-guard/install.sh generates the installed copy with the ABSOLUTE socket directory
// (agent-links/ next to the claude usage file).
export const PATHS: { readonly links: string } | undefined = undefined;
