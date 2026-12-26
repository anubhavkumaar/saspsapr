import { useEffect, useState } from 'react'
import { signInWithEmailAndPassword } from 'firebase/auth'
import { collection, onSnapshot, orderBy, query } from 'firebase/firestore'
import { Inbox, MessagesSquare } from 'lucide-react'
import { auth, db } from '../firebase'
import { effectiveRole, useAuthWithRole } from '../lib/auth'
import { getAppStatus, isDecided, setApplicationStage, stageOf } from '../lib/applications'
import { checkApplicant, useDeptRosters } from '../lib/deptRosters'
import { HIGH_COMMAND_RANKS, authorOf, deleteChat, postChat, talkFor, useAppTalk, useCommandChat, useHighCommand } from '../lib/command'
import { Alert, ApplicationCard, Empty, LoginCard, Modal, Reveal, SearchInput, Section, SectionHeader, Segmented } from '../components'
import { AppAnswers, AppCase, Discussion, StageControl, Thread } from './applications/AppCase.jsx'
import { RejectionNotice } from '../shell/RejectionNotice.jsx'

const TABS = [
  { value: 'applications', label: 'Applications', icon: Inbox },
  { value: 'chat',         label: 'Command Chat', icon: MessagesSquare },
]

// Everyone here reads, votes and discusses; only the Game Warden moves an application (canDecide).
function ApplicationsRoom({ author, canDecide }) {
  const [apps,   setApps]   = useState(null)
  const [err,    setErr]    = useState('')
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('open')
  const [openId, setOpenId] = useState(null)
  const deptRosters = useDeptRosters()
  const talk = useAppTalk(true)

  useEffect(() => onSnapshot(query(collection(db, 'sapr_applications'), orderBy('submittedAt', 'desc')),
    snap => setApps(snap.docs.map(d => ({ id: d.id, ...d.data() }))),
    x => { setApps([]); setErr(x.message || 'Could not load applications.') }), [])

  if (apps === null) return <Empty>Loading applications…</Empty>
  if (err) return <Alert>{err}</Alert>

  const FILTERS = [
    { id: 'open',    label: 'In progress',     test: a => !isDecided(a) },
    { id: 'mine',    label: 'Needs your vote', test: a => !isDecided(a) && !talk(a.id).votes.some(v => v.email === author.email) },
    { id: 'decided', label: 'Decided',         test: isDecided },
    { id: 'all',     label: 'All',             test: () => true },
  ]
  const q = search.trim().toLowerCase()
  const shown = apps.filter(FILTERS.find(f => f.id === filter).test)
    .filter(a => !q || [a.name, a.citizenId, a.department, a.rank, a.discord, a.why].some(v => v?.toLowerCase().includes(q)))
  const open = apps.find(a => a.id === openId)

  return (
    <>
      <div className="admin-tools">
        <div className="admin-tools__row"><SearchInput placeholder="Search applications…" value={search} onChange={e => setSearch(e.target.value)}/></div>
        <div className="filters">
          {FILTERS.map(f => (
            <button key={f.id} type="button" className={filter === f.id ? 'is-on' : ''} onClick={() => setFilter(f.id)}>{f.label} <em>{apps.filter(f.test).length}</em></button>
          ))}
        </div>
      </div>
      {shown.length === 0 ? <Empty>{q ? 'No applications match that search.' : filter === 'mine' ? 'You have voted on everything in progress.' : 'No applications here.'}</Empty> : (
        <div className="app-list">
          {shown.map((a, i) => {
            const st = stageOf(getAppStatus(a))
            const rc = isDecided(a) ? null : checkApplicant(a, deptRosters)
            return (
              <Reveal key={a.id} delay={Math.min(i * 0.04, 0.3)}>
                <ApplicationCard name={a.name} citizenId={a.citizenId} department={a.department} rank={a.rank}
                  tags={[{ label: st.label, tone: st.tone }, ...(rc ? [rc.tag] : [])]} muted={isDecided(a)} talk={talkFor(talk(a.id))}
                  why={a.why} availability={a.availability} discord={a.discord} onClick={() => setOpenId(a.id)}/>
              </Reveal>
            )
          })}
        </div>
      )}
      {open && (
        <Modal open onClose={() => setOpenId(null)} width={1080} title={open.name}
          sub={`CID: ${open.citizenId} · ${open.department}${open.rank ? ` · ${open.rank}` : ''}`}>
          <AppCase key={open.id} side={<Discussion app={open} author={author}/>}>
            <AppAnswers app={open} rosterCheck={deptRosters.loading ? undefined : checkApplicant(open, deptRosters)}/>
            <StageControl app={open} onStatus={canDecide ? (a, s) => setApplicationStage(a, s, author.email) : null}/>
          </AppCase>
        </Modal>
      )}
    </>
  )
}

