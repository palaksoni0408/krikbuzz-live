import type { Db } from './db.js';

// Every team and player here is invented.
const ORDER = [
  'batter', 'batter', 'batter', 'batter', 'keeper', 'allrounder',
  'allrounder', 'bowler', 'bowler', 'bowler', 'bowler',
] as const;

const TEAMS: { name: string; short: string; color: string; players: string[] }[] = [
  {
    name: 'Harbour Kites', short: 'HBK', color: '#0E7C9B',
    players: ['Aarush Velani', 'Tobin Marlowe', 'Ishaan Kadwe', 'Nikhil Borvankar', 'Devrat Solan', 'Kabir Thandani', 'Owen Pellew', 'Rohil Mestry', 'Zubin Karkal', 'Pranit Dholay', 'Imad Farooki'],
  },
  {
    name: 'Deccan Drummers', short: 'DDR', color: '#B4541A',
    players: ['Vihaan Rudraraju', 'Sathvik Gondhale', 'Callum Thripp', 'Aniket Bhosekar', 'Farhan Lodhika', 'Manav Yelluri', 'Jairaj Kothapal', 'Dinesh Marripad', 'Luthando Mabiza', 'Tejas Nagulkar', 'Omkar Vaddadi'],
  },
  {
    name: 'Ridge Rhinos', short: 'RRH', color: '#5B6470',
    players: ['Kiaan Sethna', 'Bilal Chowdry', 'Harish Pillaiyar', 'Joss Wetherley', 'Arnav Dighekar', 'Samar Khetwal', 'Rudra Panigrahy', 'Mitul Zaveri', 'Yusuf Tamboli', 'Eashan Korgaonkar', 'Neel Upretti'],
  },
  {
    name: 'Coastal Comets', short: 'CCO', color: '#6A3FA0',
    players: ['Advik Naroth', 'Lakshan Peruma', 'Reyansh Tolani', 'Dhruvin Ambalia', 'Marcus Oyelle', 'Shaurya Vengsar', 'Aldrin Coutinho', 'Kunj Raichura', 'Tariq Hazarwal', 'Vedant Shenvi', 'Basil Kuriakos'],
  },
  {
    name: 'Mill Town Mavericks', short: 'MTM', color: '#1F6B3A',
    players: ['Parth Lokhandwal', 'Eshan Trivedula', 'Hugo Brackley', 'Siddh Manjreka', 'Atharv Gokarna', 'Nirvaan Dastur', 'Ravish Tonapi', 'Akhil Senapat', 'Corey Haldane', 'Jatin Bhadoriya', 'Moin Attarwala'],
  },
  {
    name: 'Lakeside Lancers', short: 'LKL', color: '#1D4FA3',
    players: ['Yuvan Edathil', 'Ranveer Chimni', 'Oliver Stancombe', 'Hridaan Kulkarne', 'Suraj Phadtare', 'Ayaan Merchantt', 'Tanish Golwala', 'Girish Kandhari', 'Wasim Dalwai', 'Pratham Joglek', 'Keshav Nambood'],
  },
];

export const VENUES = [
  'Lantern Park', 'Old Mill Ground', 'Seabrook Oval', 'Hilltop Stadium', 'Riverside Green',
];

export async function seedTeams(db: Db) {
  for (const team of TEAMS) {
    const { rows } = await db.query<{ id: number }>(
      `INSERT INTO teams (name, short_name, color) VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING RETURNING id`,
      [team.name, team.short, team.color],
    );
    if (!rows[0]) continue;
    for (const [i, name] of team.players.entries()) {
      await db.query(
        'INSERT INTO players (team_id, name, role, batting_order) VALUES ($1, $2, $3, $4)',
        [rows[0].id, name, ORDER[i], i + 1],
      );
    }
  }
}
