// [lc41] The fixed exit codes (spec section 3): 0 ok; 1 refused or core failed;
// 2 usage or missing consent; 3 applied but a non-core feature or verification failed;
// 130 interrupted.
export const EXIT = { ok: 0, refused: 1, usage: 2, partial: 3, interrupted: 130 } as const;