function ChatRoom({ user, author }) {
  const messages = useCommandChat(true)
  return (
    <div className="command-chat">
      <Thread items={messages} me={user.email} empty="Nothing here yet. Say who you're looking at, what you've seen, what to do next."
        placeholder="Message High Command…" onSend={t => postChat(author, t)} onDelete={deleteChat}/>
    </div>
  )
}

// /command — the Game Warden, Asst. Game Warden and Lead Rangers: every application, a vote and a thread on each,
// and one channel for the three of them. Who gets in is decided by roster rank (see lib/command.js).
export default function Command() {
  const { user, role, authLoaded, justBlocked, clearBlocked } = useAuthWithRole()
  const hc = useHighCommand(user)
  const [tab, setTab] = useState(() => (window.location.hash === '#chat' ? 'chat' : 'applications'))
  const [loginErr,  setLoginErr]  = useState('')
  const [loginBusy, setLoginBusy] = useState(false)

  const pickTab = v => { setTab(v); try { window.history.replaceState(null, '', '#' + v) } catch { /* history unavailable */ } }
  const handleLogin = async ({ email, password }) => {
    setLoginErr(''); setLoginBusy(true)
    try { await signInWithEmailAndPassword(auth, email, password) }
    catch { setLoginErr('Invalid email or password.') }
    finally { setLoginBusy(false) }
  }

  if (!authLoaded || hc.loading) return <Section><Empty>Loading…</Empty></Section>
  if (!user) return (
    <Section>
      <div style={{ padding: '40px 0' }}>
        {justBlocked ? <RejectionNotice onDismiss={clearBlocked}/>
          : <LoginCard eyebrow="High Command Only" title="Command Room" error={loginErr} busy={loginBusy} onSubmit={handleLogin}/>}
      </div>
    </Section>
  )
  if (!hc.allowed) return (
    <Section>
      <div style={{ padding: '40px 0' }}>
        <div className="login" role="alertdialog" aria-labelledby="hc-denied">
          <div className="login__head"><h2 id="hc-denied" className="sh__title" style={{ fontSize: 44 }}>High Command Only</h2></div>
          <div className="login__body form-stack">
            <p>The Command Room is for the {HIGH_COMMAND_RANKS.join(', ').replace(/, ([^,]*)$/, ' and $1')}s.
              {hc.member ? ` Your account is linked to ${hc.member.badge} (${hc.member.rank}).` : ' Your account is not linked to a roster badge.'}</p>
          </div>
        </div>
      </div>
    </Section>
  )

  const author = authorOf(user, hc.member)
  return (
    <Section id="command">
      <Reveal><SectionHeader num="HQ" eyebrow="High Command Only" eyebrowTone="gold" title="Command Room"
        sub={`Signed in as ${author.name} · ${author.rank}. Read each application, vote, and talk it through.`}/></Reveal>
      <Segmented options={TABS} value={tab} onChange={pickTab} style={{ marginBottom: 28 }}/>
      {tab === 'applications' ? <ApplicationsRoom author={author} canDecide={author.rank === 'Game Warden' && effectiveRole(user, role) === 'management'}/> : <ChatRoom user={user} author={author}/>}
    </Section>
  )
}
