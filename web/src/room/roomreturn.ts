// Where the Team Room was when the user left it for the terminals [lc67 C2-T4]: the session and the pane whose drawer was open (undefined: none).
// Memory only: never stored, never sent anywhere. RoomPage records it whenever its drawer opens or closes; the terminals frame reads it for the way back.
export interface RoomReturn { session: string; pane: string | undefined }

let ret: RoomReturn | undefined;

export function setRoomReturn(session: string, pane: string | undefined): void { ret = { session, pane }; }
export const getRoomReturn = (): RoomReturn | undefined => ret;
export function clearRoomReturn(): void { ret = undefined; }
