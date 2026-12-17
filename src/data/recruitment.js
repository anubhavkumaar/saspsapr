// Recruitment copy and form options — verbatim from the original App.jsx.
// Ordered city → county → state. `value` is what gets stored on the application, so keep it the short code.
export const DEPARTMENTS = [
  { value: 'LSPD', label: "LSPD — Los Santos Police Department", scope: 'City',   area: 'Los Santos' },
  { value: 'BCSO', label: "BCSO — Blaine County Sheriff's Office", scope: 'County', area: 'Blaine County' },
  { value: 'SASP', label: 'SASP — San Andreas State Police',      scope: 'State',  area: 'San Andreas' },
]

export const RECRUIT_TITLE = 'San Andreas Park Rangers — Now Recruiting'
export const RECRUIT_LEAD = 'Open to all Officers. Quality over quantity, we want people who mean it.'

export const RECRUIT_CHECKS = [
  'Active & Dedicated Officers only',
  'Meet Rex & Ricky in person',
  'Quality field evidence',
  'No quantity grinding (Overfining)',
  'Response within 5–6 days',
]

// Roles an admin can give an account.
export const USER_ROLES = [
  { value: 'user',       label: 'User (account only)' },
  { value: 'ranger',     label: 'Ranger' },
  { value: 'management', label: 'Management' },
  { value: 'blocked',    label: 'Blocked' },
]
