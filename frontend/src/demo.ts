export const teams = {
  IND: ['India', '🇮🇳'],
  AUS: ['Australia', '🇦🇺'],
  ENG: ['England', '🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}'],
  SA: ['South Africa', '🇿🇦'],
  NZ: ['New Zealand', '🇳🇿'],
  PAK: ['Pakistan', '🇵🇰'],
  SL: ['Sri Lanka', '🇱🇰'],
  WI: ['West Indies', '🌴'],
} as const

export type Team = keyof typeof teams
