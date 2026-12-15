/** Liverpool's ESPN team ids, shared by the server and the web view. */
export const LIVERPOOL_IDS = { men: '364', women: '19971' } as const;

/** True for either Liverpool side's ESPN team id. */
export const isLiverpool = (teamId: string): boolean =>
  teamId === LIVERPOOL_IDS.men || teamId === LIVERPOOL_IDS.women;
