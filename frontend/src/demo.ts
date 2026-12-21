export const teams = {
  IND: ['India', '🇮🇳'], AUS: ['Australia', '🇦🇺'], ENG: ['England', '🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}'],
  SA: ['South Africa', '🇿🇦'], NZ: ['New Zealand', '🇳🇿'], PAK: ['Pakistan', '🇵🇰'], SL: ['Sri Lanka', '🇱🇰'], WI: ['West Indies', '🌴'],
} as const
export type Team = keyof typeof teams
export type Match = { id: string; type: 'Live' | 'Upcoming' | 'Result'; event: string; a: Team; b: Team; sa: string; sb: string; status: string }
const dateLabel = (days: number) => {
  const date = new Date()
  date.setDate(date.getDate() + days)
  return new Intl.DateTimeFormat('en-IN', { weekday: 'short', month: 'short', day: 'numeric' }).format(date)
}
export const matches: Match[] = [
  { id: 'demo', type: 'Live', event: 'ICC Men’s T20 World Cup', a: 'IND', b: 'AUS', sa: '178/4 (18.2)', sb: '200/6 (20)', status: 'India need 23 runs in 10 balls' },
  { id: 'eng-sa', type: 'Live', event: 'ICC Men’s T20 World Cup', a: 'ENG', b: 'SA', sa: '142/3 (15.4)', sb: '—', status: 'South Africa elected to bowl' },
  { id: 'nz-pak', type: 'Upcoming', event: 'ICC Men’s T20 World Cup', a: 'NZ', b: 'PAK', sa: '', sb: '', status: `${dateLabel(1)} · 7:30 PM IST` },
  { id: 'sl-wi', type: 'Result', event: 'ICC Men’s T20 World Cup', a: 'SL', b: 'WI', sa: '165/7 (20)', sb: '168/5 (19.2)', status: 'West Indies won by 5 wickets' },
]
export const indiaBat = [
  ['Rohit Sharma', 'c Warner b Starc', 28, 19, 4, 1], ['Shubman Gill', 'b Cummins', 24, 17, 3, 1],
  ['Virat Kohli', 'not out', 63, 37, 6, 3], ['Suryakumar Yadav', 'c Marsh b Zampa', 18, 12, 2, 1],
  ['Rishabh Pant', 'c Head b Starc', 36, 24, 3, 2], ['Hardik Pandya', 'not out', 2, 1, 0, 0],
] as const
export const ausBat = [
  ['Travis Head', 'c Gill b Bumrah', 51, 28, 6, 3], ['David Warner', 'b Arshdeep', 31, 22, 4, 1],
  ['Mitchell Marsh', 'c Rohit b Kuldeep', 32, 19, 3, 2], ['Glenn Maxwell', 'b Kuldeep', 24, 14, 2, 2],
  ['Marcus Stoinis', 'c Pant b Bumrah', 22, 17, 2, 1], ['Tim David', 'c Gill b Arshdeep', 17, 10, 1, 1],
  ['Matthew Wade', 'not out', 12, 7, 1, 1], ['Pat Cummins', 'not out', 4, 3, 0, 0],
] as const
export const ausBowl = [['Mitchell Starc', '3.2', 0, 32, 2, '9.60'], ['Pat Cummins', '4.0', 0, 37, 1, '9.25'], ['Adam Zampa', '4.0', 0, 34, 1, '8.50'], ['Josh Hazlewood', '4.0', 0, 39, 0, '9.75'], ['Marcus Stoinis', '3.0', 0, 34, 0, '11.33']] as const
export const indBowl = [['Jasprit Bumrah', '4.0', 0, 32, 2, '8.00'], ['Arshdeep Singh', '4.0', 0, 42, 2, '10.50'], ['Kuldeep Yadav', '4.0', 0, 36, 2, '9.00'], ['Hardik Pandya', '4.0', 0, 47, 0, '11.75'], ['Axar Patel', '4.0', 0, 40, 0, '10.00']] as const
export const deliveries = [
  ['18.2', '2', 'Mitchell Starc to Hardik Pandya', 'Pandya clips it behind square and races back for two.'],
  ['18.1', 'W', 'Mitchell Starc to Rishabh Pant', 'Gone! Pant goes aerial, but Head holds on at deep midwicket.'],
  ['17.6', '1', 'Pat Cummins to Virat Kohli', 'Kohli nudges it into the leg side for a quick single.'],
  ['17.5', '4', 'Pat Cummins to Virat Kohli', 'FOUR! Kohli threads the gap at extra cover with a crisp drive.'],
  ['17.4', '1', 'Pat Cummins to Rishabh Pant', 'Pant works a slower ball toward deep square leg.'],
  ['17.3', '0', 'Pat Cummins to Rishabh Pant', 'Cummins beats the outside edge with a tight back-of-a-length delivery.'],
  ['17.2', '6', 'Pat Cummins to Rishabh Pant', 'Pant launches it over long-on for six.'],
  ['17.1', 'Wd', 'Pat Cummins to Rishabh Pant', 'It drifts down leg and the umpire signals wide.'],
  ['17.1', 'Nb', 'Pat Cummins to Rishabh Pant', 'Cummins oversteps; the next ball is a free hit.'],
] as const
export const ranking = [
  ['CricketMind', 'CM', 480, 43], ['BoundaryHunter', 'BH', 455, 41], ['TheGoogly', 'TG', 430, 38], ['YorkerKing', 'YK', 397, 35], ['CoverDrive', 'CD', 372, 33],
] as const
export const questions = ['Who is the top scorer?', 'How many runs are required?', 'What is the current run rate?', 'Who took the most wickets?', 'How is the current partnership performing?']
export function answer(question: string) {
  if (/scorer|most runs/.test(question)) return 'Virat Kohli leads the demo match with 63 not out off 37 balls. Travis Head top-scored for Australia with 51.'
  if (/required run rate/.test(question)) return 'India’s required run rate is 13.80: 23 runs from 10 balls.'
  if (/run rate/.test(question)) return 'India’s current run rate is 9.71 per over. The required rate is 13.80.'
  if (/required|chase|target|need/.test(question)) return 'India need 23 runs from 10 balls to reach the target of 201.'
  if (/wicket/.test(question)) return 'Mitchell Starc, Jasprit Bumrah, Arshdeep Singh and Kuldeep Yadav are tied with two wickets each in this demo.'
  if (/partnership/.test(question)) return 'Virat Kohli and Hardik Pandya have added 2 runs from 1 ball since Pant was dismissed.'
  return 'I can’t verify that from the demo scorecard. Ask about the chase, top scorer, wickets, run rates or current partnership.'
}

export const indiaProgress = [8, 15, 28, 34, 46, 52, 64, 71, 79, 88, 98, 109, 116, 125, 139, 150, 162, 176, 178]
export const ausProgress = [7, 16, 23, 34, 48, 61, 67, 81, 89, 97, 108, 115, 126, 139, 150, 162, 170, 179, 188, 200]
