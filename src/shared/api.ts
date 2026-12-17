/** Types shared by the server `/api` routes and the web-view client. */

/** What the interactive post shows, stored as the post's postData. */
export type PostView =
  | { view: 'scoreboard' }
  | { view: 'match'; eventId: string; leagueSlug: string };

/** A team as shown on a match card. */
export type TeamLite = {
  id: string;
  name: string;
  abbr: string;
  /** Hex colour without '#', from ESPN. */
  color: string;
  score: string;
  /** ESPN says this side won, penalty shoot-outs included. */
  winner?: boolean;
};

/** One row on the scoreboard. */
export type MatchCard = {
  eventId: string;
  leagueSlug: string;
  competition: string;
  kickoff: string;
  /** ESPN state: pre | in | post. */
  state: string;
  /** e.g. "FT", "45'+2'", "Postponed". */
  statusDetail: string;
  home: TeamLite;
  away: TeamLite;
  /** Reddit thread links if the app posted them. */
  threads: { pre?: string; match?: string; post?: string };
};

export type ScoreboardResponse = {
  type: 'scoreboard';
  results: MatchCard[];
  upcoming: MatchCard[];
  /** True if any card is live (client polls faster). */
  anyLive: boolean;
};

/** A line in the Summary or Feed tab. */
export type FeedItem = {
  minute: string;
  text: string;
  /** goal | own-goal | penalty | yellow | red | sub | var | marker | other */
  kind: string;
  team: string;
};

export type StatRow = { label: string; home: string; away: string };

export type LineupPlayer = {
  jersey: string;
  name: string;
  position: string;
  /** ESPN formationPlace: 1 = GK, then along the formation lines. */
  place: number;
  subbedOut: boolean;
  /** Came off the bench (subs only). */
  subbedIn: boolean;
};

export type Lineup = {
  team: string;
  color: string;
  formation: string;
  starters: LineupPlayer[];
  subs: LineupPlayer[];
};

export type FormGame = {
  date: string;
  atVs: string;
  opponent: string;
  opponentId: string;
  score: string;
  /** W | D | L */
  result: string;
  competition: string;
};

/** One past meeting between the two teams (ESPN's "Last 5 Matchups"). */
export type HeadToHeadGame = {
  date: string;
  competition: string;
  /** Played at a neutral ground (e.g. a Wembley final). */
  neutral: boolean;
  home: { id: string; name: string; score: string };
  away: { id: string; name: string; score: string };
};

export type Prediction = {
  home: number;
  draw: number;
  away: number;
  myVote: PredictionChoice | null;
  /** Voting closes 5 minutes before kickoff. */
  locked: boolean;
};

export type PredictionChoice = 'home' | 'draw' | 'away';

/** One row of a league table. */
export type TableRow = {
  rank: number;
  teamId: string;
  team: string;
  played: number;
  won: number;
  drawn: number;
  lost: number;
  gd: string;
  points: number;
};

export type LeagueTable = { title: string; rows: TableRow[] };

/** One player in Community Ratings (Liverpool's XI plus subs who came on). */
export type RatedPlayer = {
  jersey: string;
  name: string;
  position: string;
  /** Community average 1–10, or null before anyone rates. */
  avg: number | null;
  votes: number;
};

/** Community Ratings for one match (fans rate Liverpool's players after full time). */
export type CommunityRatings = {
  /** True once the match has finished and while rating is still allowed. */
  open: boolean;
  players: RatedPlayer[];
  /** How many fans have submitted ratings. */
  voters: number;
  /** This viewer's ratings by jersey, or null if they haven't rated. */
  mine: Record<string, number> | null;
  /** Jersey of the community's Man of the Match (highest average), or null. */
  motm: string | null;
};

/** Exact-score predictor state for this viewer. */
export type ScorePick = {
  /** "2-1" (home-away), or null if not predicted. */
  mine: string | null;
  /** Points earned once the match is scored (3 exact, 1 right result). */
  points: number | null;
};

/** Season-long predictor table. */
export type PredictorLeague = {
  season: string;
  top: { name: string; points: number }[];
  me: { rank: number; points: number } | null;
};

/** Which optional fan features the mods have switched on. */
export type FanFeatures = {
  ratings: boolean;
  predictor: boolean;
  table: boolean;
  goalAnimations: boolean;
  startEndAnimations: boolean;
};

export type MatchCenterResponse = {
  type: 'match';
  card: MatchCard;
  venue: string;
  summary: FeedItem[];
  feed: FeedItem[];
  stats: StatRow[];
  /** Possession % for the bar, or null before kickoff. */
  possession: { home: number; away: number } | null;
  lineups: Lineup[];
  /** Liverpool first, then the opponent. */
  form: { team: string; games: FormGame[] }[];
  /** Last meetings between the two sides, newest first (up to 5). */
  h2h: HeadToHeadGame[];
  /** The competition's table (Premier League or WSL table for cup games), or null. */
  table: LeagueTable | null;
  features: FanFeatures;
  /** Which way the countdown spins at kick-off; alternates from match to match. */
  kickoffSideways: boolean;
  /** Present when Community Ratings is switched on. */
  ratings: CommunityRatings | null;
  /** Present when the score predictor is switched on. */
  pick: ScorePick | null;
  league: PredictorLeague | null;
  prediction: Prediction;
  reminded: boolean;
  loggedIn: boolean;
};

export type ApiError = { type: 'error'; message: string };
