import { useEffect, useState } from 'react'

/* Applicant check against the other departments' rosters.
 *
 * The LSPD, BCSO and SASP rosters live as tabs of one public Google Sheet. The admin Applications page reads them
 * straight from the browser (Google's CSV endpoint allows cross-origin reads) and checks each applicant against the
 * department they claim: by Citizen ID first, then by name. Nothing is stored; the sheet is read once per page load. */

const SHEET_ID = '1yucIZVIu4KlfED4G0zujeGv6oDSZYNK_kbY2uMnpFSk'

// Department code (as stored on the application) → the sheet tab holding its current roster.
// `title` guards against a renamed tab: Google quietly serves the first tab when a name is not found.
export const DEPT_ROSTERS = {
  LSPD: { tab: 'LSPD Roster', title: /los santos police/i },
  BCSO: { tab: 'BCSO Roster', title: /blaine county sheriff/i },
  SASP: { tab: 'SAST Roster', title: /san andreas state troop/i },
}

const parseCsv = s => {
  const rows = []; let r = [], c = '', q = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (q) { if (ch === '"' && s[i + 1] === '"') { c += '"'; i++ } else if (ch === '"') q = false; else c += ch }
    else if (ch === '"') q = true
    else if (ch === ',') { r.push(c); c = '' }
    else if (ch === '\n') { r.push(c); rows.push(r); r = []; c = '' }
    else if (ch !== '\r') c += ch
  }
  if (c || r.length) { r.push(c); rows.push(r) }
  return rows
}

export const nameKey = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const cidKey = s => String(s || '').replace(/\D/g, '')

// One tab's CSV → { name, rank, badge, status, cid }[]. The Citizen ID header comes through blank on these tabs,
// so that column is found by its values: the first one after Status that is mostly 3–6 digit numbers.
function parseRoster(csv, title) {
  const grid = parseCsv(csv)
  if (!grid.slice(0, 6).flat().some(c => title.test(c))) throw new Error('roster tab not found')
  const hi = grid.findIndex(r => r.some(c => c.trim().toUpperCase() === 'NAME') && r.some(c => c.trim().toUpperCase() === 'RANK'))
  if (hi < 0) throw new Error('roster header not found')
  const H = grid[hi].map(c => c.trim().toLowerCase())
  const at = re => H.findIndex(h => re.test(h))
  // The SAST tab has an ACTIVE column (Active / TRUE / FALSE) in place of Status.
  const C = { rank: at(/^rank$/), name: at(/^name$/), badge: at(/^badge/), status: at(/^status$/), active: at(/^active$/) }
  const data = grid.slice(hi + 1).filter(r => (r[C.name] || '').trim() && (r[C.name] || '').trim().toUpperCase() !== 'NAME')
  let cid = at(/citizen/)
  if (cid < 0) {
    for (let i = Math.max(C.status, C.active, C.badge, C.name) + 1; i < H.length && cid < 0; i++) {
      const vals = data.map(r => (r[i] || '').trim()).filter(Boolean)
      if (vals.length >= 3 && vals.filter(v => /^\d{3,6}$/.test(v)).length / vals.length >= 0.6) cid = i
    }
  }
  const cell = (r, i) => (i >= 0 ? (r[i] || '').trim() : '')
  return data.map(r => ({ name: cell(r, C.name), rank: cell(r, C.rank), badge: cell(r, C.badge), status: cell(r, C.status) || ({ TRUE: 'Active', FALSE: 'Inactive' })[cell(r, C.active).toUpperCase()] || cell(r, C.active), cid: cell(r, cid) }))
}

let cache = null
function loadRosters() {
  if (!cache) {
    cache = Promise.all(Object.entries(DEPT_ROSTERS).map(async ([dept, { tab, title }]) => {
      try {
        const res = await fetch(`https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&headers=0&sheet=${encodeURIComponent(tab)}`)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return [dept, { members: parseRoster(await res.text(), title) }]
      } catch (e) {
        return [dept, { error: e.message || 'unavailable' }]
      }
    })).then(Object.fromEntries)
  }
  return cache
}

// { loading: true } until read, then { rosters: { LSPD: { members } | { error }, … } }.
export function useDeptRosters() {
  const [state, setState] = useState({ loading: true })
  useEffect(() => {
    let live = true
    loadRosters().then(rosters => live && setState({ rosters }))
    return () => { live = false }
  }, [])
  return state
}

const sameName = (a, b) => {
  const x = nameKey(a), y = nameKey(b)
  if (!x || !y) return false
  if (x === y) return true
  const [xa, xb] = [x.split(' '), y.split(' ')]                         // "Rex J Davis" ≈ "Rex Davis"
  return xa[0] === xb[0] && xa.at(-1) === xb.at(-1)
}
const findIn = (members, app) => {
  const cid = cidKey(app.citizenId)
  const byCid = cid ? members.find(m => cidKey(m.cid) === cid) : null
  if (byCid) return { member: byCid, how: sameName(byCid.name, app.name) ? 'both' : 'cid' }
  const byName = members.find(m => sameName(m.name, app.name))
  return byName ? { member: byName, how: 'name' } : null
}

/* One application against the rosters. Returns null while loading or for a department with no roster, else
 *   { kind: 'match' | 'cid' | 'name' | 'elsewhere' | 'none' | 'error', dept, member?, foundIn?, tag: { label, tone }, detail }
 *   match     — CID and name both on the claimed roster
 *   cid       — CID on the claimed roster, under a different name
 *   name      — name on the claimed roster, CID differs or missing there
 *   elsewhere — not on the claimed roster, but on another department's
 *   none      — on no roster */
export function checkApplicant(app, state) {
  const dept = app.department
  if (!state?.rosters || !DEPT_ROSTERS[dept]) return null
  const own = state.rosters[dept]
  if (own.error) return { kind: 'error', dept, tag: { label: 'Roster check failed', tone: 'warn' }, detail: `Could not read the ${dept} roster (${own.error}).` }
  const who = m => [m.rank, m.name, m.badge && `· ${m.badge}`, m.status && `· ${m.status}`, m.cid && `· CID ${m.cid}`].filter(Boolean).join(' ')
  const hit = findIn(own.members, app)
  if (hit?.how === 'both') return { kind: 'match', dept, member: hit.member, tag: { label: `On ${dept} roster`, tone: 'active' }, detail: who(hit.member) }
  if (hit?.how === 'cid')  return { kind: 'cid', dept, member: hit.member, tag: { label: 'CID under other name', tone: 'warn' }, detail: `CID ${app.citizenId} is on the ${dept} roster as ${who(hit.member)}.` }
  if (hit?.how === 'name') return { kind: 'name', dept, member: hit.member, tag: { label: 'CID mismatch', tone: 'warn' }, detail: `Name is on the ${dept} roster with a different CID: ${who(hit.member)}.` }
  for (const [other, r] of Object.entries(state.rosters)) {
    if (other === dept || !r.members) continue
    const h = findIn(r.members, app)
    if (h && h.how !== 'name') return { kind: 'elsewhere', dept, foundIn: other, member: h.member, tag: { label: `On ${other} roster, not ${dept}`, tone: 'warn' }, detail: `Not on the ${dept} roster, but on ${other}'s: ${who(h.member)}.` }
  }
  return { kind: 'none', dept, tag: { label: `Not on ${dept} roster`, tone: 'danger' }, detail: `No one with CID ${app.citizenId || '—'} or the name "${app.name}" is on the ${dept} roster.` }
}
