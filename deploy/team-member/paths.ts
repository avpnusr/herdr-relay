// The repo stub: no baked path, so the role extension registers nothing when loaded straight from the repo.
// deploy/quota-guard/install.sh generates the installed copy with the ABSOLUTE teams directory
// (~/.local/share/herdr-webui/teams) and the herdr-queue command the hand_in tool runs (~/.local/bin/herdr-queue).
export const PATHS: { readonly teams: string; readonly queue: string } | undefined = undefined;
