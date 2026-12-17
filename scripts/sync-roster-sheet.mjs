/**
 * Syncs the live SAPR roster (Firestore sapr_roster) to the department sheet's "SAPR Roster" tab.
 *
 *   node scripts/sync-roster-sheet.mjs            # dry run: prints the plan, writes nothing
 *   node scripts/sync-roster-sheet.mjs --write    # applies it in one batch (SAPR_EMAIL / SAPR_PASSWORD from .env)
 *
 * What it does
 *   - Every sheet row becomes a roster doc keyed by its badge (LT-705 -> lt-705). A member whose badge changed is moved
 *     to the new id with everything already on their doc (bio, photos, callsigns, dob, phone…) carried over.
 *   - Rank, name, badge, status, CID, dates, certifications, title and notes come from the sheet; a blank sheet cell
 *     keeps what the doc already had. Phone numbers and Discord tags are never copied (sapr_roster is world-readable).
 *   - Sheet slips are corrected and reported: stray spaces, misspelt ranks, and a badge prefix that does not match the
 *     rank (a Head-Sergeant on LT-709 becomes HS-709).
 *   - Named members missing from the sheet are KEPT, never deleted (Overwatch, and anyone the sheet leaves out). If one
 *     holds the badge of a sheet vacancy, the vacancy moves to the next free number. A badge-less sheet vacancy of the
 *     same rank counts as filled by them.
 *   - Vacant docs the sheet no longer has are deleted. Overwatch members get rank "Overwatch" instead of a SAPR rank.
 *   - sapr_users accounts linked by badge are re-pointed to the member's new badge, so self-written bios/photos follow.
 */
import { readFile } from 'node:fs/promises'
import { initializeApp } from 'firebase/app'
import { getAuth, signInWithEmailAndPassword } from 'firebase/auth'
import { getFirestore, collection, doc, getDocs, writeBatch } from 'firebase/firestore'

const SHEET_ID = '1yucIZVIu4KlfED4G0zujeGv6oDSZYNK_kbY2uMnpFSk'
const SHEET_GID = '1506232116'                       // "SAPR Roster" tab
const WRITE = process.argv.includes('--write')

const RANKS = ['Game Warden', 'Asst. Game Warden', 'Lead Ranger', 'Lieutenant', 'Head-Sergeant', 'Sergeant First Class',
  'Sergeant', 'Corporal', 'Senior-Ranger', 'Ranger First Class', 'Ranger']
const CERTS = ['FTO', 'ASD', 'HEAT', 'SWAT', 'CID', 'MEU', 'K-9', 'SOP']
const OVERWATCH = 'Overwatch'
const SECTION = {
  'Game Warden': 'Dept Head', 'Asst. Game Warden': 'High Command', 'Lead Ranger': 'High Command', 'Lieutenant': 'Command',
  'Head-Sergeant': 'Supervisor', 'Sergeant First Class': 'Supervisor', 'Sergeant': 'Supervisor',
  'Corporal': 'Rangers', 'Senior-Ranger': 'Rangers', 'Ranger First Class': 'Rangers', 'Ranger': 'Rangers',
}
const PREFIX = {
  'Game Warden': 'X', 'Asst. Game Warden': 'X', 'Lead Ranger': 'LR', 'Lieutenant': 'LT', 'Head-Sergeant': 'HS',
  'Sergeant First Class': 'SF', 'Sergeant': 'S', 'Corporal': 'CO', 'Senior-Ranger': 'SR', 'Ranger First Class': 'R', 'Ranger': 'R',
}

/* ── helpers ── */
const notes = []
const note = s => notes.push(s)
const letters = s => String(s || '').toLowerCase().replace(/[^a-z]/g, '')
const personKey = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const lev = (a, b) => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  return d[a.length][b.length]
}
const fixRank = raw => {
  const exact = RANKS.find(r => letters(r) === letters(raw))
  if (exact) return exact
  const near = RANKS.map(r => [r, lev(letters(r), letters(raw))]).sort((a, b) => a[1] - b[1])[0]
  if (near[1] <= 2) { note(`rank "${raw.trim()}" read as "${near[0]}"`); return near[0] }
  throw new Error(`Unknown rank in sheet: "${raw}"`)
}
const fixBadge = (raw, rank, who) => {
  const b = String(raw || '').toUpperCase().replace(/\s+/g, '')
  if (!b) return ''
  if (b !== String(raw).trim().toUpperCase()) note(`badge "${raw}" read as "${b}" (${who})`)
  const m = /^([A-Z]+)-?(\d+)$/.exec(b)
  if (!m) return b
  const want = PREFIX[rank]
  if (want && m[1] !== want) { note(`badge ${b} → ${want}-${m[2]} (${who} is ${rank})`); return `${want}-${m[2]}` }
  return `${m[1]}-${m[2]}`
}
const isoDate = s => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(s || '').trim()); return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : '' }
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

