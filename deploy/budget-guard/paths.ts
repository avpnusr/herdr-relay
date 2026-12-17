// The repo stub: no baked paths, so the budget guard registers nothing when loaded straight from
// the repo. deploy/quota-guard/install.sh generates the installed copy with the ABSOLUTE state file
// path (the budget-state.json next to the claude usage file the exporter writes).
export const PATHS: { readonly state: string } | undefined = undefined;