/* ── read the sheet ── */
const res = await fetch(`https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=${SHEET_GID}`)
if (!res.ok) throw new Error(`Sheet fetch failed: HTTP ${res.status}`)
const grid = parseCsv(await res.text())
const hi = grid.findIndex(r => r.some(c => c.trim().toUpperCase() === 'NAME') && r.some(c => c.trim().toUpperCase() === 'RANK'))
if (hi < 0) throw new Error('Header row (RANK / NAME) not found in the sheet')
const H = grid[hi].map(c => c.trim().toLowerCase())
const col = re => H.findIndex(h => re.test(h))
const C = {
  rank: col(/^rank$/), name: col(/^name$/), badge: col(/^badge/), status: col(/^status$/), cid: col(/citizen/),
  join: col(/join date/), promo: col(/last promotion date/), title: col(/^titles?$/), notes: col(/^notes$/),
}
const certRow = grid.slice(hi + 1, hi + 3).find(r => r.some(c => c.trim() === 'FTO'))
const certCol = Object.fromEntries(CERTS.map(c => [c, certRow ? certRow.findIndex(x => x.trim() === c) : -1]))
const cell = (r, i) => (i >= 0 ? (r[i] || '').trim() : '')

const sheet = []
grid.slice(hi + 1).forEach(r => {
  const rawRank = cell(r, C.rank)
  if (!rawRank || rawRank.toUpperCase() === 'RANK') return
  const rank = fixRank(rawRank)
  const name = cell(r, C.name)
  if (cell(r, C.name) !== (r[C.name] || '')) note(`name "${r[C.name]}" trimmed`)
  sheet.push({
    rank, name, vacant: !name,
    badge: fixBadge(cell(r, C.badge), rank, name || `vacant ${rank}`),
    status: name ? cell(r, C.status) : '',
    cid: cell(r, C.cid), joinDate: isoDate(cell(r, C.join)), promoDate: isoDate(cell(r, C.promo)),
    certs: CERTS.filter(c => certCol[c] >= 0 && cell(r, certCol[c]).toUpperCase() === 'TRUE'),
    title: cell(r, C.title), notes: cell(r, C.notes),
  })
})

/* ── read Firestore ── */
const env = Object.fromEntries((await readFile(new URL('../.env', import.meta.url), 'utf8')).split(/\r?\n/)
  .map(l => /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(l)).filter(Boolean).map(m => [m[1], m[2].trim().replace(/^(["'])(.*)\1$/, '$2')]))
const app = initializeApp({ apiKey: env.VITE_FIREBASE_API_KEY, authDomain: env.VITE_FIREBASE_AUTH_DOMAIN, projectId: env.VITE_FIREBASE_PROJECT_ID, appId: env.VITE_FIREBASE_APP_ID })
const db = getFirestore(app)
if (WRITE) await signInWithEmailAndPassword(getAuth(app), env.SAPR_EMAIL, env.SAPR_PASSWORD)
const live  = (await getDocs(collection(db, 'sapr_roster'))).docs.map(d => ({ id: d.id, ...d.data() }))
const users = (await getDocs(collection(db, 'sapr_users'))).docs.map(d => ({ id: d.id, badge: d.data().badge || '' }))

/* ── plan ── */
const byName = new Map(live.filter(m => (m.name || '').trim()).map(m => [personKey(m.name), m]))
const byCid  = new Map(live.filter(m => m.cid && (m.name || '').trim()).map(m => [String(m.cid), m]))
const matched = new Set()
const findLive = s => {
  const m = byName.get(personKey(s.name)) || (s.cid && byCid.get(String(s.cid)))
  if (m) matched.add(m.id)
  return m
}
sheet.filter(s => !s.vacant).forEach(findLive)
const kept = live.filter(m => (m.name || '').trim() && !matched.has(m.id))        // named, not in the sheet: keep as they are
const keptBadges = new Set(kept.map(m => (m.badge || '').toUpperCase()).filter(Boolean))
const usedBadges = new Set([...keptBadges, ...sheet.map(s => s.badge).filter(Boolean)])

const target = new Map()   // id -> fields
const moves  = new Map()   // old badge -> new badge
sheet.forEach((s, i) => {
  const order = (i + 1) * 10
  if (s.vacant) {
    const filler = !s.badge && kept.find(k => k.section !== OVERWATCH && k.rank === s.rank && !k._filled)
    if (filler) { filler._filled = true; filler._order = order; note(`vacant ${s.rank} slot counted as filled by ${filler.name}`); return }
    let badge = s.badge
    if (badge && keptBadges.has(badge)) {
      const [, p, n] = /^([A-Z]+)-(\d+)$/.exec(badge); let k = +n + 1
      while (usedBadges.has(`${p}-${k}`)) k++
      note(`vacant ${s.rank} slot ${badge} → ${p}-${k} (${badge} is held by a member not on the sheet)`)
      badge = `${p}-${k}`; usedBadges.add(badge)
    }
    const id = badge ? badge.toLowerCase() : `${letters(s.rank)}-vacant`
    target.set(id, { section: SECTION[s.rank], badge, name: '', rank: s.rank, status: '', cid: '', certs: [], title: '', notes: '',
      joinDate: '', promoDate: '', vacant: true, order })
    return
  }
  const old = findLive(s) || {}
  const { id: oldId, _filled, _order, ...carry } = old
  const keepIfBlank = (k, v) => (v === '' || v == null ? (carry[k] ?? '') : v)
  const fields = {
    ...carry,
    section: SECTION[s.rank], badge: s.badge, name: s.name, rank: s.rank, vacant: false, order,
    status:    keepIfBlank('status', s.status),
    cid:       keepIfBlank('cid', s.cid),
    joinDate:  keepIfBlank('joinDate', s.joinDate),
    promoDate: keepIfBlank('promoDate', s.promoDate),
    title:     keepIfBlank('title', s.title),
    notes:     keepIfBlank('notes', s.notes),
    certs:     s.certs,
  }
  const id = s.badge ? s.badge.toLowerCase() : (oldId || `${letters(s.name)}-nobadge`)
  if (target.has(id)) throw new Error(`Two sheet rows map to ${id}`)
  target.set(id, fields)
  if (old.badge && old.badge !== s.badge) moves.set(old.badge, s.badge)
  const changes = Object.keys(fields).filter(k => k !== 'order' && JSON.stringify(fields[k]) !== JSON.stringify(old[k] ?? (Array.isArray(fields[k]) ? [] : '')))
  console.log(`  ${(oldId || 'new').padEnd(22)} → ${id.padEnd(8)} ${s.name.padEnd(20)} ${changes.length ? changes.map(k => `${k}: ${JSON.stringify(old[k] ?? '')} → ${JSON.stringify(fields[k])}`).filter(x => !/^(phone|bio|photo)/.test(x)).join('; ') : '(no change)'}`)
})
kept.forEach(k => {
  const fields = { ...k }; delete fields.id; delete fields._filled
  if (k._order) fields.order = k._order
  if (fields.section === OVERWATCH && fields.rank !== OVERWATCH) { note(`${k.name}: rank "${fields.rank}" → "${OVERWATCH}"`); fields.rank = OVERWATCH }
  delete fields._order
  target.set(k.id, fields)
  console.log(`  ${k.id.padEnd(22)} kept      ${String(k.name).padEnd(20)} (not on the sheet) ${fields.rank} ${fields.badge || ''}`)
})
const deletes = live.filter(m => !target.has(m.id)).map(m => m.id)
const relink  = users.filter(u => moves.has(u.badge)).map(u => ({ id: u.id, from: u.badge, to: moves.get(u.badge) }))

console.log(`\nDelete: ${deletes.join(', ') || 'none'}`)
console.log(`Re-link accounts: ${relink.map(r => `${r.id} ${r.from}→${r.to}`).join(', ') || 'none'}`)
console.log(`Corrections:\n${notes.map(n => '  - ' + n).join('\n') || '  none'}`)
console.log(`\n${target.size} roster docs after sync (${[...target.values()].filter(f => !f.vacant && f.name).length} named, ${[...target.values()].filter(f => f.vacant).length} vacant)`)

if (!WRITE) { console.log('\nDry run — nothing written. Re-run with --write to apply.'); process.exit(0) }

const batch = writeBatch(db)
target.forEach((fields, id) => batch.set(doc(db, 'sapr_roster', id), fields))
deletes.forEach(id => batch.delete(doc(db, 'sapr_roster', id)))
relink.forEach(r => batch.set(doc(db, 'sapr_users', r.id), { badge: r.to }, { merge: true }))
await batch.commit()
console.log(`\nWritten: ${target.size} roster docs set, ${deletes.length} deleted, ${relink.length} accounts re-linked.`)
process.exit(0)
